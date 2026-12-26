import * as z from 'zod';
import { toolSchemas, type ToolName } from './schemas.ts';

/** Other names that scripts and models use for the same thing. */
const lineAliases = { id: 'dish_id', item_id: 'dish_id', dish: 'dish_id', qty: 'quantity', count: 'quantity' };
const searchAliases = {
  q: 'query',
  search: 'query',
  text: 'query',
  keyword: 'query',
  dish: 'query',
  veg: 'veg_only',
  is_veg: 'veg_only',
  vegetarian: 'veg_only',
  pure_veg: 'veg_only',
  price_max: 'max_price',
  budget: 'max_total',
  max_budget: 'max_total',
  eta: 'max_eta_minutes',
  max_eta: 'max_eta_minutes',
  max_delivery_minutes: 'max_eta_minutes',
  max_delivery_time: 'max_eta_minutes',
  rating: 'min_rating',
  allergens: 'exclude_allergens',
  avoid: 'exclude_allergens',
  avoid_allergens: 'exclude_allergens',
  sort: 'sort_by',
};
const aliases: Partial<Record<ToolName, Record<string, string>>> = {
  search_restaurants: searchAliases,
  get_menu: { id: 'restaurant_id', restaurant: 'restaurant_id' },
  add_to_cart: lineAliases,
  update_cart_item: lineAliases,
  plan_group_meal: { ...searchAliases, people: 'guests' },
  preview_order: { budget: 'max_total', max_budget: 'max_total' },
  place_order: {
    id: 'confirmation_id',
    confirmation: 'confirmation_id',
    confirmation_code: 'confirmation_id',
    confirmation_token: 'confirmation_id',
    preview_id: 'confirmation_id',
  },
  track_order: { id: 'order_id' },
  cancel_order: { id: 'order_id' },
};

const inner = (schema: z.ZodType): z.ZodType =>
  schema instanceof z.ZodOptional ? inner(schema.unwrap() as z.ZodType) : schema;

/** "₹300", "2" and "peanut, soy" are what someone means by 300, 2 and ["peanut", "soy"]. */
function coerce(schema: z.ZodType, value: unknown): unknown {
  const wanted = inner(schema);
  if (wanted instanceof z.ZodNumber && typeof value === 'string') {
    const number = Number(value.replace(/₹|,|\s|rs\.?|inr/gi, ''));
    return value.trim() && Number.isFinite(number) ? number : value;
  }
  if (wanted instanceof z.ZodBoolean && typeof value === 'string') {
    if (/^(true|yes|1)$/i.test(value.trim())) return true;
    if (/^(false|no|0)$/i.test(value.trim())) return false;
  }
  if (wanted instanceof z.ZodArray && typeof value === 'string') {
    if (value.trim().startsWith('[')) {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value.split(/[,;]/).flatMap((part) => part.trim() || []);
  }
  if (wanted instanceof z.ZodArray && value && typeof value === 'object' && !Array.isArray(value)) return [value];
  if (wanted instanceof z.ZodString && typeof value === 'number') return String(value);
  if (wanted instanceof z.ZodEnum && typeof value === 'string') return value.trim().toLowerCase();
  return value;
}

/**
 * Accepts what clients commonly send before the schema is applied: camelCase and short names, null or an empty string
 * for "not given", numbers and lists written as text. Meaning is never guessed; anything unclear is left for the schema to refuse.
 */
export function normalizeArguments(name: string, given: unknown): Record<string, unknown> {
  let args = given;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return {};
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const shape = (toolSchemas[name as ToolName]?.input.shape ?? {}) as Record<string, z.ZodType>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined || value === '') continue;
    const snake = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const target = shape[snake] ? snake : (aliases[name as ToolName]?.[snake] ?? snake);
    if (target in out) continue;
    out[target] = shape[target] ? coerce(shape[target], value) : value;
  }
  return out;
}

/** Applies normalizeArguments to every tool call in a JSON-RPC body. */
export function normalizeBody(body: unknown) {
  for (const message of [body].flat() as { method?: string; params?: { name?: string; arguments?: unknown } }[]) {
    if (message?.method !== 'tools/call' || !message.params) continue;
    message.params.arguments = normalizeArguments(String(message.params.name), message.params.arguments);
  }
}
