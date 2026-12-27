import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { Asker } from '../services/allowance.ts';
import type { Services } from '../services/index.ts';
import { logError } from '../log.ts';
import type { McpRoute } from '../mcp/route.ts';
import { allergenPlural } from '../domain/allergens.ts';
import { AppError } from '../domain/errors.ts';
import { matchesAll, overlap, tokens } from '../domain/text.ts';
import type { CartView } from '../services/cart.ts';
import { baseName } from '../services/search.ts';
import { commandsIn, understand, type Intent, type Understanding } from './language.ts';
import { clarify, wantsNew, type Question } from './policy.ts';
import { runLlm, type LlmConfig, type Usage } from './llm.ts';
import { meantBy } from './answers.ts';
import { groupMeal, takePlan } from './group.ts';
import { cancelOrder, runRules } from './rules.ts';
import { connectMcp, newState, Toolbox, type ChatState, type Emit, type Part } from './toolbox.ts';
import { takeOption, type TurnContext } from './turn.ts';

export type EngineName = 'llm' | 'rules';
/** Changes to what is in the cart. */
const EDITS = new Set<Intent>(['quantity', 'more', 'swap', 'refine', 'remove']);
const CLAIMS_ORDER =
  /\b((?<!\b(?:no|any) )order (?:has been|is|was)? ?(?:placed|confirmed)|placed (?:your|the) order|(?:is|are) on (?:its|the|their) way|order (?:ho gaya|ho gayi|place ho gaya))\b/i;
/** The text ends in a question. */
const ASKS = /[?？؟]\s*$/;
export interface TurnResult {
  reply: string;
  parts: Part[];
  engine: EngineName;
  fell_back: boolean;
  asked_question: boolean;
  tool_calls: number;
  latency_ms: number;
  usage: Usage;
  /** Of the saved reply. */
  message_id: number;
}

/**
 * One chat turn. The fixed frame around whichever engine is thinking:
 *   read limits from the user's words → handle a plain yes in code → ask if it is ambiguous →
 *   let the engine act → if the cart changed, preview it and ask for a yes.
 * Ordering is therefore a property of this function, not of a prompt.
 */
export class Genie {
  private readonly services: Services;
  readonly llm: LlmConfig | null;
  private readonly mcp: McpRoute;
  constructor(services: Services, mcp: McpRoute, llm: LlmConfig | null) {
    this.services = services;
    this.mcp = mcp;
    this.llm = llm;
  }

  /** One turn at a time per conversation, across all instances. Expires by itself if an instance dies mid-turn. */
  private async claim(conversationId: string) {
    const rows = await this.services.db.query(
      `update conversations set busy_until = now() + interval '90 seconds' where id = $1 and (busy_until is null or busy_until < now()) returning id`,
      [conversationId],
    );
    if (!rows.length) throw new AppError('RATE_LIMITED', 'I am still working on your last message.');
  }

  async conversation(userId: string, fresh = false) {
    const [row] = fresh
      ? []
      : await this.services.db.query(
          'select id, state, busy_until > now() as busy from conversations where user_id = $1 order by created_at desc limit 1',
          [userId],
        );
    if (row)
      return { id: row.id as string, state: { ...newState(), ...row.state } as ChatState, busy: Boolean(row.busy) };
    const id = randomUUID();
    await this.services.db.query('insert into conversations (id, user_id) values ($1, $2)', [id, userId]);
    return { id, state: newState(), busy: false };
  }

  messages(conversationId: string, limit = 60) {
    return this.services.db.query(
      'select * from (select id, role, content, parts, created_at from messages where conversation_id = $1 order by id desc limit $2) m order by id',
      [conversationId, limit],
    );
  }

