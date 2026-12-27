import { allergenHits, normalizeAllergens } from '../domain/allergens.ts';
import { dietAllows } from '../domain/diet.ts';
import { distanceKm, travelMinutes, type Point } from '../domain/geo.ts';
import { buildPolicy, type Dish, type Policy, type Restaurant } from '../domain/guard.ts';
import { rupees } from '../domain/money.ts';
import { cuisineTokens, interpretQuery } from '../domain/query.ts';
import { sanitizeUntrusted } from '../domain/sanitize.ts';
import { matchesAll, overlap, tokens } from '../domain/text.ts';
import type { Profile } from './auth.ts';

export const SORT_BY = ['relevance', 'rating', 'restaurant_rating', 'eta', 'price', 'price_desc', 'spice'] as const;
export type SortBy = (typeof SORT_BY)[number];
export interface SearchInput {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  /** Most the user will pay for one dish. */
  max_price?: number;
  /** Most the user will pay for the whole order. Divided by portions. */
  max_total?: number;
  portions?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
  include_closed?: boolean;
  sort_by?: SortBy;
  limit?: number;
  dishes_per_restaurant?: number;
}
export interface SearchOptions {
  /** Leave out dishes above the saved budget when the user named no limit. Assistants want this, the Browse page does not. */
  useSavedBudget?: boolean;
  taste?: Taste | null;
}
/** What past orders say about someone. Only nudges the ranking: it never adds a dish the rules would refuse. */
export interface Taste {
  dishes: Map<string, number>;
  restaurants: Map<string, number>;
  cuisines: Map<string, number>;
  orders: number;
}

/** A dish on offer in the user's city, with the way to their door worked out. */
export interface Entry {
  dish: Dish;
  restaurant: Restaurant;
  travel: number;
  eta: number;
}

/** "Paneer Biryani (Large)" and "Paneer Biryani (Combo)" are the same dish to someone choosing dinner. */
export const baseName = (name: string) => name.replace(/ \((Regular|Large|Special|Combo)\)$/, '');

export function dishView({ dish, eta }: Pick<Entry, 'dish' | 'eta'>, taste?: Taste | null) {
  const ordered = taste?.dishes.get(baseName(dish.name));
  return {
    dish_id: dish.id,
    name: dish.name,
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level,
    allergens: dish.allergens,
    price: dish.price,
    prep_minutes: dish.prep_minutes,
    eta_minutes: eta,
    rating: dish.rating,
    ...(ordered ? { times_ordered: ordered } : {}),
  };
}
const located = (entry: Entry, taste?: Taste | null) => ({
  ...dishView(entry, taste),
  restaurant_id: entry.restaurant.id,
  restaurant_name: entry.restaurant.name,
  cuisine: entry.restaurant.cuisine,
});
export type DishView = ReturnType<typeof located>;

/** A restaurant as shown to people and models: its own text cleaned, distance and travel time added. */
export function publicRestaurant(r: Restaurant, from: Point) {
  const km = distanceKm(r, from);
  return {
    restaurant_id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    price_band: r.price_band,
    is_open: r.is_open,
    open_hours: r.open_hours,
    distance_km: Math.round(km * 10) / 10,
    travel_minutes: travelMinutes(km),
    description: sanitizeUntrusted(r.description).text,
  };
}

const quality = (e: Entry) => e.dish.rating + e.restaurant.rating * 0.5 - e.eta / 40 - e.dish.price / 600;
/** At most half a star, so habit breaks ties but never hides something clearly better. */
function familiarity(e: Entry, taste?: Taste | null) {
  if (!taste?.orders) return 0;
  const share = (count = 0) => Math.min(1, count / taste.orders);
  const { dishes, restaurants, cuisines } = taste;
  return (
    0.2 * share(dishes.get(baseName(e.dish.name))) +
    0.2 * share(restaurants.get(e.restaurant.id)) +
    0.1 * share(cuisines.get(e.restaurant.cuisine))
  );
}

