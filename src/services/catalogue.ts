import type { Db, Queryable } from '../db/index.ts';
import { AppError } from '../domain/errors.ts';
import { distanceKm, travelMinutes, type Point } from '../domain/geo.ts';
import { blockers, buildPolicy, type Dish, type Policy, type Restaurant } from '../domain/guard.ts';
import { allergenHits, normalizeAllergens } from '../domain/allergens.ts';
import { dietAllows } from '../domain/diet.ts';
import { sanitizeUntrusted } from '../domain/sanitize.ts';
import { matchesAll, overlap, tokens } from '../domain/text.ts';
import type { Profile } from './auth.ts';

export interface SearchInput {
  query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_rating?: number; max_eta_minutes?: number;
  min_spice?: number; max_spice?: number; exclude_allergens?: string[]; include_closed?: boolean;
  sort_by?: 'relevance' | 'rating' | 'eta' | 'price' | 'spice'; limit?: number; dishes_per_restaurant?: number;
}

export interface DishView {
  dish_id: string; name: string; restaurant_id: string; restaurant_name: string; cuisine: string; veg_type: Dish['veg_type']; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; eta_minutes: number; rating: number;
}
interface Entry { dish: Dish; restaurant: Restaurant; km: number; travel: number; eta: number }

export const baseName = (name: string) => name.replace(/ \((Regular|Large|Special|Combo)\)$/, '');

const dishView = ({ dish, restaurant, eta }: Entry): DishView => ({
  dish_id: dish.id, name: dish.name, restaurant_id: restaurant.id, restaurant_name: restaurant.name, cuisine: restaurant.cuisine,
  veg_type: dish.veg_type, jain_friendly: dish.jain_friendly, spice_level: dish.spice_level, allergens: dish.allergens,
  price: dish.price, prep_minutes: dish.prep_minutes, eta_minutes: eta, rating: dish.rating,
});

const cuisineWords: Record<string, string> = {
  sweet: 'dessert', sweets: 'dessert', mithai: 'dessert', meetha: 'dessert', icecream: 'dessert', chaat: 'street', snack: 'street', snacks: 'street',
  salad: 'healthy', diet: 'healthy', tiffin: 'south', punjabi: 'north', indochinese: 'chinese',
};

/** People (and models) put adjectives in the query box. Turn those into filters instead of failing to match them. */
function interpretQuery(input: SearchInput) {
  const words: string[] = [];
  const filters = { min_spice: input.min_spice, max_spice: input.max_spice, vegOnly: input.veg_only ?? false, jainOnly: false, extra: [] as string[] };
  const query = (input.query ?? '').replace(/\b([a-z]+(?: nut)?)[- ]free\b/gi, (_all, allergen: string) => { filters.extra.push(allergen); return ' '; });
  for (const word of tokens(query)) {
    if (word === 'spicy' || word === 'hot') filters.min_spice ??= 3;
    else if (word === 'mild') filters.max_spice ??= 1;
    else if (word === 'veg') filters.vegOnly = true;
    else if (word === 'vegan') { filters.vegOnly = true; filters.extra.push('dairy', 'egg'); }
    else if (word === 'jain') filters.jainOnly = true;
    else if (/^(\d+|one|two|three|four|five|six|ten|under|max|option|options|good|best|nice|tasty|cheap|fast|quick|top|rated|popular|lunch|dinner|breakfast|meal|light|restaurant|near|nearby|open|non|nonveg)$/.test(word)) continue;
    else words.push(cuisineWords[word] ?? word);
  }
  return { words, ...filters };
}

const score = (e: Entry) => e.dish.rating + e.restaurant.rating * 0.5 - e.eta / 40 - e.dish.price / 600;
const sorters: Record<NonNullable<SearchInput['sort_by']>, (a: Entry, b: Entry) => number> = {
  relevance: (a, b) => score(b) - score(a),
  rating: (a, b) => b.dish.rating - a.dish.rating || score(b) - score(a),
  eta: (a, b) => a.eta - b.eta || score(b) - score(a),
  price: (a, b) => a.dish.price - b.dish.price || score(b) - score(a),
  spice: (a, b) => b.dish.spice_level - a.dish.spice_level || score(b) - score(a),
};