  async turn(input: {
    userId: string;
    /** Where the message comes from, and whether from a guest: both have a share of the paid model. */
    from: Omit<Asker, 'userId'>;
    token: string;
    text: string;
    engine?: EngineName;
    emit: (e: Parameters<Emit>[0]) => void;
  }): Promise<TurnResult> {
    const started = performance.now();
    const conversation = await this.conversation(input.userId);
    await this.claim(conversation.id);
    const state = conversation.state;
    let client: Awaited<ReturnType<typeof connectMcp>> | undefined;
    try {
      const history = await this.messages(conversation.id, 12);
      state.turn++;
      const u = understand(input.text);
      absorb(state, u);

      const parts: Part[] = [];
      let reply = '';
      const emit: Emit = (event) => {
        if (event.type === 'text') reply += event.delta;
        else if (event.type !== 'tool_start' && event.type !== 'cart') parts.push(event);
        input.emit(event);
      };
      const say = (english: string, hinglish?: string) => {
        const text = u.hindi && hinglish ? hinglish : english;
        emit({ type: 'text', delta: text });
      };
      const line: TurnContext['say'] = (english, hinglish) => {
        if (reply) say('\n\n');
        say(english, hinglish);
      };

      client = await connectMcp(input.token, this.mcp.localFetch);
      const box = new Toolbox(client, state, emit, u);
      const ctx: TurnContext = { u, box, emit, say, said: () => reply };
      let engine: EngineName = this.llm && input.engine !== 'rules' ? 'llm' : 'rules';
      let usage: Usage = { input_tokens: 0, cached_tokens: 0, output_tokens: 0, cost_usd: 0 },
        fell_back = false,
        question: Question | null = null;

      // Besides a plain yes: "yes, replace it" to a question of ours, "ok, get me one" to an offer. Neither answers a bill.
      const asked = state.asked?.turn === state.turn - 1 && state.asked.kind !== 'clarify';
      const loosely =
        (asked && u.looksAffirmative && !u.food.length) ||
        (engine === 'rules' && u.takesOffer && state.options.length > 0);
      const agrees = u.plainYes || (loosely && state.pending?.turn !== state.turn - 1);
      const handled = agrees ? await this.agree(ctx, line) : await this.newAllergy(ctx, line);
      if (!handled) {
        const resumed = await this.resume(ctx);
        // The server plans meals for a group. A model is only needed when part of the wish is unclear.
        const readable = engine === 'rules' || (!u.unclear.length && !u.several);
        const planned = !resumed && readable && (await groupMeal({ ...ctx, say: line }));
        // A numbered or named choice from the list just shown needs no model, and settles price questions: they saw the price.
        const chosen =
          !resumed &&
          !planned &&
          state.options.length > 0 &&
          (u.intent === 'choose' || (u.restaurant !== null && u.food.length > 0 && !u.exclude_allergens.length));
        const next = planned ? 'done' : resumed || chosen ? 'code' : await this.route(ctx, engine, history);
        if (typeof next === 'object') {
          question = next;
          state.asked = { kind: 'clarify', turn: state.turn, original: u.text };
          if (u.quantity) state.quantity = u.quantity;
          line(next.question);
          emit({ type: 'chips', chips: next.chips });
        } else if (next === 'code') await this.byCode(ctx, line);
        const claim =
          next === 'model' ? await this.services.allowance.claim({ userId: input.userId, ...input.from }) : null;
        if (next === 'model' && !claim) {
          engine = 'rules';
          await this.byCode(ctx, line);
        } else if (claim) {
          try {
            usage = await runLlm(
              ctx,
              this.llm!,
              client,
              history.map((m): ModelMessage => ({ role: m.role, content: m.content })),
            );
            // The answer is there already. Failing to note its cost must not take it away; the reserve then stays.
            await claim.settle(usage.cost_usd, usage).catch((e) => logError('model cost not noted', e));
          } catch (error) {
            logError('llm failed, using rules', error);
            fell_back = true;
            if (!box.dirty && !box.order) await this.byCode(ctx, line);
          }
          // Saying so does not make it so. After a real order the words may be true, unless something new is in the cart.
          const unordered = state.order_id === null || state.pending !== null || box.dirty;
          if (!box.order && unordered && CLAIMS_ORDER.test(reply)) line('To be clear, this is not ordered yet.');
        }
        await this.finish(ctx, line);
      }
      if (!reply) line('Sorry, I did not get that. What would you like to eat?');

      const result: Omit<TurnResult, 'message_id'> = {
        reply,
        parts,
        engine: fell_back ? 'rules' : engine,
        fell_back,
        asked_question: question !== null || (ASKS.test(reply) && !box.order),
        tool_calls: box.calls,
        latency_ms: Math.round(performance.now() - started),
        usage,
      };
      const message_id = await this.services.db.tx(async (q) => {
        await q.query('update conversations set state = $2 where id = $1', [conversation.id, JSON.stringify(state)]);
        await q.query(`insert into messages (conversation_id, role, content) values ($1, 'user', $2)`, [
          conversation.id,
          input.text,
        ]);
        const [saved] = await q.query(
          `insert into messages (conversation_id, role, content, parts) values ($1, 'assistant', $2, $3) returning id`,
          [conversation.id, reply, JSON.stringify(parts)],
        );
        return Number(saved!.id);
      });
      return { ...result, message_id };
    } finally {
      await this.services.db
        .query('update conversations set busy_until = null where id = $1', [conversation.id])
        .catch(() => {});
      await client?.close().catch(() => {});
    }
  }

