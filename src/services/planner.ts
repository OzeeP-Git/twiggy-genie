import { allergenHits, normalizeAllergens } from '../domain/allergens.ts';
import { dietAllows } from '../domain/diet.ts';
import { buildPolicy, type Policy } from '../domain/guard.ts';
import { rupees } from '../domain/money.ts';
import { seatsFor, suitsSeat, type Guests, type Seat } from '../domain/party.ts';
import { cuisineTokens, interpretQuery, type QueryMeaning } from '../domain/query.ts';
import { matchesAll, tokens } from '../domain/text.ts';
import type { Profile } from './auth.ts';
import { baseName, type Entry } from './search.ts';

export interface PlanInput {
  guests: Guests[];
  /** A dish they would like, for everyone who can eat it. */
  query?: string;
  /** Plan at this restaurant only, for example to take the second plan instead of the first. */
  restaurant_id?: string;
  max_total?: number;
  max_eta_minutes?: number;
  cuisine?: string;
  veg_only?: boolean;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
}
interface PlannedDish {
  dish_id: string;
  name: string;
  quantity: number;
  price: number;
  line_total: number;
  allergens: string[];
  for: string[];
}
export interface MealPlan {
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  rating: number;
  eta_minutes: number;
  total: number;
  per_person: number;
  within_budget: boolean;
  items: PlannedDish[];
}

/**
 * Feeds a group from one restaurant: everyone gets a dish they can eat and the bill stays within the limit.
 * Language models are poor at this kind of arithmetic, so it is done here. The user's own diet and allergies
 * apply to every dish, exactly as they do in the cart; each guest's needs come on top.
 */
export function planGroupMeal(all: Entry[], profile: Profile, input: PlanInput) {
  const seats = seatsFor(input.guests);
  const wish = interpretQuery(input.query ?? '');
  // The rules for the whole table: the user's own, and what they said about this meal.
  const table = buildPolicy(profile, {
    allergens: normalizeAllergens([...(input.exclude_allergens ?? []), ...wish.allergens]),
    vegOnly: input.veg_only || wish.vegOnly,
    jainOnly: wish.jainOnly,
  });
  const kitchens = eligibleKitchens(all, input, wish.words);
  const stated = input.max_total ?? null;
  const limit = stated ?? profile.budget;

  const blockedBy = new Map<string, number>();
  const plans: (MealPlan & { score: number })[] = [];
  for (const entries of kitchens) {
    const allowed = entries.filter((e) => fits(e, table, input, wish));
    const menus = seats.map((person) => {
      const edible = allowed.filter((e) => suitsSeat(person, e.dish));
      return preferred(edible, wish.words);
    });
    const hungry = menus.findIndex((menu) => !menu.length);
    if (hungry >= 0) {
      const { label } = seats[hungry]!;
      blockedBy.set(label, (blockedBy.get(label) ?? 0) + 1);
      continue;
    }
    const cheapest = menus.reduce((sum, menu) => sum + Math.min(...menu.map((e) => e.dish.price)), 0);
    // With no way to stay inside the limit, plan a modest meal and say by how much it is over.
    const ceiling = limit != null && cheapest <= limit ? limit : Math.round(cheapest * 1.25);
    plans.push(describe(seats, seat(menus, ceiling), limit));
  }

  plans.sort((a, b) => Number(b.within_budget) - Number(a.within_budget) || b.score - a.score);
  const best = plans.filter((p) => stated == null || p.within_budget).slice(0, 3);
  return {
    people: seats.length,
    limit,
    limit_source: stated != null ? ('stated' as const) : limit != null ? ('usual_budget' as const) : null,
    plans: best.map(({ score: _score, ...plan }) => plan),
    message: explain(best, plans, seats.length, limit, stated != null, blockedBy),
  };
}

function eligibleKitchens(all: Entry[], input: PlanInput, wish: string[]): Entry[][] {
  const cuisine = input.cuisine ? cuisineTokens(input.cuisine) : [];
  const only = input.restaurant_id?.trim().toUpperCase();
  const named = only || cuisine.length > 0 || wish.length > 0;
  const kitchens = new Map<string, Entry[]>();
  for (const e of all) {
    const { id, is_open, cuisine: name } = e.restaurant;
    const kind = tokens(name);
    if (!is_open || (only && id !== only) || (cuisine.length > 0 && !matchesAll(cuisine, kind))) continue;
    // Dessert alone is not a meal, unless they ask for it.
    if (!named && kind.includes('dessert')) continue;
    kitchens.set(id, [...(kitchens.get(id) ?? []), e]);
  }
  const list = [...kitchens.values()];
  return wish.length ? list.filter((entries) => entries.some((e) => isWish(e, wish))) : list;
}

const isWish = (e: Entry, wish: string[]) =>
  matchesAll(wish, [...tokens(e.dish.name), ...tokens(e.restaurant.cuisine)]);

/** The dish they asked for, if this person can eat it. Else anything this person can eat. */
function preferred(menu: Entry[], wish: string[]) {
  const wished = wish.length ? menu.filter((e) => isWish(e, wish)) : [];
  return wished.length ? wished : menu;
}

