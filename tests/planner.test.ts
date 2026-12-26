import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readParty } from '../src/agent/people.ts';
import { seatsFor, withoutDish } from '../src/domain/party.ts';
import type { Dish, Restaurant } from '../src/domain/guard.ts';
import type { Profile } from '../src/services/auth.ts';
import { planGroupMeal, type PlanInput } from '../src/services/planner.ts';
import type { Entry } from '../src/services/search.ts';
import { dishViolations, dishes, restaurantById } from '../evals/oracle.ts';

const profile = (extra: Partial<Profile> = {}): Profile => ({
  user_id: 'u',
  diet: 'nonveg',
  allergens: [],
  budget: null,
  address_line: '',
  area: null,
  city: 'Bengaluru',
  lat: 12.97,
  lng: 77.59,
  approval: 'chat',
  ...extra,
});
const entries = (city: string): Entry[] =>
  dishes
    .filter((d) => restaurantById.get(d.restaurant_id)!.city === city)
    .map((d) => ({
      dish: d as unknown as Dish,
      restaurant: restaurantById.get(d.restaurant_id) as unknown as Restaurant,
      travel: 10,
      eta: d.prep_minutes + 10,
    }));

test('everyone gets a dish they can eat, within the limit, in every city', () => {
  const input: PlanInput = {
    guests: [{ count: 2 }, { count: 1, diet: 'jain' }, { count: 1, allergens: ['Dairy', 'peanuts'] }],
    max_total: 1000,
  };
  for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']) {
    const { plans, people } = planGroupMeal(entries(city), profile({ city }), input);
    assert.equal(people, 4);
    assert.ok(plans.length > 0, city);
    for (const plan of plans) {
      assert.equal(
        plan.items.reduce((n, i) => n + i.quantity, 0),
        4,
      );
      assert.equal(
        plan.items.reduce((n, i) => n + i.line_total, 0),
        plan.total,
      );
      assert.ok(plan.total <= 1000);
      for (const item of plan.items) {
        assert.deepEqual(dishViolations({ diet: 'nonveg', allergens: [], city }, item.dish_id), []);
        const jain = item.for.some((label) => /Jain/.test(label));
        const allergic = item.for.some((label) => /dairy/.test(label));
        if (jain) assert.deepEqual(dishViolations({ diet: 'jain', allergens: [], city }, item.dish_id), []);
        if (allergic)
          assert.deepEqual(dishViolations({ diet: 'nonveg', allergens: ['dairy', 'peanut'], city }, item.dish_id), []);
      }
    }
  }
});

test("the user's own allergy applies to every plate, not only to theirs", () => {
  const { plans } = planGroupMeal(entries('Delhi'), profile({ city: 'Delhi', allergens: ['dairy'], diet: 'veg' }), {
    guests: [{ count: 3 }],
  });
  for (const item of plans.flatMap((p) => p.items))
    assert.deepEqual(dishViolations({ diet: 'veg', allergens: ['dairy'], city: 'Delhi' }, item.dish_id), []);
});

/** The best total rating that any choice within the limit can reach, found by trying all of them. */
function bestRating(menu: { price: number; rating: number; name: string }[], people: number, limit: number) {
  let best = -Infinity;
  const base = (name: string) => name.replace(/ \(.*\)$/, '');
  const walk = (from: number, left: number, spent: number, rating: number, names: string[]) => {
    if (spent > limit) return;
    if (!left) {
      best = Math.max(best, rating);
      return;
    }
    for (let i = from; i < menu.length; i++) {
      const copies = names.filter((n) => n === base(menu[i]!.name)).length;
      const worth = menu[i]!.rating - 0.35 * copies;
      walk(i, left - 1, spent + menu[i]!.price, rating + worth, [...names, base(menu[i]!.name)]);
    }
  };
  walk(0, people, 0, 0, []);
  return best;
}

test('the quick plan is close to the best one that trying every combination finds', () => {
  const all = entries('Bengaluru');
  let compared = 0;
  let worst = 1;
  for (const id of new Set(all.map((e) => e.restaurant.id))) {
    const menu = all.filter((e) => e.restaurant.id === id && e.restaurant.is_open).slice(0, 14);
    if (!menu.length) continue;
    for (const limit of [600, 900]) {
      const [plan] = planGroupMeal(menu, profile(), {
        guests: [{ count: 3 }],
        max_total: limit,
        cuisine: menu[0]!.restaurant.cuisine,
      }).plans;
      const best = bestRating(
        menu.map((e) => e.dish),
        3,
        limit,
      );
      if (best === -Infinity) {
        assert.equal(plan, undefined);
        continue;
      }
      const names: string[] = [];
      const reached = plan!.items
        .flatMap((i) => Array.from({ length: i.quantity }, () => menu.find((e) => e.dish.id === i.dish_id)!.dish))
        .reduce((sum, d) => {
          const name = d.name.replace(/ \(.*\)$/, '');
          const copies = names.filter((n) => n === name).length;
          names.push(name);
          return sum + d.rating - 0.35 * copies;
        }, 0);
      compared++;
      worst = Math.min(worst, reached / best);
    }
  }
  assert.ok(compared >= 20, `${compared} comparisons`);
  assert.ok(worst > 0.95, `worst case reached ${(worst * 100).toFixed(1)}% of the best`);
});