  /**
   * Who answers? Code takes what it understands completely, at once and for free: "make it two", "remove the rice",
   * "where is my order". The model takes everything else. Or nobody yet, and the user is asked what they mean.
   */
  private async route(
    ctx: TurnContext,
    engine: EngineName,
    history: Record<string, any>[],
  ): Promise<'code' | 'model' | Question> {
    const { u, box } = ctx;
    const inCart = async () => (await this.cartOf(box)).items;
    if (u.intent === 'more' && wantsNew(u, { items: await inCart() })) u.intent = 'order';

    if (engine === 'llm') {
      // Several wishes at once, unknown words, or a yes to a question the model asked in its own words.
      if (u.several || (u.intent === 'order' && u.unclear.length)) return 'model';
      if (u.intent === 'yes' && ASKS.test(history.at(-1)?.content ?? '')) return 'model';
      // "Get me one", "what is good there?": only the model has read the conversation this refers to.
      if (u.intent === 'order' && (history.length || (await inCart()).length)) return 'model';
      if (EDITS.has(u.intent) && box.state.options.length && !(await inCart()).length) return 'model';
    }
    const question = u.several ? null : await this.ambiguous(ctx);
    if (question) return question;
    // "Does it have nuts?" is on the label. A dish that is not in the cart may be one the model talked about.
    const onLabel = u.asks_allergens.length > 0 && meantBy(u, await inCart()).length > 0;
    return engine === 'rules' || u.exact || u.intent === 'yes' || onLabel ? 'code' : 'model';
  }

  /** The rules engine. Several commands in one message are carried out one after the other. */
  private async byCode(ctx: TurnContext, say: TurnContext['say']) {
    if (!ctx.u.several) return runRules({ ...ctx, say });
    const { box, emit } = ctx;
    for (const u of commandsIn(ctx.u)) {
      if (u.intent === 'yes' || u.intent === 'no') continue; // the bill asks, and "keep the rice" asks for nothing
      if (u.intent === 'more' && wantsNew(u, await this.cartOf(box))) u.intent = 'order';
      if (u.intent === 'order' && !u.food.length && !u.cuisine) {
        say(`I did not understand "${u.raw.trim()}".`);
        continue;
      }
      const question = clarify(u, await this.cartOf(box), true);
      if (question) {
        box.state.asked = { kind: 'clarify', turn: box.state.turn, original: u.raw };
        say(question.question);
        return emit({ type: 'chips', chips: question.chips });
      }
      await runRules({ ...ctx, u, say });
    }
  }

  /** "Wait, my friend is allergic to dairy": not an order, but the cart has to be checked again before anything else. */
  private async newAllergy(ctx: TurnContext, say: TurnContext['say']): Promise<boolean> {
    const { u, box, emit } = ctx;
    const onlyThat =
      u.intent === 'order' &&
      u.exclude_allergens.length > 0 &&
      !u.food.length &&
      !u.cuisine &&
      !u.restaurant &&
      !u.jain &&
      !u.vegan &&
      !u.light &&
      !u.rank &&
      !u.meal &&
      u.max_total == null &&
      u.max_price == null &&
      u.max_eta == null &&
      u.min_spice == null &&
      !/\b(food|something|anything|order)\b/.test(u.text);
    if (!onlyThat) return false;
    const avoid = u.exclude_allergens.map(allergenPlural).join(' or ');
    say(`Noted, no ${avoid} from here on.`, `Theek hai, ab se ${avoid} nahi.`);
    if (await groupMeal({ ...ctx, say })) {
      await this.finish(ctx, say);
      return true;
    }
    const cart = await box.call('view_cart');
    if (!cart.ok || !cart.data.cart.items.length) {
      say('What would you like to eat?', 'Kya khana hai?');
      return true;
    }
    const preview = await box.call('preview_order');
    if (preview.ok) await this.finish(ctx, say);
    else {
      box.state.pending = null;
      say(preview.error.message);
      emit({ type: 'chips', chips: ['Swap it for something else', 'Remove it'] });
    }
    return true;
  }