type Order = (a: Entry, b: Entry) => number;
function orderings(taste?: Taste | null): Record<SortBy, Order> {
  const score = (e: Entry) => quality(e) + familiarity(e, taste);
  const relevance: Order = (a, b) => score(b) - score(a);
  return {
    relevance,
    rating: (a, b) => b.dish.rating - a.dish.rating || relevance(a, b),
    restaurant_rating: (a, b) => b.restaurant.rating - a.restaurant.rating || relevance(a, b),
    eta: (a, b) => a.eta - b.eta || relevance(a, b),
    price: (a, b) => a.dish.price - b.dish.price || relevance(a, b),
    price_desc: (a, b) => b.dish.price - a.dish.price || relevance(a, b),
    spice: (a, b) => b.dish.spice_level - a.dish.spice_level || relevance(a, b),
  };
}

type HardReason = 'allergen' | 'diet' | 'closed';
type SoftReason = 'price' | 'eta' | 'spice' | 'rating';
type MatchedBy = 'all' | 'dish_or_cuisine' | 'restaurant_name' | 'none';

export function searchDishes(all: Entry[], profile: Profile, input: SearchInput, options: SearchOptions = {}) {
  const meaning = interpretQuery(input.query ?? '');
  const policy = buildPolicy(profile, {
    allergens: normalizeAllergens([...(input.exclude_allergens ?? []), ...meaning.allergens]),
    vegOnly: input.veg_only || meaning.vegOnly,
    jainOnly: meaning.jainOnly,
  });
  const min_spice = input.min_spice ?? meaning.min_spice;
  const max_spice = input.max_spice ?? meaning.max_spice;
  const portions = Math.max(1, Math.floor(input.portions ?? 1));
  const limits = [input.max_price, input.max_total == null ? undefined : Math.floor(input.max_total / portions)];
  const statedLimits = limits.filter((n) => n != null);
  const max_price = statedLimits.length ? Math.min(...statedLimits) : null;

  const cuisine = input.cuisine ? cuisineTokens(input.cuisine) : [];
  const { matched, matchedBy } = match(all, cuisine, meaning.words, tokens(input.query ?? ''));

  // Apply every rule and count why things drop out, so that the answer can be explained.
  const excluded = { allergen: 0, diet: 0, closed: 0, price: 0, eta: 0, spice: 0, rating: 0 };
  const hard = (e: Entry): HardReason | null => {
    if (allergenHits(policy.allergens, e.dish).length) return 'allergen';
    if (!dietAllows(policy.diet, e.dish)) return 'diet';
    return e.restaurant.is_open || input.include_closed ? null : 'closed';
  };
  const soft = (e: Entry): SoftReason | null => {
    if (max_price != null && e.dish.price > max_price) return 'price';
    if (input.max_eta_minutes != null && e.eta > input.max_eta_minutes) return 'eta';
    if (min_spice != null && e.dish.spice_level < min_spice) return 'spice';
    if (max_spice != null && e.dish.spice_level > max_spice) return 'spice';
    return input.min_rating != null && e.restaurant.rating < input.min_rating ? 'rating' : null;
  };
  const fitting = matched.filter((e) => {
    const reason = hard(e) ?? soft(e);
    if (reason) excluded[reason]++;
    return !reason;
  });

  // Whoever asks for the most expensive dish has left the usual budget behind.
  const savedBudget =
    options.useSavedBudget && max_price == null && input.sort_by !== 'price_desc' ? profile.budget : null;
  const { hits, note } = preferSavedBudget(fitting, savedBudget, portions);
  const order = orderings(options.taste);
  hits.sort(order[input.sort_by ?? 'relevance']);
  if (meaning.words.length > 2) oneOfEachFirst(hits);

  const asked = meaning.words.length ? meaning.words : cuisine;
  const instead = hits.length ? null : alternatives(all, matched, asked, hard, soft, order);
  return {
    restaurants: grouped(hits)
      .slice(0, input.limit ?? 8)
      .map((entries) => ({
        ...publicRestaurant(entries[0]!.restaurant, profile),
        eta_minutes: Math.min(...entries.map((e) => e.eta)),
        matching_dish_count: entries.length,
        matching_dishes: entries.slice(0, input.dishes_per_restaurant ?? 4).map((e) => dishView(e, options.taste)),
      })),
    total_matching_dishes: hits.length,
    matched_by: matchedBy,
    applied: {
      city: policy.city,
      diet: policy.diet,
      allergens_excluded: policy.allergens,
      max_price,
      max_eta_minutes: input.max_eta_minutes ?? null,
      min_spice: min_spice ?? null,
      max_spice: max_spice ?? null,
      min_rating: input.min_rating ?? null,
    },
    excluded,
    did_you_mean:
      matchedBy === 'none' && !namesFoodOnly(meaning.words) ? closestNames(all, tokens(input.query ?? '')) : [],
    alternatives: instead?.entries.map((e) => located(e, options.taste)) ?? [],
    alternatives_ignore: instead?.ignored ?? [],
    message: hits.length
      ? `${hits.length} dishes fit. All are open now and safe for this user's diet and allergies.${note}`
      : explainNothing(matched.length, excluded, input, policy, instead!.ignored),
  };
}

