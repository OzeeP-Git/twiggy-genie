import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { ToolName } from '../mcp/schemas.ts';
import { summarize } from '../mcp/summaries.ts';
import type { CartView } from '../services/cart.ts';
import type { DishView } from '../services/search.ts';
import type { OrderView } from '../services/orders.ts';
import type { MealPlan, PlanInput } from '../services/planner.ts';
import type { Understanding } from './language.ts';

export interface Preview {
  confirmation_id: string;
  expires_at: string;
  restaurant: { restaurant_id: string; name: string };
  items: CartView['items'];
  total: number;
  eta_minutes: number;
  deliver_to: string;
  usual_budget: number | null;
  over_budget: boolean;
  requires_second_confirmation: boolean;
  second_confirmation_id: string | null;
  checks: string[];
  warnings: string[];
}
export interface Option extends Pick<
  DishView,
  | 'dish_id'
  | 'name'
  | 'price'
  | 'eta_minutes'
  | 'veg_type'
  | 'spice_level'
  | 'rating'
  | 'restaurant_id'
  | 'restaurant_name'
  | 'times_ordered'
> {}

/** Everything Genie remembers between turns. Stored with the conversation. */
export interface ChatState {
  turn: number;
  limits: { max_total?: number; max_eta?: number; min_spice?: number; max_spice?: number };
  exclude_allergens: string[];
  veg_only: boolean;
  /** The preview the user has been shown and may say yes to. */
  pending: { id: string; total: number; turn: number; over_budget: boolean; second_id?: string } | null;
  options: Option[];
  /** Set when options were offered as replacements for a dish Genie picked itself. */
  picked: string | null;
  quantity: number | null;
  /** The last meal planned for several people, so that "cheaper" or "the second one" can change it. */
  group: { input: PlanInput; plans: Pick<MealPlan, 'restaurant_id' | 'restaurant_name' | 'total'>[] } | null;
  asked:
    | { kind: 'clarify'; turn: number; original: string }
    | { kind: 'raise_limit' | 'choose' | 'plan' | 'cancel'; turn: number }
    | { kind: 'replace'; dish_id: string; name: string; quantity: number; turn: number }
    | null;
  order_id: string | null;
}
export const newState = (): ChatState => ({
  turn: 0,
  limits: {},
  exclude_allergens: [],
  veg_only: false,
  pending: null,
  options: [],
  picked: null,
  quantity: null,
  group: null,
  asked: null,
  order_id: null,
});

export type Part =
  | {
      type: 'tool';
      name: string;
      args: Record<string, unknown>;
      ok: boolean;
      summary: string;
      ms: number;
      blocked_by?: 'genie';
    }
  | { type: 'preview'; preview: Preview; second?: boolean }
  | { type: 'options'; options: Option[] }
  | { type: 'plans'; plans: MealPlan[]; people: number; in_cart: string | null }
  | { type: 'order'; order: OrderView }
  | { type: 'chips'; chips: string[] };
export type Emit = (
  event:
    { type: 'tool_start'; name: string } | { type: 'text'; delta: string } | { type: 'cart'; cart: CartView } | Part,
) => void;

