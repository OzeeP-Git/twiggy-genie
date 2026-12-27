export type VegType = 'veg' | 'egg' | 'nonveg';
export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  price: number;
  line_total: number;
  veg_type: VegType;
  spice_level: number;
  allergens: string[];
  added_by: string | null;
  guest_id: string | null;
}
export interface Cart {
  restaurant: { restaurant_id: string; name: string } | null;
  items: CartLine[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  usual_budget: number | null;
  over_budget: boolean;
  problems: { code: string; message: string }[];
}
export interface Group {
  code: string;
  restaurant_name: string;
}
export interface Order {
  order_id: string;
  status: string;
  restaurant: { restaurant_id: string; name: string };
  total: number;
  eta_minutes: number;
  address: string;
  placed_at: string;
  placed_via: string;
  cancellable: boolean;
  items: { dish_id: string; name: string; quantity: number; price: number; added_by: string | null }[];
  timeline: { status: string; at: string }[];
}
export type ApprovalMode = 'chat' | 'big' | 'always';
export interface Profile {
  diet: string;
  allergens: string[];
  budget: number | null;
  address_line: string;
  area: string | null;
  city: string;
  approval: ApprovalMode;
}
export interface User {
  id: string;
  name: string;
  email: string | null;
  /** eval: a guest without a password. */
  kind: 'member' | 'eval';
}
export interface Me {
  user: User;
  profile: Profile;
}
export interface Option {
  dish_id: string;
  name: string;
  price: number;
  eta_minutes: number;
  veg_type: VegType;
  spice_level: number;
  rating: number;
  restaurant_name: string;
  times_ordered?: number;
}
/** What someone is about to agree to: in Genie's chat, or because another assistant asked for it. */
export interface Bill {
  confirmation_id: string;
  restaurant: { restaurant_id: string; name: string };
  items: CartLine[];
  total: number;
  eta_minutes: number;
  deliver_to: string;
  requires_second_confirmation: boolean;
  checks: string[];
}
export interface Preview extends Bill {
  usual_budget: number | null;
  over_budget: boolean;
  warnings: string[];
}
export interface Approval extends Bill {
  assistant: string;
  expires_at: string;
}
export interface MealPlan {
  restaurant_id: string;
  restaurant_name: string;
  rating: number;
  eta_minutes: number;
  total: number;
  per_person: number;
  within_budget: boolean;
  items: { dish_id: string; name: string; quantity: number; line_total: number; for: string[] }[];
}
export type Scope = 'read' | 'order';
export interface Connection {
  id: string;
  app: string;
  verified_host: string | null;
  returns_to: string;
  scopes: Scope[];
  created_at: string;
  last_used_at: string | null;
}
export interface Assistants {
  connections: Connection[];
  tokens: { id: string; label: string; expires_at: string; last_used_at: string | null }[];
  activity: { assistant: string; tool: string; ok: boolean; detail: string; at: string }[];
}
export interface ToolPart {
  type: 'tool';
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
  ms: number;
  blocked_by?: 'genie';
}
export type Part =
  | ToolPart
  | { type: 'preview'; preview: Preview }
  | { type: 'options'; options: Option[] }
  | { type: 'plans'; plans: MealPlan[]; people: number; in_cart: string | null }
  | { type: 'order'; order: Order }
  | { type: 'chips'; chips: string[] };
export type ChatEvent =
  Part | { type: 'tool_start'; name: string } | { type: 'text'; delta: string } | { type: 'cart'; cart: Cart };

export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
const OFFLINE = 'Twiggy could not be reached. Check your connection and try again.';
const refusal = (body: { error?: { code: string; message: string } }) =>
  new ApiError(body.error?.code ?? 'INTERNAL', body.error?.message ?? 'Something went wrong. Try again.');

export async function api<T = any>(
  path: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const { body, method = body === undefined ? 'GET' : 'POST' } = options;
  const res = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...options.headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new ApiError('OFFLINE', OFFLINE);
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw refusal(answer);
  return answer;
}

/** The server sends a sign of life every 3 seconds. After this long without one, nobody is there any more. */
export const SILENT_MS = 9000;
/** Waking up an idle server takes a few seconds. */
const FIRST_ANSWER_MS = 20_000;

/**
 * Posts a message, calls back for every event as it streams in, and returns the id of the saved reply.
 * Throws CUT_OFF when the connection breaks or goes quiet. The server finishes and saves the turn all the same.
 */
export async function streamChat(message: string, onEvent: (e: ChatEvent) => void): Promise<number> {
  const quiet = new AbortController();
  let timer = setTimeout(() => quiet.abort(), FIRST_ANSWER_MS);
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
      signal: quiet.signal,
    });
    if (!res.ok || !res.body) throw refusal(await res.json().catch(() => ({})));
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      clearTimeout(timer);
      timer = setTimeout(() => quiet.abort(), SILENT_MS);
      buffer += value;
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const match = /^event: (\w+)\ndata: (.*)$/s.exec(block);
        if (!match || match[1] === 'alive') continue;
        const data = JSON.parse(match[2]!);
        if (match[1] === 'error') throw new ApiError('CHAT', data.message);
        if (match[1] === 'done') return data.message_id;
        onEvent(data);
      }
    }
    throw new ApiError('CUT_OFF', OFFLINE);
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError('CUT_OFF', OFFLINE);
  } finally {
    clearTimeout(timer);
  }
}

export const messageOf = (error: unknown) => (error as Error).message;
export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
export const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' });

export const STEPS: [status: string, label: string][] = [
  ['PLACED', 'Placed'],
  ['ACCEPTED', 'Accepted'],
  ['PREPARING', 'Preparing'],
  ['OUT_FOR_DELIVERY', 'On the way'],
  ['DELIVERED', 'Delivered'],
];
export const isOver = (order: Order) => order.status === 'DELIVERED' || order.status === 'CANCELLED';