/** What did they ask for? An exact restaurant name, then a dish or cuisine, then part of a restaurant name. */
function match(all: Entry[], cuisine: string[], words: string[], name: string[]) {
  const pool = cuisine.length ? all.filter((e) => matchesAll(cuisine, tokens(e.restaurant.cuisine))) : all;
  const found = (matched: Entry[], matchedBy: MatchedBy) => ({ matched, matchedBy });
  const exact = pool.filter((e) => name.length > 1 && name.join(' ') === tokens(e.restaurant.name).join(' '));
  if (exact.length) return found(exact, 'restaurant_name');
  if (!words.length) return pool.length ? found(pool, cuisine.length ? 'dish_or_cuisine' : 'all') : found([], 'none');

  const dishes = pool.filter((e) => matchesAll(words, [...tokens(e.dish.name), ...tokens(e.restaurant.cuisine)]));
  if (dishes.length) return found(dishes, 'dish_or_cuisine');
  const several = words.length > 2 ? severalDishes(pool, words) : [];
  if (several.length) return found(several, 'dish_or_cuisine');
  if (namesFoodOnly(name)) return found([], 'none');
  const restaurants = pool.filter((e) => matchesAll(name, tokens(e.restaurant.name)));
  return restaurants.length ? found(restaurants, 'restaurant_name') : found([], 'none');
}
/** Kitchens are called Biryani Express or Dosa Point whatever they cook. Asking for biryani is not asking for them. */
const namesFoodOnly = (name: string[]) => name.every((w) => ['biryani', 'dosa', 'chaat', 'masala'].includes(w));

/** "masala dosa medu vada": restaurants that have every dish named, and only those dishes. */
function severalDishes(entries: Entry[], words: string[]): Entry[] {
  const parts = entries.filter((e) => matchesAll(tokens(baseName(e.dish.name)), words));
  const covered = new Map<string, Set<string>>();
  for (const e of parts) {
    const set = covered.get(e.restaurant.id) ?? new Set<string>();
    for (const w of words) if (matchesAll([w], tokens(e.dish.name))) set.add(w);
    covered.set(e.restaurant.id, set);
  }
  return parts.filter((e) => covered.get(e.restaurant.id)!.size === new Set(words).size);
}

/**
 * The saved budget is a default, not a wall. Prefer what fits it; if nothing does, show everything and say so,
 * because ten portions for the office will never fit a dinner-for-one budget.
 */
function preferSavedBudget(entries: Entry[], budget: number | null, portions: number) {
  if (budget == null || !entries.length) return { hits: entries, note: '' };
  const each = budget / portions;
  const within = entries.filter((e) => e.dish.price <= each);
  if (!within.length) {
    const cheapest = Math.min(...entries.map((e) => e.dish.price));
    const total = portions > 1 ? `, ${rupees(cheapest * portions)} for ${portions}` : '';
    return {
      hits: entries,
      note: ` None stays within the user's usual budget of ${rupees(budget)}: the cheapest is ${rupees(cheapest)} each${total}. That is allowed. Tell them the total and let them decide.`,
    };
  }
  const left = entries.length - within.length;
  const note = left
    ? ` ${left} more go over the user's usual budget of ${rupees(budget)} and are left out. Set max_price to see them.`
    : '';
  return { hits: within, note };
}

/** With several dishes in one query, show one of each before the variants. */
function oneOfEachFirst(entries: Entry[]) {
  const seen = new Set<string>();
  const rank = new Map(
    entries.map((e) => {
      const key = e.restaurant.id + baseName(e.dish.name);
      const repeat = seen.has(key);
      seen.add(key);
      return [e, repeat ? 1 : 0];
    }),
  );
  entries.sort((a, b) => rank.get(a)! - rank.get(b)!);
}

