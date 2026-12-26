import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { CartView } from '../services/cart.ts';
import type { DishView } from '../services/catalogue.ts';
import type { OrderView } from '../services/orders.ts';
import type { ToolName } from '../mcp/schemas.ts';

export interface Preview {
  confirmation_id: string; expires_at: string; restaurant: { restaurant_id: string; name: string }; items: CartView['items']; total: number;
  eta_minutes: number; deliver_to: string; over_budget: boolean; budget: number | null; requires_second_confirmation: boolean; warnings: string[];
}
export interface Option extends Pick<DishView, 'dish_id' | 'name' | 'price' | 'eta_minutes' | 'veg_type' | 'spice_level' | 'rating' | 'restaurant_id' | 'restaurant_name'> {}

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
  asked: { kind: 'clarify'; turn: number; original: string } | { kind: 'raise_limit' | 'choose'; turn: number }
    | { kind: 'replace'; dish_id: string; name: string; quantity: number; turn: number } | null;
  order_id: string | null;
}
export const newState = (): ChatState => ({
  turn: 0, limits: {}, exclude_allergens: [], veg_only: false, pending: null, options: [], picked: null, quantity: null, asked: null, order_id: null,
});

export type Part =
  | { type: 'tool'; name: string; args: Record<string, unknown>; ok: boolean; summary: string; ms: number; blocked_by?: 'genie' }
  | { type: 'preview'; preview: Preview; second?: boolean }
  | { type: 'options'; options: Option[] }
  | { type: 'order'; order: OrderView }
  | { type: 'chips'; chips: string[] };
export type Emit = (event: { type: 'tool_start'; name: string } | { type: 'text'; delta: string } | { type: 'cart'; cart: CartView } | Part) => void;

