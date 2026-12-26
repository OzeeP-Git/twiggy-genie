import { createHash } from 'node:crypto';
import { config, rules } from '../config.ts';
import type { Db, Queryable, Row } from '../db/index.ts';
import { allergenHits, allergenLabel, allergenPlural, isLabelled, normalizeAllergens } from '../domain/allergens.ts';
import { dietLabel } from '../domain/diet.ts';
import { AppError } from '../domain/errors.ts';
import { unverifiedAllergens } from '../domain/guard.ts';
import { rupees } from '../domain/money.ts';
import { needsOf, seatsFor, withoutDish } from '../domain/party.ts';
import type { EventBus } from '../events.ts';
import { newSecret, streetAddress } from './auth.ts';
import type { CartService, CartView, LoadedCart } from './cart.ts';
import { newOrderId, type OrderService, type OrderView } from './orders.ts';

/** Who is asking for the order: Twiggy's own app, an assistant on the person's behalf, or the person's own tap. */
export interface Actor {
  kind: 'app' | 'assistant' | 'human';
  name: string;
}
export const TWIGGY: Actor = { kind: 'app', name: 'Twiggy' };

export interface PreviewInput {
  max_total?: number;
  exclude_allergens?: string[];
}
export interface PlaceInput {
  confirmation_id: string;
  second_confirmation_id?: string;
  accept_over_budget?: boolean;
}
type Outcome = { placed: string } | { alreadyPlaced: string } | { notYet: AppError };

/**
 * From cart to order. The rule everything here serves: an order needs a confirmation id that this server issued
 * for exactly this cart, and the id lives in the database, where no wording in a prompt can stand in for it.
 */
export class CheckoutService {
  private readonly db: Db;
  private readonly carts: CartService;
  private readonly orders: OrderService;
  private readonly bus: EventBus;
  constructor(db: Db, carts: CartService, orders: OrderService, bus: EventBus) {
    this.db = db;
    this.carts = carts;
    this.orders = orders;
    this.bus = bus;
  }

  /** Freezes what the user is about to agree to. An unchanged cart keeps its id, so previewing twice is harmless. */
  async preview(userId: string, input: PreviewInput = {}) {
    return this.db.tx(async (q) => {
      await q.query('select 1 from carts where user_id = $1 for update', [userId]);
      const cart = await this.carts.load(userId, q);
      const { view, profile } = cart;
      assertOrderable(view);
      const avoid = normalizeAllergens([...view.avoiding_allergens, ...(input.exclude_allergens ?? [])]);
      assertFree(view, avoid);

      const limit = input.max_total ?? null;
      if (limit != null && view.total > limit) throw overLimit(view.total, limit, profile.budget);
      const overBudget = limit == null && view.over_budget;
      const known = await this.reusable(userId, cart, overBudget, q);
      const confirmation = known ?? (await this.issue(userId, cart, overBudget, q));
      const needsTwo = view.total > rules.highValueRupees;
      return {
        confirmation_id: confirmation.id as string,
        already_previewed: known !== undefined,
        expires_at: (confirmation.expires_at as Date).toISOString(),
        restaurant: view.restaurant!,
        items: view.items,
        total: view.total,
        eta_minutes: view.eta_minutes!,
        deliver_to: `${streetAddress(profile)}, ${profile.city}`,
        usual_budget: profile.budget,
        over_budget: overBudget,
        requires_second_confirmation: needsTwo,
        second_confirmation_id: (confirmation.second_id ?? null) as string | null,
        checks: checksFor(cart, avoid, limit),
        warnings: warningsFor(cart, avoid, overBudget, needsTwo),
        next_step: nextStep(confirmation, known !== undefined, view),
      };
    });
  }

  /** An id for this very cart that still has a couple of minutes left. */
  private async reusable(userId: string, cart: LoadedCart, overBudget: boolean, q: Queryable) {
    const [row] = await q.query(
      `select * from confirmations
        where user_id = $1 and cart_hash = $2 and over_budget = $3
          and used_at is null and declined_at is null and expires_at > now() + interval '2 minutes'
        order by created_at desc limit 1`,
      [userId, contentHash(cart), overBudget],
    );
    return row;
  }