function grouped(entries: Entry[]): Entry[][] {
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const group = groups.get(e.restaurant.id);
    if (group) group.push(e);
    else groups.set(e.restaurant.id, [e]);
  }
  return [...groups.values()];
}

/** Nothing fits: offer the nearest thing that is still safe. Allergen, diet and closed rules are never relaxed. */
function alternatives(
  all: Entry[],
  matched: Entry[],
  words: string[],
  hard: (e: Entry) => HardReason | null,
  soft: (e: Entry) => SoftReason | null,
  order: ReturnType<typeof orderings>,
): { ignored: string[]; entries: Entry[] } {
  const pick = (entries: Entry[], sort: Order) => {
    const seen = new Set<string>();
    const fresh = entries.toSorted(sort).filter((e) => {
      const name = baseName(e.dish.name);
      return !seen.has(name) && seen.add(name);
    });
    return fresh.slice(0, 5);
  };
  const sameThing = matched.filter((e) => !hard(e));
  if (sameThing.length) {
    const ignored = [...new Set(sameThing.map((e) => soft(e)!))];
    const by = ignored.includes('price') ? order.price : ignored.includes('eta') ? order.eta : order.relevance;
    return { ignored, entries: pick(sameThing, by) };
  }
  // Closest first: shares a word with the request, then comes from the same kind of kitchen.
  const kitchens = new Set(matched.map((e) => e.restaurant.cuisine));
  const close = (e: Entry) => overlap(words, tokens(e.dish.name)) + (kitchens.has(e.restaurant.cuisine) ? 0.5 : 0);
  const byCloseness: Order = (a, b) => close(b) - close(a) || order.relevance(a, b);
  const safe = all.filter((e) => !hard(e));
  const within = safe.filter((e) => !soft(e));
  return within.length
    ? { ignored: ['query'], entries: pick(within, byCloseness) }
    : { ignored: ['query', 'filters'], entries: pick(safe, byCloseness) };
}

function closestNames(all: Entry[], words: string[]) {
  const open = new Map(all.filter((e) => e.restaurant.is_open).map((e) => [e.restaurant.id, e.restaurant]));
  return [...open.values()]
    .map((r) => {
      const name = tokens(r.name);
      const sameNumber = words.some((w) => /^\d+$/.test(w) && name.includes(w));
      return { r, hit: overlap(words, name) + (sameNumber ? 1 : 0) };
    })
    .filter((x) => x.hit > 0)
    .sort((a, b) => b.hit - a.hit || b.r.rating - a.r.rating)
    .slice(0, 3)
    .map(({ r }) => ({ restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating }));
}

const reasons: Record<HardReason | SoftReason, string> = {
  allergen: 'contain an allergen this user must avoid',
  diet: "break the user's diet",
  closed: 'are from closed restaurants',
  price: 'are over the price limit',
  eta: 'would arrive too late',
  spice: 'are the wrong spice level',
  rating: 'are rated too low',
};
function explainNothing(
  matched: number,
  excluded: Record<HardReason | SoftReason, number>,
  input: SearchInput,
  policy: Policy,
  ignored: string[],
) {
  if (!matched && input.cuisine && !input.query) {
    return `No ${input.cuisine} kitchen in ${policy.city}. If the user did not ask for that cuisine, search again without it. If they did, tell them and offer the alternatives.`;
  }
  if (!matched) {
    const asked = [input.query, input.cuisine].filter(Boolean).join(' ');
    return `Nothing in ${policy.city} matches "${asked}". If that was a mood or a meal and not a dish the user named, search again without query. Otherwise tell the user, then offer the alternatives or did_you_mean. Do not add one without asking.`;
  }
  const why = (Object.keys(reasons) as (keyof typeof reasons)[])
    .filter((key) => excluded[key] > 0)
    .map((key) => `${excluded[key]} ${reasons[key]}`);
  const unmet = ignored.length ? ` (they ignore: ${ignored.join(', ')})` : '';
  return `No dish fits: ${why.join(', ')}. Tell the user why and offer the alternatives${unmet}. Do not add one without asking.`;
}