export class CatalogueService {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  /** Restaurant as shown to people and models: description cleaned, distance and travel time added. */
  publicRestaurant(r: Restaurant, from: Point) {
    const km = distanceKm(r, from);
    return {
      restaurant_id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: r.rating, price_band: r.price_band,
      is_open: r.is_open, open_hours: r.open_hours, distance_km: Math.round(km * 10) / 10, travel_minutes: travelMinutes(km),
      description: sanitizeUntrusted(r.description).text,
    };
  }

  async restaurant(id: string, q: Queryable = this.db): Promise<Restaurant> {
    const [row] = await q.query<Restaurant>('select * from restaurants where id = $1', [id.trim().toUpperCase()]);
    if (!row) throw new AppError('NOT_FOUND', `No restaurant with id ${id}. Ids look like R001; use search_restaurants to find one.`);
    return row;
  }

  async dish(id: string, q: Queryable = this.db): Promise<Dish> {
    const [row] = await q.query<Dish>('select * from dishes where id = $1', [id.trim().toUpperCase()]);
    if (!row) throw new AppError('NOT_FOUND', `No dish with id ${id}. Ids look like D0001; use get_menu or search_restaurants to find one.`);
    return row;
  }

  private async cityEntries(profile: Profile): Promise<Entry[]> {
    const [restaurants, dishes] = await Promise.all([
      this.db.query<Restaurant>('select * from restaurants where city = $1', [profile.city]),
      this.db.query<Dish>('select d.* from dishes d join restaurants r on r.id = d.restaurant_id where r.city = $1', [profile.city]),
    ]);
    const byId = new Map(restaurants.map((r) => {
      const km = distanceKm(r, profile);
      return [r.id, { restaurant: r, km, travel: travelMinutes(km) }];
    }));
    return dishes.map((dish) => { const r = byId.get(dish.restaurant_id)!; return { dish, ...r, eta: dish.prep_minutes + r.travel }; });
  }

  async menu(profile: Profile, restaurantId: string, extra: { exclude_allergens?: string[]; veg_only?: boolean } = {}) {
    const restaurant = await this.restaurant(restaurantId);
    const policy = buildPolicy(profile, { allergens: normalizeAllergens(extra.exclude_allergens ?? []), vegOnly: extra.veg_only });
    const dishes = await this.db.query<Dish>('select * from dishes where restaurant_id = $1 order by id', [restaurant.id]);
    const view = this.publicRestaurant(restaurant, profile);
    return {
      restaurant: view,
      dishes: dishes.map((dish) => {
        const reasons = blockers(policy, restaurant, dish);
        const { restaurant_id: _r, restaurant_name: _n, cuisine: _c, ...rest } = dishView({ dish, restaurant, km: 0, travel: view.travel_minutes, eta: dish.prep_minutes + view.travel_minutes });
        return { ...rest, can_order: reasons.length === 0, blocked_reasons: reasons.map((r) => r.message) };
      }),
    };
  }