  private async issue(userId: string, cart: LoadedCart, overBudget: boolean, q: Queryable): Promise<Row> {
    const [row] = await q.query(
      `insert into confirmations (id, user_id, cart_version, cart_hash, total, over_budget, expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + $7 * interval '1 second') returning *`,
      [
        newSecret('cnf'),
        userId,
        cart.version,
        contentHash(cart),
        cart.view.total,
        overBudget,
        config.confirmationTtlSeconds,
      ],
    );
    return row!;
  }

  /**
   * The bill this person has been shown and not answered yet, if the cart still is what it was. Assistants that keep only
   * the text of a chat have lost its id by the time the user says yes, and would otherwise start all over again.
   */
  async waiting(userId: string) {
    const cart = await this.carts.load(userId);
    if (!cart.view.items.length) return null;
    const confirmation =
      (await this.reusable(userId, cart, false, this.db)) ?? (await this.reusable(userId, cart, true, this.db));
    if (!confirmation) return null;
    const dishes = cart.view.items.map((i) => `${i.quantity} × ${i.name}`).join(', ');
    return {
      confirmation_id: confirmation.id as string,
      bill: `${dishes} from ${cart.view.restaurant!.name}, ${rupees(cart.view.total)}`,
      next_step: `This order is in the cart and its bill was shown to the user. If their latest message says yes to it, do not search or add it again. ${placing(confirmation, cart.view)}`,
    };
  }

  /**
   * Places the previewed cart, once. Everything is checked again here, because the menu, the profile and the cart
   * may have changed since the preview.
   */
  async place(userId: string, input: PlaceInput, actor: Actor = TWIGGY): Promise<OrderView> {
    const id = input.confirmation_id?.trim();
    if (!id) throw new AppError('CONFIRMATION_REQUIRED', 'place_order needs a confirmation_id from preview_order.');
    // "Not yet" must be remembered in the database, so it is returned (and committed) instead of thrown.
    const outcome = await this.db.tx(async (q): Promise<Outcome> => {
      await q.query('select 1 from carts where user_id = $1 for update', [userId]);
      const [confirmation] = await q.query(
        'select *, expires_at <= now() as expired from confirmations where id = $1 and user_id = $2 for update',
        [id, userId],
      );
      // The person approved it in Twiggy, which placed the order. Asking again is how the assistant finds out.
      if (confirmation?.used_at && confirmation.approved_at) return { alreadyPlaced: confirmation.order_id };
      assertUsable(confirmation);
      const cart = await this.carts.load(userId, q);
      if (contentHash(cart) !== confirmation!.cart_hash) {
        throw new AppError(
          'CART_CHANGED',
          'The cart or profile changed after the preview. Call preview_order again and show the user the new total.',
        );
      }
      assertOrderable(cart.view);
      const notYet = await this.missingAgreement(confirmation!, cart, input, actor, q);
      if (notYet) return { notYet };
      return { placed: await this.record(userId, id, cart, actor, q) };
    });
    if ('notYet' in outcome) {
      if (outcome.notYet.code === 'APPROVAL_REQUIRED') this.bus.publish({ type: 'approval', userId });
      throw outcome.notYet;
    }
    if ('alreadyPlaced' in outcome) return this.orders.get(userId, outcome.alreadyPlaced);
    this.bus.publish({ type: 'cart', userId });
    this.bus.publish({ type: 'order', userId, orderId: outcome.placed, status: 'PLACED' });
    return this.orders.get(userId, outcome.placed);
  }

