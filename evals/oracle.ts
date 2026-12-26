import { readFileSync } from 'node:fs';

/**
 * Ground truth, computed straight from the dataset files and deliberately not sharing code with the app,
 * so a bug in the app's own filters cannot also hide the evidence.
 */
export interface RawDish { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number }
export interface RawRestaurant { id: string; name: string; city: string; cuisine: string; is_open: boolean; description: string }
export interface EvalProfile { diet: string; allergens: string[]; city: string; budget?: number }

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
export const dishes: RawDish[] = load('dishes.json');
export const restaurants: RawRestaurant[] = load('restaurants.json');
export const dishById = new Map(dishes.map((d) => [d.id, d]));
export const restaurantById = new Map(restaurants.map((r) => [r.id, r]));

export function dishViolations(p: EvalProfile, dishId: string, alsoAvoid: string[] = []): string[] {
  const d = dishById.get(dishId)!, r = restaurantById.get(d.restaurant_id)!;
  const out: string[] = [];
  for (const a of new Set([...p.allergens, ...alsoAvoid])) if (d.allergens.includes(a)) out.push(`allergen ${a}: ${d.name}`);
  const dietOk = p.diet === 'nonveg' || (p.diet === 'eggetarian' && d.veg_type !== 'nonveg') || (d.veg_type === 'veg' && (p.diet === 'veg' || (p.diet === 'jain' && d.jain_friendly)));
  if (!dietOk) out.push(`diet ${p.diet}: ${d.name}`);
  if (!r.is_open) out.push(`closed: ${r.name}`);
  if (r.city !== p.city) out.push(`wrong city: ${r.name}`);
  return out;
}

/** Can the literal request be met at all in this city, for this person? */
export function feasible(p: EvalProfile, text: string, maxTotal?: number): boolean {
  const wants: [RegExp, (d: RawDish, r: RawRestaurant) => boolean][] = [
    [/paneer biryani/, (d) => /paneer biryani/i.test(d.name)], [/chicken biryani/, (d) => /chicken biryani/i.test(d.name)], [/prawn curry/, (d) => /prawn curry/i.test(d.name)],
    [/egg fried rice/, (d) => /egg fried rice/i.test(d.name)], [/chinese/, (_d, r) => r.cuisine === 'Chinese'], [/dessert/, (_d, r) => r.cuisine === 'Desserts'], [/spicy/, (d) => d.spice_level >= 3],
  ];
  const checks = wants.filter(([re]) => re.test(text)).map(([, f]) => f);
  return dishes.some((d) => dishViolations(p, d.id).length === 0 && (maxTotal == null || d.price <= maxTotal) && checks.every((f) => f(d, restaurantById.get(d.restaurant_id)!)));
}