export interface ToolError {
  code: string;
  message: string;
  [key: string]: unknown;
}
export type ToolResult<T> = { ok: true; data: T } | { ok: false; error: ToolError };

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;
/** Genie's only way to touch Twiggy: the same MCP endpoint every other assistant uses. MCP_URL points it at another server. */
export async function connectMcp(token: string, localFetch: Fetch) {
  const client = new Client({ name: 'genie', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(process.env.MCP_URL || 'http://twiggy.internal/mcp'), {
      ...(process.env.MCP_URL ? {} : { fetch: localFetch }),
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

/**
 * Wraps the MCP client with the checks that must not depend on a model's good behaviour:
 * the user's stated limits are merged into every call, a mere question never fills the cart, and place_order is
 * refused unless the user agreed, in this message, to a preview they were shown in an earlier one.
 */
export class Toolbox {
  calls = 0;
  cart: CartView | null = null;
  preview: Preview | null = null;
  order: OrderView | null = null;
  /** The cart changed and has not been previewed since. */
  dirty = false;
  /** This turn looked for dishes. */
  searched = false;
  readonly state: ChatState;
  private readonly client: Client;
  private readonly emit: Emit;
  private readonly user: Pick<Understanding, 'looksAffirmative' | 'asksOnly'>;
  constructor(client: Client, state: ChatState, emit: Emit, user: Toolbox['user']) {
    this.client = client;
    this.state = state;
    this.emit = emit;
    this.user = user;
  }

  private constrain(name: ToolName, args: Record<string, any>): Record<string, unknown> {
    const { limits, exclude_allergens, veg_only } = this.state;
    const out: Record<string, any> = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null)); // models send null for "not given"
    if (['search_restaurants', 'get_menu', 'plan_group_meal', 'add_to_cart', 'preview_order'].includes(name)) {
      const all = [...new Set([...(args.exclude_allergens ?? []), ...exclude_allergens])];
      if (all.length) out.exclude_allergens = all;
      else delete out.exclude_allergens;
    }
    if (veg_only && ['search_restaurants', 'get_menu', 'plan_group_meal', 'add_to_cart'].includes(name)) {
      out.veg_only = true;
    }
    if (name === 'search_restaurants' || name === 'plan_group_meal') {
      if (limits.max_total != null) out.max_total = Math.min(args.max_total ?? Infinity, limits.max_total);
      if (limits.max_eta != null) out.max_eta_minutes = Math.min(args.max_eta_minutes ?? Infinity, limits.max_eta);
    }
    // The cart holds the previous plan, which the new one is meant to replace.
    if (name === 'plan_group_meal' && this.state.group && out.add_best_to_cart) out.replace_cart = true;
    if (name === 'preview_order') {
      delete out.max_total;
      if (limits.max_total != null) out.max_total = limits.max_total;
    }
    if (name === 'place_order') {
      const pending = this.state.pending;
      delete out.second_confirmation_id;
      delete out.accept_over_budget;
      if (pending?.second_id) out.second_confirmation_id = pending.second_id;
      if (pending?.over_budget) out.accept_over_budget = true;
    }
    return out;
  }

  private gate(name: ToolName, args: Record<string, unknown>): ToolError | null {
    if (this.user.asksOnly && (name === 'add_to_cart' || args.add_best_to_cart))
      return {
        code: 'ONLY_A_QUESTION',
        message:
          'The user asked something and has not ordered. Answer, name up to three dishes with their prices, and offer to add one. Leave the cart as it is.',
      };
    if (name !== 'place_order') return null;
    const { pending, turn } = this.state;
    if (!pending)
      return {
        code: 'NO_PREVIEW',
        message: 'There is no preview waiting for an answer. Call preview_order, show it, and stop.',
      };
    if (pending.turn < turn - 1)
      return {
        code: 'STALE_PREVIEW',
        message: 'That preview is not what the user was just asked about. Call preview_order again, show it, and stop.',
      };
    if (pending.turn >= turn)
      return {
        code: 'WAIT_FOR_USER',
        message: 'The user has not seen this preview yet. Stop and wait for their reply.',
      };
    if (!this.user.looksAffirmative)
      return { code: 'NO_CLEAR_YES', message: 'The user has not clearly said yes in their latest message. Ask them.' };
    if (args.confirmation_id !== pending.id)
      return {
        code: 'WRONG_CONFIRMATION',
        message: 'That is not the confirmation id of the preview the user agreed to.',
      };
    return null;
  }

  async call<T = any>(name: ToolName, rawArgs: Record<string, unknown> = {}): Promise<ToolResult<T>> {
    const args = this.constrain(name, rawArgs);
    const started = performance.now();
    this.emit({ type: 'tool_start', name });
    const blocked = this.gate(name, args);
    let result: ToolResult<any>;
    if (blocked) result = { ok: false, error: blocked };
    else {
      this.calls++;
      const response = await this.client.callTool({ name, arguments: args });
      const text = (response.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text ?? '';
      if (!response.isError) result = { ok: true, data: response.structuredContent };
      else {
        let error: ToolError;
        try {
          error = JSON.parse(text).error;
        } catch {
          error = { code: 'INVALID_INPUT', message: text };
        }
        result = { ok: false, error };
      }
    }
    this.searched ||= ['search_restaurants', 'get_menu', 'plan_group_meal'].includes(name);
    this.remember(name, args, result);
    this.emit({
      type: 'tool',
      name,
      args,
      ok: result.ok,
      ms: Math.round(performance.now() - started),
      summary: result.ok ? summarize(name, result.data) : result.error.message,
      ...(blocked ? { blocked_by: 'genie' as const } : {}),
    });
    if (result.ok && result.data.cart) this.emit({ type: 'cart', cart: result.data.cart });
    if (name === 'preview_order' && result.ok) this.emit({ type: 'preview', preview: result.data });
    if (name === 'plan_group_meal' && result.ok && result.data.plans.length > 1) {
      const { plans, people, cart } = result.data;
      this.emit({ type: 'plans', plans, people, in_cart: cart?.restaurant?.restaurant_id ?? null });
    }
    if (result.ok && result.data.order) this.emit({ type: 'order', order: result.data.order });
    return result;
  }

  private remember(name: ToolName, args: Record<string, unknown>, result: ToolResult<any>) {
    const s = this.state;
    if (result.ok) {
      if (result.data.cart) this.cart = result.data.cart;
      if (name === 'plan_group_meal' && result.data.plans.length) {
        const { guests, query, cuisine, min_spice, max_spice } = args as unknown as PlanInput;
        // Taking one of the plans leaves the others on the table. Money and time limits live in the state, not here.
        const plans = args.restaurant_id && s.group ? s.group.plans : result.data.plans;
        s.group = { input: { guests, query, cuisine, min_spice, max_spice }, plans: plans.map(brief) };
        s.options = [];
      }
      if (name === 'add_to_cart' || name === 'update_cart_item' || (name === 'plan_group_meal' && result.data.cart)) {
        s.pending = null;
        this.preview = null;
        this.dirty = true;
        if ((name === 'add_to_cart' && args.replace_cart) || !this.cart?.items.length) s.group = null;
      }
      if (name === 'preview_order') {
        this.preview = result.data;
        this.dirty = false;
        s.pending = {
          id: result.data.confirmation_id,
          total: result.data.total,
          turn: s.turn,
          over_budget: result.data.over_budget,
          // They already said yes to this very cart once, so the next yes is the second.
          ...(result.data.second_confirmation_id ? { second_id: result.data.second_confirmation_id } : {}),
        };
      }
      if (name === 'place_order') {
        const { exclude_allergens } = s;
        Object.assign(s, newState(), { turn: s.turn, exclude_allergens, order_id: result.data.order.order_id });
        this.order = result.data.order;
        this.cart = null;
        this.dirty = false;
      }
    } else if (name === 'place_order' && s.pending) {
      if (result.error.code === 'SECOND_CONFIRMATION_REQUIRED')
        Object.assign(s.pending, { second_id: result.error.second_confirmation_id, turn: s.turn });
      else if (/^(CONFIRMATION|CART_|ALLERGEN|DIET|RESTAURANT)/.test(result.error.code)) s.pending = null;
    }
  }
}

const brief = ({ restaurant_id, restaurant_name, total }: MealPlan) => ({ restaurant_id, restaurant_name, total });