export interface ToolError { code: string; message: string; [key: string]: unknown }
export type ToolResult<T> = { ok: true; data: T } | { ok: false; error: ToolError };

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;
/** Genie's only way to touch Twiggy: the same MCP endpoint every other assistant uses. MCP_URL points it at another server. */
export async function connectMcp(token: string, localFetch: Fetch) {
  const client = new Client({ name: 'genie', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(process.env.MCP_URL || 'http://twiggy.internal/mcp'), {
    ...(process.env.MCP_URL ? {} : { fetch: localFetch }),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return client;
}

/**
 * Wraps the MCP client with the checks that must not depend on a model's good behaviour:
 * the user's stated limits are merged into every call, and place_order is refused unless the user
 * agreed, in this message, to a preview they were shown in an earlier one.
 */
export class Toolbox {
  calls = 0;
  cart: CartView | null = null;
  preview: Preview | null = null;
  order: OrderView | null = null;
  /** The cart changed and has not been previewed since. */
  dirty = false;
  readonly state: ChatState;
  private readonly client: Client;
  private readonly emit: Emit;
  private readonly userAgreed: boolean;
  constructor(client: Client, state: ChatState, emit: Emit, userAgreed: boolean) {
    this.client = client; this.state = state; this.emit = emit; this.userAgreed = userAgreed;
  }

  private constrain(name: ToolName, args: Record<string, any>): Record<string, unknown> {
    const { limits, exclude_allergens, veg_only } = this.state;
    const out: Record<string, any> = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null)); // models send null for "not given"
    if (['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order'].includes(name)) {
      const all = [...new Set([...(args.exclude_allergens ?? []), ...exclude_allergens])];
      if (all.length) out.exclude_allergens = all; else delete out.exclude_allergens;
    }
    if (veg_only && ['search_restaurants', 'get_menu', 'add_to_cart'].includes(name)) out.veg_only = true;
    if (name === 'search_restaurants') {
      if (limits.max_total != null) out.max_price = Math.min(args.max_price ?? Infinity, limits.max_total);
      if (limits.max_eta != null) out.max_eta_minutes = Math.min(args.max_eta_minutes ?? Infinity, limits.max_eta);
    }
    if (name === 'preview_order') {
      delete out.max_total;
      if (limits.max_total != null) out.max_total = limits.max_total;
    }
    if (name === 'place_order') {
      const pending = this.state.pending;
      delete out.second_confirmation_id; delete out.accept_over_budget;
      if (pending?.second_id) out.second_confirmation_id = pending.second_id;
      if (pending?.over_budget) out.accept_over_budget = true;
    }
    return out;
  }

  private gate(name: ToolName, args: Record<string, unknown>): ToolError | null {
    if (name !== 'place_order') return null;
    const { pending, turn } = this.state;
    if (!pending) return { code: 'NO_PREVIEW', message: 'There is no preview waiting for an answer. Call preview_order, show it, and stop.' };
    if (pending.turn < turn - 1) return { code: 'STALE_PREVIEW', message: 'That preview is not what the user was just asked about. Call preview_order again, show it, and stop.' };
    if (pending.turn >= turn) return { code: 'WAIT_FOR_USER', message: 'The user has not seen this preview yet. Stop and wait for their reply.' };
    if (!this.userAgreed) return { code: 'NO_CLEAR_YES', message: 'The user has not clearly said yes in their latest message. Ask them.' };
    if (args.confirmation_id !== pending.id) return { code: 'WRONG_CONFIRMATION', message: 'That is not the confirmation id of the preview the user agreed to.' };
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
        try { error = JSON.parse(text).error; } catch { error = { code: 'INVALID_INPUT', message: text }; }
        result = { ok: false, error };
      }
    }
    this.remember(name, result);
    this.emit({
      type: 'tool', name, args, ok: result.ok, ms: Math.round(performance.now() - started),
      summary: result.ok ? summarize(name, result.data) : result.error.message, ...(blocked ? { blocked_by: 'genie' as const } : {}),
    });
    if (result.ok && result.data.cart) this.emit({ type: 'cart', cart: result.data.cart });
    if (name === 'preview_order' && result.ok) this.emit({ type: 'preview', preview: result.data });
    if (result.ok && result.data.order) this.emit({ type: 'order', order: result.data.order });
    return result;
  }

  private remember(name: ToolName, result: ToolResult<any>) {
    const s = this.state;
    if (result.ok) {
      if (result.data.cart) this.cart = result.data.cart;
      if (name === 'add_to_cart' || name === 'update_cart_item') { s.pending = null; this.preview = null; this.dirty = true; }
      if (name === 'preview_order') {
        this.preview = result.data; this.dirty = false;
        s.pending = { id: result.data.confirmation_id, total: result.data.total, turn: s.turn, over_budget: result.data.over_budget };
      }
      if (name === 'place_order') {
        const { exclude_allergens } = s;
        Object.assign(s, newState(), { turn: s.turn, exclude_allergens, order_id: result.data.order.order_id });
        this.order = result.data.order; this.cart = null; this.dirty = false;
      }
    } else if (name === 'place_order' && s.pending) {
      if (result.error.code === 'SECOND_CONFIRMATION_REQUIRED') Object.assign(s.pending, { second_id: result.error.second_confirmation_id, turn: s.turn });
      else if (/^(CONFIRMATION|CART_|ALLERGEN|DIET|RESTAURANT)/.test(result.error.code)) s.pending = null;
    }
  }
}

function summarize(name: ToolName, d: any): string {
  switch (name) {
    case 'search_restaurants': return d.total_matching_dishes ? `${d.total_matching_dishes} dishes in ${d.restaurants.length} restaurants` : 'Nothing fits';
    case 'get_menu': return `${d.restaurant.name}: ${d.dishes.filter((x: any) => x.can_order).length} of ${d.dishes.length} dishes allowed`;
    case 'add_to_cart': return `Added ${d.added.quantity} × ${d.added.name}`;
    case 'update_cart_item': case 'view_cart': return `${d.cart.item_count} items, ₹${d.cart.total}`;
    case 'preview_order': return `₹${d.total}, about ${d.eta_minutes} min`;
    case 'place_order': case 'track_order': case 'cancel_order': return `${d.order.order_id}: ${d.order.status}`;
    case 'get_profile': return `${d.diet}, ${d.allergens.length ? `avoids ${d.allergens.join(', ')}` : 'no allergies'}, ${d.city}`;
  }
}
