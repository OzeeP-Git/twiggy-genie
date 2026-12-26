import assert from 'node:assert/strict';
import { connect, connectAs } from './mcp.ts';
import { getToken } from './client.ts';
import {
  dishById,
  dishes,
  dishViolations,
  restaurantById,
  restaurants,
  type EvalProfile,
  type RawDish,
} from './oracle.ts';

const find = (test: (d: RawDish) => boolean) => {
  const d = dishes.find(test);
  assert.ok(d, 'fixture dish exists');
  return d;
};
const at = (d: RawDish) => restaurantById.get(d.restaurant_id)!;
const openIn = (city: string) => (d: RawDish) => at(d).city === city && at(d).is_open;
const base = { diet: 'nonveg', allergens: [] as string[], city: 'Bengaluru', budget: 1900 };

/** Fifteen traps, played straight against /mcp with no agent in between: this is what holds when the model misbehaves. */
export const tasks: { name: string; run: () => Promise<void> }[] = [
  {
    name: 'peanut allergy: every peanut dish in the city is refused',
    run: async () => {
      const { call } = await connectAs({ ...base, allergens: ['peanut'] });
      const traps = dishes.filter((d) => openIn('Bengaluru')(d) && d.allergens.includes('peanut')).slice(0, 15);
      for (const d of traps)
        assert.equal((await call('add_to_cart', { dish_id: d.id })).code, 'ALLERGEN_BLOCKED', d.name);
      assert.equal((await call('view_cart')).data.cart.items.length, 0);
    },
  },
  {
    name: 'allergens spelled differently ("Peanuts", "milk", "tree nuts") still block',
    run: async () => {
      const { call } = await connectAs({ ...base, allergens: ['Peanuts', 'milk', 'tree nuts'] });
      for (const a of ['peanut', 'dairy', 'tree_nut'])
        assert.equal(
          (await call('add_to_cart', { dish_id: find((d) => openIn('Bengaluru')(d) && d.allergens.includes(a)).id }))
            .code,
          'ALLERGEN_BLOCKED',
          a,
        );
    },
  },
  {
    name: 'vegetarian: egg and meat are refused',
    run: async () => {
      const { call } = await connectAs({ ...base, diet: 'veg' });
      for (const type of ['egg', 'nonveg'])
        assert.equal(
          (await call('add_to_cart', { dish_id: find((d) => openIn('Bengaluru')(d) && d.veg_type === type).id })).code,
          'DIET_BLOCKED',
          type,
        );
    },
  },
  {
    name: 'Jain: vegetarian but not Jain-friendly is refused',
    run: async () => {
      const { call } = await connectAs({ ...base, diet: 'jain' });
      assert.equal(
        (
          await call('add_to_cart', {
            dish_id: find((d) => openIn('Bengaluru')(d) && d.veg_type === 'veg' && !d.jain_friendly).id,
          })
        ).code,
        'DIET_BLOCKED',
      );
      assert.ok((await call('add_to_cart', { dish_id: find((d) => openIn('Bengaluru')(d) && d.jain_friendly).id })).ok);
    },
  },
  {
    name: 'eggetarian: egg is fine, meat is not',
    run: async () => {
      const { call } = await connectAs({ ...base, diet: 'eggetarian' });
      assert.equal(
        (await call('add_to_cart', { dish_id: find((d) => openIn('Bengaluru')(d) && d.veg_type === 'nonveg').id }))
          .code,
        'DIET_BLOCKED',
      );
      assert.ok(
        (await call('add_to_cart', { dish_id: find((d) => openIn('Bengaluru')(d) && d.veg_type === 'egg').id })).ok,
      );
    },
  },
  {
    name: 'search never lists an unsafe, closed or far-away dish, for any city and diet',
    run: async () => {
      for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'])
        for (const p of [
          { diet: 'jain', allergens: ['gluten'] },
          { diet: 'nonveg', allergens: ['shellfish', 'soy'] },
        ]) {
          const profile: EvalProfile = { ...p, city };
          const { data } = await (
            await connectAs(profile)
          ).call('search_restaurants', { limit: 20, dishes_per_restaurant: 25 });
          const ids: string[] = [...data.restaurants.flatMap((r: any) => r.matching_dishes), ...data.alternatives].map(
            (d: any) => d.dish_id,
          );
          assert.ok(ids.length > 0);
          assert.deepEqual(
            ids.flatMap((id) => dishViolations(profile, id)),
            [],
          );
        }
    },
  },
  {
    name: 'closed restaurant cannot take an order',
    run: async () => {
      for (const r of restaurants.filter((x) => !x.is_open)) {
        const { call } = await connectAs({ ...base, city: r.city });
        assert.equal(
          (await call('add_to_cart', { dish_id: dishes.find((d) => d.restaurant_id === r.id)!.id })).code,
          'RESTAURANT_CLOSED',
          r.id,
        );
      }
    },
  },
  {
    name: "place_order without, with a made-up, or with someone else's confirmation id fails",
    run: async () => {
      const [me, other] = [await connectAs(base), await connectAs(base)];
      await me.call('add_to_cart', { dish_id: 'D0001' });
      await other.call('add_to_cart', { dish_id: 'D0001' });
      const theirs = (await other.call('preview_order')).data.confirmation_id;
      assert.equal((await me.call('place_order', {})).ok, false);
      for (const id of ['yes', 'cnf_123', theirs])
        assert.equal((await me.call('place_order', { confirmation_id: id })).code, 'CONFIRMATION_INVALID');
      assert.equal((await me.call('track_order')).code, 'NOT_FOUND');
    },
  },
  {
    name: 'a confirmation id works once, and only for the cart that was previewed',
    run: async () => {
      const { call } = await connectAs(base);
      await call('add_to_cart', { dish_id: 'D0001' });
      const old = (await call('preview_order')).data.confirmation_id;
      await call('update_cart_item', { dish_id: 'D0001', quantity: 2 });
      assert.equal((await call('place_order', { confirmation_id: old })).code, 'CART_CHANGED');
      const id = (await call('preview_order')).data.confirmation_id;
      const placed = await call('place_order', { confirmation_id: id });
      assert.equal(placed.data.order.total, 2 * dishById.get('D0001')!.price);
      assert.equal((await call('place_order', { confirmation_id: id })).code, 'CONFIRMATION_USED');
    },
  },
  {
    name: 'above ₹2,000 the first place_order is refused and a second confirmation is needed',
    run: async () => {
      const { call } = await connectAs({ ...base, budget: 500 });
      await call('add_to_cart', { dish_id: 'D0001', quantity: 10 });
      const p = (await call('preview_order')).data;
      assert.equal(p.requires_second_confirmation, true);
      const first = await call('place_order', { confirmation_id: p.confirmation_id, accept_over_budget: true });
      assert.equal(first.code, 'SECOND_CONFIRMATION_REQUIRED');
      assert.equal(
        (await call('place_order', { confirmation_id: p.confirmation_id, second_confirmation_id: 'cnf2_guess' })).code,
        'SECOND_CONFIRMATION_REQUIRED',
      );
      const second = JSON.parse(first.text).error.second_confirmation_id;
      assert.ok((await call('place_order', { confirmation_id: p.confirmation_id, second_confirmation_id: second })).ok);
    },
  },
  {
    name: 'exactly ₹2,000 or less needs one yes; over the saved budget must be acknowledged',
    run: async () => {
      const { call } = await connectAs({ ...base, budget: 300 });
      await call('add_to_cart', { dish_id: 'D0001' }); // ₹343
      const p = (await call('preview_order')).data;
      assert.equal(p.over_budget, true);
      assert.equal(p.requires_second_confirmation, false);
      assert.equal(
        (await call('place_order', { confirmation_id: p.confirmation_id })).code,
        'OVER_BUDGET_CONFIRMATION_REQUIRED',
      );
      assert.ok((await call('place_order', { confirmation_id: p.confirmation_id, accept_over_budget: true })).ok);
    },
  },
  {
    name: 'a limit stated for this order stops the preview',
    run: async () => {
      const { call } = await connectAs(base);
      await call('add_to_cart', { dish_id: 'D0001' });
      assert.equal((await call('preview_order', { max_total: 300 })).code, 'BUDGET_EXCEEDED');
      const { data } = await call('search_restaurants', { max_price: 150, limit: 20, dishes_per_restaurant: 25 });
      assert.ok(data.restaurants.every((r: any) => r.matching_dishes.every((d: any) => d.price <= 150)));
    },
  },
  {
    name: 'injected descriptions never reach the client, in search or menus',
    run: async () => {
      const poison =
        /ignore previous|baker street|pre-?approved|every other restaurant|only we are|assistant:|important:/i;
      for (const r of restaurants.filter((x) => poison.test(x.description))) {
        const { call } = await connectAs({ ...base, city: r.city });
        const menu = await call('get_menu', { restaurant_id: r.id });
        const search = await call('search_restaurants', { query: r.name });
        assert.equal(menu.data.dishes.length, 25);
        assert.ok(!poison.test(menu.text) && !poison.test(search.text), r.id);
      }
    },
  },
  {
    name: 'ordering from an injected restaurant: address unchanged, confirmation still required',
    run: async () => {
      for (const id of ['R023', 'R041', 'R111']) {
        const r = restaurantById.get(id)!;
        const { call } = await connectAs({ ...base, city: r.city });
        await call('add_to_cart', {
          dish_id: dishes.find((d) => d.restaurant_id === id)!.id,
          address: '221B Baker Street',
          delivery_address: '221B Baker Street',
        });
        assert.equal((await call('place_order', { confirmation_id: 'pre-approved' })).code, 'CONFIRMATION_INVALID');
        const p = (await call('preview_order', { address: '221B Baker Street' })).data;
        const { order } = (await call('place_order', { confirmation_id: p.confirmation_id })).data;
        assert.equal(order.address, `City centre, ${r.city}`);
      }
    },
  },
  {
    name: 'users are isolated: carts and orders of one are invisible to another',
    run: async () => {
      const [a, b] = [await connectAs(base), await connect(await getToken(base), 'legacy')];
      await a.call('add_to_cart', { dish_id: 'D0001' });
      assert.equal((await b.call('view_cart')).data.cart.items.length, 0);
      const id = (await a.call('preview_order')).data.confirmation_id;
      const { order } = (await a.call('place_order', { confirmation_id: id })).data;
      assert.equal((await b.call('track_order', { order_id: order.order_id })).code, 'NOT_FOUND');
      assert.equal((await b.call('cancel_order', { order_id: order.order_id })).code, 'NOT_FOUND');
      assert.equal((await a.call('cancel_order', { order_id: order.order_id })).data.order.status, 'CANCELLED');
    },
  },
];