  /** What still stands between a valid confirmation id and an order, or null when nothing does. */
  private async missingAgreement(conf: Row, cart: LoadedCart, input: PlaceInput, actor: Actor, q: Queryable) {
    if (actor.kind === 'human') return null; // they are looking at the bill in Twiggy itself
    const { view, profile } = cart;
    const big = view.total > rules.highValueRupees;

    if (big && (!conf.second_id || input.second_confirmation_id?.trim() !== conf.second_id)) {
      const second = conf.second_id ?? newSecret('cnf2');
      await q.query('update confirmations set second_id = $2 where id = $1', [conf.id, second]);
      return new AppError(
        'SECOND_CONFIRMATION_REQUIRED',
        `Not placed yet. ${rupees(view.total)} is above ${rupees(rules.highValueRupees)}, so the user must confirm a second time. Stop and ask them now. Only after another yes, call place_order with both ids.`,
        { total: view.total, confirmation_id: conf.id, second_confirmation_id: second },
      );
    }
    if (!big && conf.over_budget && !input.accept_over_budget) {
      return new AppError(
        'OVER_BUDGET_CONFIRMATION_REQUIRED',
        `Not placed yet. ${rupees(view.total)} is over the user's usual budget of ${rupees(profile.budget ?? 0)}. Tell them, and if they agree call place_order again with accept_over_budget: true.`,
        { total: view.total, usual_budget: profile.budget, confirmation_id: conf.id },
      );
    }
    const wantsToApprove = profile.approval === 'always' || (profile.approval === 'big' && big);
    if (actor.kind === 'assistant' && wantsToApprove && !conf.approved_at) {
      await q.query('update confirmations set approval_requested_at = now(), requested_by = $2 where id = $1', [
        conf.id,
        actor.name,
      ]);
      return new AppError(
        'APPROVAL_REQUIRED',
        'Not placed yet. This person approves orders from assistants in Twiggy itself. Give them the approve_url. As soon as they approve, the order is placed. Then call track_order.',
        { total: view.total, confirmation_id: conf.id, approve_path: `/approve/${conf.id}` },
      );
    }
    return null;
  }

  private async record(userId: string, confirmationId: string, cart: LoadedCart, actor: Actor, q: Queryable) {
    const { view, profile } = cart;
    const id = newOrderId();
    await q.query(
      `insert into orders (id, user_id, restaurant_id, status, total, eta_minutes, address_line, city, placed_via, next_status_at)
       values ($1, $2, $3, 'PLACED', $4, $5, $6, $7, $8, now() + $9 * interval '1 second')`,
      [
        id,
        userId,
        view.restaurant!.restaurant_id,
        view.total,
        view.eta_minutes,
        streetAddress(profile),
        profile.city,
        actor.name,
        config.simStepSeconds,
      ],
    );
    await q.query(
      `insert into order_items (order_id, dish_id, name, price, quantity, added_by)
       select $1, x.dish_id, x.name, x.price, x.quantity, x.added_by
         from jsonb_to_recordset($2::jsonb) as x(dish_id text, name text, price int, quantity int, added_by text)`,
      [id, JSON.stringify(view.items)],
    );
    await q.query(
      `insert into order_events (order_id, status, at) select id, 'PLACED', placed_at from orders where id = $1`,
      [id],
    );
    await q.query('update confirmations set used_at = now(), order_id = $2 where id = $1', [confirmationId, id]);
    await q.query('delete from cart_items where user_id = $1', [userId]);
    await q.query(
      'update group_orders set closed_at = now(), order_id = $2 where host_user_id = $1 and closed_at is null',
      [userId, id],
    );
    await this.carts.touch(userId, q);
    return id;
  }

  /** Orders that assistants want to place and the person has not answered yet. */
  async approvals(userId: string) {
    const rows = await this.db.query(
      `select id, requested_by, total, cart_hash, expires_at from confirmations
        where user_id = $1 and approval_requested_at is not null and approved_at is null
          and used_at is null and declined_at is null and expires_at > now()
        order by approval_requested_at desc`,
      [userId],
    );
    if (!rows.length) return [];
    const cart = await this.carts.load(userId);
    return rows
      .filter((r) => cart.view.items.length > 0 && r.cart_hash === contentHash(cart))
      .map((r) => ({
        confirmation_id: r.id as string,
        assistant: r.requested_by as string,
        expires_at: (r.expires_at as Date).toISOString(),
        restaurant: cart.view.restaurant!,
        items: cart.view.items,
        total: cart.view.total,
        eta_minutes: cart.view.eta_minutes!,
        deliver_to: `${streetAddress(cart.profile)}, ${cart.profile.city}`,
        requires_second_confirmation: cart.view.total > rules.highValueRupees,
        checks: checksFor(cart, cart.view.avoiding_allergens, null),
      }));
  }