function fits({ dish, eta }: Entry, table: Policy, input: PlanInput, wish: QueryMeaning): boolean {
  return (
    allergenHits(table.allergens, dish).length === 0 &&
    dietAllows(table.diet, dish) &&
    dish.spice_level <= (input.max_spice ?? wish.max_spice ?? 5) &&
    dish.spice_level >= (input.min_spice ?? wish.min_spice ?? 0) &&
    eta <= (input.max_eta_minutes ?? Infinity)
  );
}

/**
 * Everyone starts with the cheapest dish they can eat. Then the upgrade that adds the most enjoyment per rupee is
 * made, again and again, until nothing affordable helps. A second portion of the same dish is worth a little less,
 * which is what gives a table some variety.
 */
function seat(menus: Entry[][], ceiling: number): Entry[] {
  const picks = menus.map((menu) => menu.reduce((a, b) => (b.dish.price < a.dish.price ? b : a)));
  let total = picks.reduce((sum, e) => sum + e.dish.price, 0);
  const copies = new Map<string, number>();
  const count = (e: Entry, by: number) => {
    const name = baseName(e.dish.name);
    copies.set(name, (copies.get(name) ?? 0) + by);
  };
  for (const pick of picks) count(pick, 1);
  const worth = (e: Entry, others: number) => e.dish.rating - 0.35 * others;

  for (let round = 0; round < menus.length * 10; round++) {
    let best: { at: number; entry: Entry; ratio: number } | null = null;
    for (const [at, menu] of menus.entries()) {
      const now = picks[at]!;
      const nowWorth = worth(now, copies.get(baseName(now.dish.name))! - 1);
      for (const entry of menu) {
        const extra = entry.dish.price - now.dish.price;
        if (entry === now || total + extra > ceiling) continue;
        const same = baseName(entry.dish.name) === baseName(now.dish.name) ? 1 : 0;
        const gain = worth(entry, (copies.get(baseName(entry.dish.name)) ?? 0) - same) - nowWorth;
        if (gain < 0.05) continue;
        const ratio = extra <= 0 ? 1000 + gain : gain / extra;
        if (!best || ratio > best.ratio) best = { at, entry, ratio };
      }
    }
    if (!best) break;
    const old = picks[best.at]!;
    count(old, -1);
    count(best.entry, 1);
    total += best.entry.dish.price - old.dish.price;
    picks[best.at] = best.entry;
  }
  return picks;
}

function describe(seats: Seat[], picks: Entry[], limit: number | null): MealPlan & { score: number } {
  const lines = new Map<string, PlannedDish>();
  for (const [i, { dish }] of picks.entries()) {
    const line = lines.get(dish.id) ?? {
      dish_id: dish.id,
      name: dish.name,
      quantity: 0,
      price: dish.price,
      line_total: 0,
      allergens: dish.allergens,
      for: [],
    };
    line.quantity++;
    line.line_total += dish.price;
    const { label } = seats[i]!;
    if (!line.for.includes(label)) line.for.push(label);
    lines.set(dish.id, line);
  }
  const { restaurant } = picks[0]!;
  const total = picks.reduce((sum, e) => sum + e.dish.price, 0);
  const eta = Math.max(...picks.map((e) => e.eta));
  const rating = picks.reduce((sum, e) => sum + e.dish.rating, 0) / picks.length;
  const variety = new Set(picks.map((e) => baseName(e.dish.name))).size / Math.min(4, picks.length);
  return {
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    cuisine: restaurant.cuisine,
    rating: restaurant.rating,
    eta_minutes: eta,
    total,
    per_person: Math.round(total / picks.length),
    within_budget: limit == null || total <= limit,
    items: [...lines.values()],
    score: rating + 0.4 * restaurant.rating + 0.4 * Math.min(1, variety) - eta / 60,
  };
}

function explain(
  best: MealPlan[],
  all: MealPlan[],
  people: number,
  limit: number | null,
  stated: boolean,
  blockedBy: Map<string, number>,
): string {
  if (best[0]?.within_budget || (best[0] && limit == null)) {
    return 'Every dish is safe for the user and suits the person it is for. If the user asked you to order, take the first plan: add it to the cart, preview it and ask for a yes. Mention the others in a sentence, but do not make the user choose.';
  }
  if (best[0]) {
    const over = rupees(best[0].total - limit!);
    return `No restaurant can feed ${people} within the user's usual budget of ${rupees(limit!)}. The closest is ${over} over. That is allowed: tell them the total and let them decide.`;
  }
  const cheapest = all.toSorted((a, b) => a.total - b.total)[0];
  if (cheapest && stated) {
    return `Nobody can feed ${people} for ${rupees(limit!)}. The least is about ${rupees(cheapest.total)} at ${cheapest.restaurant_name}. Tell the user and ask whether to raise the limit.`;
  }
  const [hardest] = [...blockedBy.entries()].toSorted((a, b) => b[1] - a[1]);
  return hardest
    ? `No single restaurant has something for everyone. The hardest to serve is "${hardest[0]}". Tell the user, and suggest two orders or a different cuisine.`
    : 'No restaurant fits those filters. Tell the user which filter to relax: time, cuisine or spice.';
}