  /** The user said yes and nothing else. If code asked the question, do exactly what it was about. */
  private async agree(ctx: TurnContext, say: TurnContext['say']): Promise<boolean> {
    const { box, emit } = ctx;
    const state = box.state;
    // A yes answers the question just asked. An older preview must be shown again before it counts.
    if (state.pending?.turn === state.turn - 1) {
      await this.place(ctx, say);
      return true;
    }
    const asked = state.asked?.turn === state.turn - 1 ? state.asked : null;
    // Alternatives shown next to a bill are not a question. A yes was never about them.
    const offered = !state.picked || asked?.kind === 'choose';
    if (asked?.kind === 'replace') {
      const added = await box.call('add_to_cart', {
        dish_id: asked.dish_id,
        quantity: asked.quantity,
        replace_cart: true,
      });
      say(added.ok ? `New cart started with ${asked.name}.` : added.error.message);
      state.asked = null;
      state.quantity = null;
      state.options = [];
    } else if (asked?.kind === 'plan' && state.group) {
      state.asked = null;
      await takePlan({ ...ctx, say }, 0);
    } else if (asked?.kind === 'cancel') {
      state.asked = null;
      await cancelOrder({ ...ctx, say }, true);
    } else if (asked?.kind === 'raise_limit') {
      delete state.limits.max_total;
      state.asked = null;
      box.dirty = true;
    } else if (offered && state.options.length === 1) await takeOption({ ...ctx, say }, state.options[0]!);
    else if (offered && state.options.length > 1) {
      say('Which one?', 'Kaunsa wala?');
      emit({ type: 'options', options: state.options });
    } else return false;
    await this.finish(ctx, say);
    return true;
  }

  private async place(ctx: TurnContext, say: TurnContext['say']) {
    const { box, emit } = ctx;
    const { id, total } = box.state.pending!;
    const result = await box.call('place_order', { confirmation_id: id });
    if (result.ok) {
      const o = result.data.order;
      return say(
        `Done! ${o.order_id} is with ${o.restaurant.name}: ₹${o.total.toLocaleString('en-IN')}, about ${o.eta_minutes} minutes. I will post updates here.`,
        `Ho gaya! ${o.order_id}, ${o.restaurant.name} se: ₹${o.total}, lagbhag ${o.eta_minutes} minute. Updates yahin milenge.`,
      );
    }
    if (result.error.code === 'SECOND_CONFIRMATION_REQUIRED') {
      say(
        `This is a big one: ₹${total.toLocaleString('en-IN')}, above ₹2,000. Please confirm once more. Shall I place it?`,
        `Ye bada order hai: ₹${total.toLocaleString('en-IN')}, ₹2,000 se upar. Ek baar aur confirm kar do, order karu?`,
      );
      return emit({ type: 'chips', chips: ['Yes, place it', 'No, change it'] });
    }
    say(result.error.message.replace(/ Call preview_order.*$/, '') + ' Here is the latest.');
    box.dirty = true;
    await this.finish(ctx, say);
  }

  /** The user answered "which one?". Replay the original edit, now that we know what it was about. */
  private async resume(ctx: TurnContext): Promise<boolean> {
    const { u, box } = ctx;
    const asked = box.state.asked;
    if (asked?.kind !== 'clarify' || asked.turn !== box.state.turn - 1 || u.intent !== 'order') return false;
    const original = understand(asked.original);
    if (!EDITS.has(original.intent)) return false;
    const cart = await box.call('view_cart');
    if (!cart.ok || !cart.data.cart.items.some((i: { name: string }) => overlap(tokens(u.text), tokens(i.name)) > 0))
      return false;
    Object.assign(u, original, { target: tokens(u.text), hindi: u.hindi });
    box.state.quantity = null;
    return true;
  }

  private async cartOf(box: Toolbox): Promise<Pick<CartView, 'items'>> {
    if (!box.cart) await box.call('view_cart');
    return box.cart ?? { items: [] };
  }