  async search(profile: Profile, input: SearchInput) {
    const { words, extra, vegOnly, jainOnly, min_spice, max_spice } = interpretQuery(input);
    const policy = buildPolicy(profile, { allergens: normalizeAllergens([...(input.exclude_allergens ?? []), ...extra]), vegOnly, jainOnly });
    const all = await this.cityEntries(profile);
    const cuisineQuery = input.cuisine ? tokens(input.cuisine).map((w) => cuisineWords[w] ?? w) : [];
    const inCuisine = (e: Entry) => !cuisineQuery.length || matchesAll(cuisineQuery, tokens(e.restaurant.cuisine));

    // 1. What did they ask for? A dish or cuisine first, a restaurant name only if that finds nothing.
    let matchedBy: 'all' | 'dish_or_cuisine' | 'restaurant_name' | 'none' = words.length || cuisineQuery.length ? 'dish_or_cuisine' : 'all';
    const fullName = tokens(input.query ?? '');
    let matched = all.filter((e) => inCuisine(e) && fullName.length > 1 && fullName.join(' ') === tokens(e.restaurant.name).join(' '));
    if (matched.length) matchedBy = 'restaurant_name';
    else matched = all.filter((e) => inCuisine(e) && (!words.length || matchesAll(words, [...tokens(e.dish.name), ...tokens(e.restaurant.cuisine)])));
    if (!matched.length && words.length > 2) matched = this.severalDishes(all.filter(inCuisine), words);
    if (!matched.length) {
      matched = words.length ? all.filter((e) => inCuisine(e) && matchesAll(fullName, tokens(e.restaurant.name))) : [];
      matchedBy = matched.length ? 'restaurant_name' : 'none';
    }

    // 2. Apply every rule, counting why things drop out so the answer can be explained.
    const excluded = { allergen: 0, diet: 0, closed: 0, price: 0, eta: 0, spice: 0, rating: 0 };
    const hardBlock = (e: Entry): 'allergen' | 'diet' | 'closed' | null =>
      allergenHits(policy.allergens, e.dish).length ? 'allergen' : !dietAllows(policy.diet, e.dish) ? 'diet' : !e.restaurant.is_open && !input.include_closed ? 'closed' : null;
    const softBlock = (e: Entry): 'price' | 'eta' | 'spice' | 'rating' | null =>
      input.max_price != null && e.dish.price > input.max_price ? 'price'
        : input.max_eta_minutes != null && e.eta > input.max_eta_minutes ? 'eta'
          : (min_spice != null && e.dish.spice_level < min_spice) || (max_spice != null && e.dish.spice_level > max_spice) ? 'spice'
            : input.min_rating != null && e.restaurant.rating < input.min_rating ? 'rating' : null;
    const hits = matched.filter((e) => {
      const reason = hardBlock(e) ?? softBlock(e);
      if (reason) excluded[reason]++;
      return !reason;
    });

    // 3. Group by restaurant, best dish first.
    const sort = sorters[input.sort_by ?? 'relevance'];
    hits.sort(sort);
    // With several dishes in one query, show one of each before the variants.
    if (words.length > 2) { const seen = new Set<string>(); const first = (e: Entry) => { const k = e.restaurant.id + baseName(e.dish.name); return seen.has(k) ? 1 : (seen.add(k), 0); }; const rank = new Map(hits.map((e) => [e, first(e)])); hits.sort((a, b) => rank.get(a)! - rank.get(b)!); }
    const groups = new Map<string, Entry[]>();
    for (const e of hits) groups.set(e.restaurant.id, [...(groups.get(e.restaurant.id) ?? []), e]);
    const restaurants = [...groups.values()].slice(0, input.limit ?? 8).map((entries) => ({
      ...this.publicRestaurant(entries[0]!.restaurant, profile),
      eta_minutes: Math.min(...entries.map((e) => e.eta)),
      matching_dish_count: entries.length,
      matching_dishes: entries.slice(0, input.dishes_per_restaurant ?? 4).map((e) => {
        const { restaurant_id: _r, restaurant_name: _n, cuisine: _c, ...dish } = dishView(e);
        return dish;
      }),
    }));

    const nothing = hits.length === 0;
    const alternatives = nothing ? this.alternatives(all, matched, words.length ? words : cuisineQuery, hardBlock, softBlock) : null;
    return {
      restaurants,
      total_matching_dishes: hits.length,
      matched_by: matchedBy,
      applied: {
        city: policy.city, diet: policy.diet, allergens_excluded: policy.allergens,
        max_price: input.max_price ?? null, max_eta_minutes: input.max_eta_minutes ?? null, min_spice: min_spice ?? null, max_spice: max_spice ?? null, min_rating: input.min_rating ?? null,
      },
      excluded,
      did_you_mean: matchedBy === 'none' ? this.closestNames(all, fullName) : [],
      alternatives: alternatives?.dishes ?? [],
      alternatives_ignore: alternatives?.ignored ?? [],
      message: this.explain(hits.length, matched.length, excluded, input, policy, alternatives?.ignored ?? []),
    };
  }

