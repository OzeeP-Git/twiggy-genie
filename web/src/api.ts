export interface CartLine { dish_id: string; name: string; quantity: number; price: number; line_total: number; veg_type: VegType; spice_level: number; allergens: string[]; added_by: string | null; guest_id: string | null }
export type VegType = 'veg' | 'egg' | 'nonveg';
export interface Cart {
  restaurant: { restaurant_id: string; name: string } | null; items: CartLine[]; item_count: number; total: number; eta_minutes: number | null;
  budget: number | null; over_budget: boolean; problems: { code: string; message: string }[];
}
export interface Group { code: string; restaurant_name: string }
export interface Order {
  order_id: string; status: string; restaurant: { name: string }; total: number; eta_minutes: number; address: string; placed_at: string; cancellable: boolean;
  items: { dish_id: string; name: string; quantity: number; price: number; added_by: string | null }[]; timeline: { status: string; at: string }[];
}
export interface Profile { diet: string; allergens: string[]; budget: number | null; address_line: string; city: string }
export interface User { id: string; name: string; email: string | null; kind: string }
export interface Option { dish_id: string; name: string; price: number; eta_minutes: number; veg_type: VegType; spice_level: number; rating: number; restaurant_name: string }
export interface Preview { confirmation_id: string; restaurant: { name: string }; items: CartLine[]; total: number; eta_minutes: number; deliver_to: string; over_budget: boolean; budget: number | null; requires_second_confirmation: boolean }
export type Part =
  | { type: 'tool'; name: string; args: Record<string, unknown>; ok: boolean; summary: string; ms: number; blocked_by?: 'genie' }
  | { type: 'preview'; preview: Preview } | { type: 'options'; options: Option[] } | { type: 'order'; order: Order } | { type: 'chips'; chips: string[] };
export type ChatEvent = Part | { type: 'tool_start'; name: string } | { type: 'text'; delta: string } | { type: 'cart'; cart: Cart };

export class ApiError extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

export async function api<T = any>(path: string, options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: { ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...options.headers },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch { throw new ApiError('OFFLINE', 'Twiggy could not be reached. Check your connection and try again.'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error?.code ?? 'INTERNAL', body.error?.message ?? 'Something went wrong. Try again.');
  return body;
}

/** Posts a message and calls back for every event as it streams in. */
export async function streamChat(message: string, onEvent: (e: ChatEvent) => void): Promise<void> {
  const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) }).catch(() => null);
  if (!res) throw new ApiError('OFFLINE', 'Twiggy could not be reached. Check your connection and try again.');
  if (!res.ok || !res.body) { const b = await res.json().catch(() => ({})); throw new ApiError(b.error?.code ?? 'INTERNAL', b.error?.message ?? 'Something went wrong. Try again.'); }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop()!;
    for (const block of blocks) {
      const match = /^event: (\w+)\ndata: (.*)$/s.exec(block);
      if (!match) continue;
      const data = JSON.parse(match[2]!);
      if (match[1] === 'error') throw new ApiError('CHAT', data.message);
      if (match[1] !== 'done') onEvent(data);
    }
  }
}

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const DIETS: [string, string][] = [['veg', 'Veg'], ['jain', 'Jain'], ['eggetarian', 'Veg + egg'], ['nonveg', 'Non-veg']];
export const ALLERGENS: [string, string][] = [['peanut', 'Peanuts'], ['tree_nut', 'Tree nuts'], ['dairy', 'Dairy'], ['gluten', 'Gluten'], ['soy', 'Soy'], ['egg', 'Egg'], ['shellfish', 'Shellfish']];
export const STEPS: [string, string][] = [['PLACED', 'Placed'], ['ACCEPTED', 'Accepted'], ['PREPARING', 'Preparing'], ['OUT_FOR_DELIVERY', 'On the way'], ['DELIVERED', 'Delivered']];