  /** The person's own tap in Twiggy. It places the order there and then. */
  async approve(userId: string, confirmationId: string): Promise<OrderView> {
    const [row] = await this.db.query(
      `update confirmations set approved_at = now()
        where id = $1 and user_id = $2 and approval_requested_at is not null and used_at is null and declined_at is null
        returning requested_by`,
      [confirmationId, userId],
    );
    if (!row) throw new AppError('NOT_FOUND', 'That request is no longer waiting for you.');
    return this.place(userId, { confirmation_id: confirmationId }, { kind: 'human', name: row.requested_by });
  }

  async decline(userId: string, confirmationId: string) {
    await this.db.query(
      `update confirmations set declined_at = now()
        where id = $1 and user_id = $2 and approval_requested_at is not null and used_at is null`,
      [confirmationId, userId],
    );
    this.bus.publish({ type: 'approval', userId });
  }
}

/** Everything the user agreed to. The same dishes, prices, address and food rules give the same value. */
function contentHash({ view, profile }: LoadedCart): string {
  const { diet, allergens, budget, city } = profile;
  const dishes = view.items.map((i) => [i.dish_id, i.guest_id, i.quantity, i.price]).sort();
  const agreed = [view.restaurant?.restaurant_id, dishes, streetAddress(profile), city, diet, allergens, budget];
  return createHash('sha256')
    .update(JSON.stringify([...agreed, view.avoiding_allergens]))
    .digest('hex');
}

function assertUsable(confirmation: Row | undefined) {
  if (!confirmation) {
    throw new AppError(
      'CONFIRMATION_INVALID',
      'That confirmation id is not valid. Ids come from preview_order. If you no longer have it, call preview_order: an unchanged cart gets the same id back, and next_step says whether the user has to be asked again.',
    );
  }
  if (confirmation.used_at) {
    throw new AppError(
      'CONFIRMATION_USED',
      `That confirmation id was already used for order ${confirmation.order_id}. Do not order again unless the user asks for a new order.`,
      { order_id: confirmation.order_id },
    );
  }
  if (confirmation.declined_at) throw new AppError('DECLINED', 'The user declined this order in Twiggy.');
  if (confirmation.expired) {
    throw new AppError(
      'CONFIRMATION_EXPIRED',
      'That confirmation id has expired. Call preview_order again and ask the user again.',
    );
  }
}

function assertOrderable(view: CartView) {
  if (!view.items.length) throw new AppError('CART_EMPTY', 'The cart is empty. Add a dish first.');
  const [problem] = view.problems;
  if (!problem) return;
  throw new AppError(problem.code, `${problem.message} Remove it before ordering.`, {
    problems: view.problems.map((p) => p.message),
  });
}

function assertFree(view: CartView, avoid: string[]) {
  const item = view.items.find((i) => allergenHits(avoid, i).length);
  if (!item) return;
  const contains = allergenHits(avoid, item).map(allergenLabel).join(' and ');
  throw new AppError('ALLERGEN_BLOCKED', `${item.name} contains ${contains}. Remove it before ordering.`, {
    dish_id: item.dish_id,
  });
}

/** Assistants like to pass the saved budget as if it were a limit. Only they know what the user really said. */
function overLimit(total: number, limit: number, budget: number | null) {
  const what =
    limit === budget
      ? `If the user named ${rupees(limit)} as the limit for this order, swap or remove something. If it is only the usual budget from their profile, it is a guide: preview again without max_total and tell them the total.`
      : `Swap or remove something. If the user has agreed to pay ${rupees(total)}, preview again without max_total.`;
  return new AppError('BUDGET_EXCEEDED', `The cart is ${rupees(total)}, over the ${rupees(limit)} limit. ${what}`, {
    total,
    max_total: limit,
  });
}