  /** "masala dosa medu vada": restaurants that have every dish named, and only those dishes. */
  private severalDishes(entries: Entry[], words: string[]): Entry[] {
    const parts = entries.filter((e) => matchesAll(tokens(baseName(e.dish.name)), words));
    const covered = new Map<string, Set<string>>();
    for (const e of parts) {
      const set = covered.get(e.restaurant.id) ?? new Set<string>();
      for (const w of words) if (matchesAll([w], tokens(e.dish.name))) set.add(w);
      covered.set(e.restaurant.id, set);
    }
    return parts.filter((e) => covered.get(e.restaurant.id)!.size === new Set(words).size);
  }

  /** Nothing fits: offer the nearest thing that is still safe. Allergen, diet and closed rules are never relaxed. */
  private alternatives(all: Entry[], matched: Entry[], words: string[], hard: (e: Entry) => string | null, soft: (e: Entry) => string | null) {
    const pick = (entries: Entry[], sort: (a: Entry, b: Entry) => number) => {
      const seen = new Set<string>();
      return entries.sort(sort).filter((e) => { const k = baseName(e.dish.name); return !seen.has(k) && seen.add(k); }).slice(0, 5).map(dishView);
    };
    const sameThing = matched.filter((e) => !hard(e));
    if (sameThing.length) {
      const ignored = [...new Set(sameThing.map((e) => soft(e)!))];
      return { ignored, dishes: pick(sameThing, ignored.includes('price') ? sorters.price : ignored.includes('eta') ? sorters.eta : sorters.relevance) };
    }
    const safe = all.filter((e) => !hard(e));
    // Closest first: shares a word with the request, then comes from the same kind of kitchen.
    const kitchens = new Set(matched.map((e) => e.restaurant.cuisine));
    const close = (e: Entry) => overlap(words, tokens(e.dish.name)) + (kitchens.has(e.restaurant.cuisine) ? 0.5 : 0);
    const byCloseness = (a: Entry, b: Entry) => close(b) - close(a) || score(b) - score(a);
    const within = safe.filter((e) => !soft(e));
    return within.length ? { ignored: ['query'], dishes: pick(within, byCloseness) } : { ignored: ['query', 'filters'], dishes: pick(safe, byCloseness) };
  }

  private closestNames(all: Entry[], words: string[]) {
    const names = new Map(all.map((e) => [e.restaurant.id, e.restaurant]));
    return [...names.values()].filter((r) => r.is_open)
      .map((r) => ({ r, hit: overlap(words, tokens(r.name)) + (words.some((w) => /^\d+$/.test(w) && tokens(r.name).includes(w)) ? 1 : 0) }))
      .filter((x) => x.hit > 0).sort((a, b) => b.hit - a.hit || b.r.rating - a.r.rating).slice(0, 3)
      .map(({ r }) => ({ restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating }));
  }

  private explain(hits: number, matched: number, excluded: Record<string, number>, input: SearchInput, policy: Policy, ignored: string[]) {
    if (hits) return `${hits} dishes fit. Everything listed is safe for this user's diet and allergies and is open now.`;
    if (!matched && input.cuisine && !input.query) return `No ${input.cuisine} kitchen in ${policy.city}. If the user did not ask for that cuisine, search again without it. If they did, tell them and offer the alternatives.`;
    if (!matched) return `Nothing in ${policy.city} matches "${[input.query, input.cuisine].filter(Boolean).join(' ')}". If that was a mood or a meal and not a dish the user named, search again without query. Otherwise tell the user, then offer the alternatives or did_you_mean. Do not add one without asking.`;
    const why = Object.entries(excluded).filter(([, n]) => n > 0).map(([reason, n]) => ({
      allergen: `${n} contain an allergen this user must avoid`, diet: `${n} break the user's diet`, closed: `${n} are from closed restaurants`,
      price: `${n} are over the price limit`, eta: `${n} would arrive too late`, spice: `${n} are the wrong spice level`, rating: `${n} are rated too low`,
    })[reason]);
    return `No dish fits: ${why.join(', ')}. Tell the user why and offer the alternatives${ignored.length ? ` (they ignore: ${ignored.join(', ')})` : ''}. Do not add one without asking.`;
  }
}