  private async ambiguous({ u, box }: TurnContext): Promise<Question | null> {
    const { asked, turn } = box.state;
    const cart = EDITS.has(u.intent) ? await this.cartOf(box) : { items: [] };
    return clarify(u, cart, asked?.kind === 'clarify' && asked.turn === turn - 1);
  }

  /** Whatever changed the cart, the turn ends with a real preview and a question. */
  private async finish({ u, box, emit, said }: TurnContext, say: TurnContext['say']) {
    if (box.order) return;
    if (!box.dirty) {
      const { pending, turn } = box.state;
      // They wanted to know something first, or wanted more and there is none. One question at a time, though.
      const sidestep = u.intent === 'about' || u.raw.includes('?') || box.searched;
      if (pending?.turn === turn - 1 && sidestep && !said().includes('?')) {
        // It is still the same bill, so its question stands.
        pending.turn = turn;
        say('Shall I place the order?', 'Order kar du?');
        emit({ type: 'chips', chips: ['Yes, place it', 'Not now'] });
      } else if (box.preview && !said().includes('?')) say('Shall I place it?', 'Order kar du?');
      return;
    }
    if (box.cart && !box.cart.items.length) return;
    const result = await box.call('preview_order');
    if (!result.ok) {
      if (result.error.code === 'BUDGET_EXCEEDED') {
        box.state.asked = { kind: 'raise_limit', turn: box.state.turn };
        say(
          `That brings it to ₹${Number(result.error.total).toLocaleString('en-IN')}, over the ₹${result.error.max_total} limit you gave me. Is that okay, or should I find something cheaper?`,
          `Total ₹${result.error.total} ho gaya, aapki limit ₹${result.error.max_total} thi. Chalega, ya kuch sasta dhundu?`,
        );
        return emit({ type: 'chips', chips: ['Yes, that is fine', 'Something cheaper'] });
      }
      if (result.error.code !== 'CART_EMPTY') say(result.error.message);
      return;
    }
    const p = box.preview!;
    // Do not read the order back twice when the engine has just named everything in it.
    const heard = tokens(said());
    const alreadyNamed = p.items.every((i) => matchesAll(tokens(baseName(i.name)), heard));
    const summary = p.items.map((i) => `${i.quantity} × ${i.name}`).join(', ');
    const notes = [
      p.over_budget
        ? ` That is ₹${(p.total - p.usual_budget!).toLocaleString('en-IN')} over your usual ₹${p.usual_budget} budget.`
        : '',
      ...p.warnings
        .filter((w) => /^(Restaurants do not label|This meal is for)/.test(w))
        .map((w) => ` ${w.replace('The user should', 'Please')}`),
    ].join('');
    say(
      `${alreadyNamed ? (p.items.length === 1 && p.items[0]!.quantity > 1 ? `${p.items[0]!.quantity} portions come to` : 'Total') : `${summary} from ${p.restaurant.name}:`} ₹${p.total.toLocaleString('en-IN')}, about ${p.eta_minutes} minutes to ${p.deliver_to}.${notes} Shall I place it?`,
      `${alreadyNamed ? 'Total' : `${p.restaurant.name} se ${summary}:`} ₹${p.total.toLocaleString('en-IN')}, lagbhag ${p.eta_minutes} minute.${notes} Order kar du?`,
    );
  }
}

/** Limits and allergies come from the user's own words and stay in force until they change them. */
function absorb(state: ChatState, u: Understanding) {
  const fresh =
    u.intent === 'order' && (u.food.length > 0 || u.unknown.length > 0 || u.cuisine !== null || u.restaurant !== null);
  if (fresh) {
    delete state.limits.min_spice;
    delete state.limits.max_spice;
  }
  if (u.max_total != null) state.limits.max_total = u.max_total;
  if (u.max_eta != null) state.limits.max_eta = u.max_eta;
  if (u.intent === 'order' && u.min_spice != null) state.limits.min_spice = u.min_spice;
  if (u.intent === 'order' && u.max_spice != null) state.limits.max_spice = u.max_spice;
  // "Is it nut free?" is a question first. The answer decides whether it is also a wish.
  if (!u.asks_allergens.length)
    state.exclude_allergens = [...new Set([...state.exclude_allergens, ...u.exclude_allergens])];
  if (u.veg_only) state.veg_only = true;
  else if (/\bnon[- ]?veg\b|\bchicken\b|\bmutton\b|\bfish\b|\bprawn/.test(u.text)) state.veg_only = false;
}
