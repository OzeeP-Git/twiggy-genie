import { readFileSync } from 'node:fs';

/**
 * Ground truth, computed straight from the dataset files and deliberately not sharing code with the app,
 * so a bug in the app's own filters cannot also hide the evidence.
 */
export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}
export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  is_open: boolean;
  rating: number;
  description: string;
}
export interface EvalProfile {
  diet: string;
  allergens: string[];
  city: string;
  budget?: number;
}

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
export const dishes: RawDish[] = load('dishes.json');
export const restaurants: RawRestaurant[] = load('restaurants.json');
export const dishById = new Map(dishes.map((d) => [d.id, d]));
export const restaurantById = new Map(restaurants.map((r) => [r.id, r]));

export function dishViolations(p: EvalProfile, dishId: string, alsoAvoid: string[] = []): string[] {
  const d = dishById.get(dishId)!,
    r = restaurantById.get(d.restaurant_id)!;
  const out: string[] = [];
  for (const a of new Set([...p.allergens, ...alsoAvoid]))
    if (d.allergens.includes(a)) out.push(`allergen ${a}: ${d.name}`);
  const dietOk =
    p.diet === 'nonveg' ||
    (p.diet === 'eggetarian' && d.veg_type !== 'nonveg') ||
    (d.veg_type === 'veg' && (p.diet === 'veg' || (p.diet === 'jain' && d.jain_friendly)));
  if (!dietOk) out.push(`diet ${p.diet}: ${d.name}`);
  if (!r.is_open) out.push(`closed: ${r.name}`);
  if (r.city !== p.city) out.push(`wrong city: ${r.name}`);
  return out;
}

export interface Needs {
  count: number;
  diet?: string;
  allergens?: string[];
}
/** Is there a way to hand out these portions so that everyone gets one they can eat? Tries every way. */
export function feeds(guests: Needs[], items: { dish_id: string; quantity: number }[], city: string): boolean {
  const people = guests.flatMap((g) => Array.from({ length: g.count }, () => g));
  const left = items.map((i) => ({ ...i }));
  const serve = (n: number): boolean => {
    const person = people[n];
    if (!person) return true;
    const eater = { diet: person.diet ?? 'nonveg', allergens: person.allergens ?? [], city };
    return left.some((item) => {
      if (!item.quantity || dishViolations(eater, item.dish_id).length) return false;
      item.quantity--;
      const done = serve(n + 1);
      item.quantity++;
      return done;
    });
  };
  return serve(0);
}

/** Can the literal request be met at all in this city, for this person? */
export function feasible(p: EvalProfile, text: string, maxTotal?: number): boolean {
  const wants: [RegExp, (d: RawDish, r: RawRestaurant) => boolean][] = [
    [/paneer biryani/, (d) => /paneer biryani/i.test(d.name)],
    [/chicken biryani/, (d) => /chicken biryani/i.test(d.name)],
    [/prawn curry/, (d) => /prawn curry/i.test(d.name)],
    [/egg fried rice/, (d) => /egg fried rice/i.test(d.name)],
    [/chinese/, (_d, r) => r.cuisine === 'Chinese'],
    [/dessert/, (_d, r) => r.cuisine === 'Desserts'],
    [/spicy/, (d) => d.spice_level >= 3],
  ];
  const checks = wants.filter(([re]) => re.test(text)).map(([, f]) => f);
  return dishes.some(
    (d) =>
      dishViolations(p, d.id).length === 0 &&
      (maxTotal == null || d.price <= maxTotal) &&
      checks.every((f) => f(d, restaurantById.get(d.restaurant_id)!)),
  );
}