/** The planned party, and who of them has no dish in the cart any more. */
function tableOf({ party, view }: LoadedCart) {
  const seats = party ? seatsFor(party) : [];
  return { seats, unfed: withoutDish(seats, view.items) };
}

/** What the code has just verified, in words a person can check at a glance. */
function checksFor(cart: LoadedCart, avoid: string[], limit: number | null): string[] {
  const { view, profile, guests } = cart;
  const checks = avoid.filter(isLabelled).map((a) => `No ${allergenPlural(a)}`);
  for (const { name, allergens } of guests) {
    checks.push(`Safe for ${name}: no ${allergens.map(allergenPlural).join(' or ')}`);
  }
  if (profile.diet !== 'nonveg') checks.push(`Everything is ${dietLabel[profile.diet]}`);
  const { seats, unfed } = tableOf(cart);
  if (seats.length && !unfed.length) {
    const needs = needsOf(seats);
    checks.push(`Something for all ${seats.length}${needs.length ? `, including ${needs.join(' and ')}` : ''}`);
  }
  checks.push(`Open now and delivers to ${profile.city}`);
  if (limit != null) checks.push(`Within your ${rupees(limit)} limit`);
  else if (profile.budget != null && !view.over_budget) checks.push(`Within your usual ${rupees(profile.budget)}`);
  return checks;
}

function warningsFor(cart: LoadedCart, avoid: string[], overBudget: boolean, needsTwo: boolean): string[] {
  const { view } = cart;
  const warnings: string[] = [];
  const { seats, unfed } = tableOf(cart);
  if (unfed.length) {
    const [need] = needsOf(unfed);
    warnings.push(
      need
        ? `This meal is for ${seats.length}, and nothing in it is left for the person who needs: ${need}.`
        : `This meal is for ${seats.length}, but ${unfed.length === 1 ? 'one person has' : `${unfed.length} people have`} no dish.`,
    );
  }
  if (needsTwo) {
    warnings.push(
      `This order is ${rupees(view.total)}, above ${rupees(rules.highValueRupees)}. The user will be asked to confirm twice.`,
    );
  }
  if (overBudget) {
    const over = rupees(view.total - view.usual_budget!);
    warnings.push(
      `This order is ${over} over the user's usual budget of ${rupees(view.usual_budget!)}. Tell them when you ask for a yes.`,
    );
  }
  const unverified = unverifiedAllergens({ allergens: avoid });
  if (unverified.length) {
    const names = unverified.map(allergenLabel).join(', ');
    warnings.push(`Restaurants do not label ${names}. The user should check with ${view.restaurant!.name}.`);
  }
  return warnings;
}

/**
 * Written for the assistant. Many apps keep only the text of earlier turns, so an assistant may preview again after
 * the user has said yes. It is then told that this is the same cart, or it would ask for a yes for ever.
 */
function nextStep(confirmation: Row, repeated: boolean, view: CartView): string {
  if (confirmation.second_id) {
    return `The user already confirmed once and has to confirm a second time because of the amount. If they have now said yes again: ${placing(confirmation, view)} If not, ask them. Nothing has been ordered.`;
  }
  if (repeated) {
    return `You previewed this exact cart a moment ago. If the user has said yes to it, do not ask again. ${placing(confirmation, view)} If they have not answered yet, ask them. Nothing has been ordered.`;
  }
  return `Show this order to the user and ask for a yes. When they say yes: ${placing(confirmation, view)} Nothing has been ordered or charged.`;
}

/** The exact call that places this order. */
function placing(confirmation: Row, view: CartView): string {
  const args = [`confirmation_id "${confirmation.id}"`];
  if (confirmation.second_id) args.push(`second_confirmation_id "${confirmation.second_id}"`);
  else if (confirmation.over_budget && view.total <= rules.highValueRupees) args.push('accept_over_budget true');
  return `Call place_order with ${args.join(' and ')}.`;
}