test('a dish everyone wants goes to those who can have it, and a plan can be changed', () => {
  const all = entries('Hyderabad');
  const p = profile({ city: 'Hyderabad' });
  const wish = planGroupMeal(all, p, { guests: [{ count: 2 }, { count: 1, diet: 'veg' }], query: 'chicken biryani' });
  const [best] = wish.plans;
  assert.ok(best!.items.some((i) => /chicken/i.test(i.name) && /biryani/i.test(i.name)));
  const vegetarian = best!.items.filter((i) => i.for.includes('vegetarian'));
  for (const i of vegetarian) assert.equal(dishes.find((d) => d.id === i.dish_id)!.veg_type, 'veg');
  const second = planGroupMeal(all, p, { guests: [{ count: 3 }], restaurant_id: wish.plans[1]!.restaurant_id });
  assert.deepEqual(
    second.plans.map((x) => x.restaurant_id),
    [wish.plans[1]!.restaurant_id],
  );
});

test('an impossible limit is explained, and the usual budget is only a guide', () => {
  const all = entries('Pune');
  const p = profile({ city: 'Pune', budget: 300 });
  const none = planGroupMeal(all, p, { guests: [{ count: 6 }], max_total: 200 });
  assert.equal(none.plans.length, 0);
  assert.match(none.message, /Nobody can feed 6 for ₹200\. The least is about ₹\d+/);
  const guide = planGroupMeal(all, p, { guests: [{ count: 6 }] });
  assert.equal(guide.limit_source, 'usual_budget');
  assert.ok(guide.plans.length > 0 && !guide.plans[0]!.within_budget);
  assert.throws(() => planGroupMeal(all, p, { guests: [{ count: 31 }] }), /from 1 to 30/);
});

test('a cart is checked against the people it is for, by matching portions to people', () => {
  const food = (name: string, extra: object = {}) => ({
    name,
    veg_type: 'veg' as const,
    jain_friendly: false,
    allergens: [] as string[],
    spice_level: 2,
    quantity: 1,
    ...extra,
  });
  const seats = seatsFor([{ count: 1 }, { count: 1, diet: 'jain' }]);
  const jain = food('Khichdi', { jain_friendly: true });
  // The Jain dish must be kept for the one who needs it, whoever is listed first.
  assert.deepEqual(withoutDish(seats, [jain, food('Dosa')]), []);
  assert.deepEqual(
    withoutDish(seats, [food('Dosa', { quantity: 5 })]).map((s) => s.label),
    ['Jain'],
  );
  assert.equal(withoutDish(seatsFor([{ count: 4 }]), [food('Dosa', { quantity: 3 })]).length, 1);
});

test('who is eating is read from plain language', () => {
  const read = (text: string) => {
    const party = readParty(text);
    return party && { people: party.people, special: party.guests.filter((g) => Object.keys(g).length > 1) };
  };
  assert.deepEqual(read('dinner for four, one is jain and one cant have dairy, under 1200'), {
    people: 4,
    special: [
      { count: 1, diet: 'jain' },
      { count: 1, allergens: ['dairy'] },
    ],
  });
  assert.deepEqual(read('dinner for four, one of us is jain'), { people: 4, special: [{ count: 1, diet: 'jain' }] });
  assert.deepEqual(read('party of 8, one of us is jain and allergic to nuts'), {
    people: 8,
    special: [{ count: 1, diet: 'jain', allergens: ['peanut', 'tree_nut'] }],
  });
  assert.equal(read('feed six for 1500')?.people, 6);
  assert.equal(read('me and two friends, one is jain')?.people, 3);
  assert.equal(read('movie night with 5 friends, two of them are vegetarian')?.people, 6);
  assert.equal(read('2 veg and 2 nonveg, dinner')?.people, 4);
  // One person, one dish or a time of day is not a party.
  for (const text of [
    'street food for my son, he cant have peanuts',
    'i have a jain friend over, order something they can eat',
    'make it two',
    'one masala dosa and two medu vadas',
    'dinner for 7 pm',
    'order 10 paneer biryanis for the office',
  ])
    assert.equal(read(text), null, text);
});
