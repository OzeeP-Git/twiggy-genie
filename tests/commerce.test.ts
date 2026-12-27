import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startServer } from '../evals/server.ts';
import { dishById, dishes, restaurantById } from '../evals/oracle.ts';

let server: Awaited<ReturnType<typeof startServer>>;
let api: (typeof import('../evals/client.ts'))['api'], getToken: (typeof import('../evals/client.ts'))['getToken'];
before(async () => {
  server = await startServer(3201, { NO_LLM: '1', SIM_STEP_SECONDS: '1' });
  ({ api, getToken } = await import('../evals/client.ts'));
});
after(() => server.stop());
const profile = { diet: 'nonveg', allergens: [], city: 'Bengaluru' };
const err = (r: { body: any }) => r.body.error?.code;

test('dataset is seeded with its original ids', async () => {
  const token = await getToken(profile);
  const { body } = await api(token, 'GET', '/api/restaurants/R001/menu');
  assert.equal(body.restaurant.name, restaurantById.get('R001')!.name);
  assert.equal(body.dishes.length, 25);
  assert.equal(body.dishes[0].dish_id, 'D0001');
});

test('each search filter agrees with the raw data', async () => {
  const token = await getToken({ ...profile, city: 'Mumbai' });
  const ids = async (query: string) =>
    (await api(token, 'GET', `/api/restaurants?limit=20&dishes_per_restaurant=25&${query}`)).body.restaurants
      .flatMap((r: any) => r.matching_dishes.map((d: any) => d.dish_id))
      .sort();
  const expected = (keep: (d: any, r: any) => boolean) =>
    dishes
      .filter((d) => {
        const r = restaurantById.get(d.restaurant_id)!;
        return r.city === 'Mumbai' && r.is_open && keep(d, r);
      })
      .map((d) => d.id)
      .sort();
  assert.deepEqual(
    await ids('cuisine=Chinese'),
    expected((_d, r) => r.cuisine === 'Chinese'),
  );
  assert.deepEqual(
    await ids('veg_only=true'),
    expected((d) => d.veg_type === 'veg'),
  );
  assert.deepEqual(
    await ids('max_price=200'),
    expected((d) => d.price <= 200),
  );
  assert.deepEqual(
    await ids('min_rating=4.2'),
    expected((_d, r) => r.rating >= 4.2),
  );
  assert.deepEqual(
    await ids('min_spice=3&max_spice=4'),
    expected((d) => d.spice_level >= 3 && d.spice_level <= 4),
  );
  assert.deepEqual(
    await ids('exclude_allergens=soy,dairy'),
    expected((d) => !d.allergens.includes('soy') && !d.allergens.includes('dairy')),
  );
});

test('best place, best dish, cheapest and most expensive come first when asked for', async () => {
  const token = await getToken({ ...profile, budget: 200 });
  const open = dishes.filter((d) => {
    const r = restaurantById.get(d.restaurant_id)!;
    return r.city === 'Bengaluru' && r.is_open;
  });
  const first = async (sort_by: string) => {
    const { restaurants } = (await api(token, 'GET', `/api/restaurants?sort_by=${sort_by}`)).body;
    return { place: restaurants[0], dish: restaurants[0].matching_dishes[0] };
  };
  const highest = (of: (d: (typeof open)[number]) => number) => Math.max(...open.map(of));
  assert.equal(
    (await first('restaurant_rating')).place.rating,
    highest((d) => restaurantById.get(d.restaurant_id)!.rating),
  );
  assert.equal(
    (await first('rating')).dish.rating,
    highest((d) => d.rating),
  );
  assert.equal(
    (await first('price_desc')).dish.price,
    highest((d) => d.price),
  ); // whatever they usually spend
  assert.equal((await first('price')).dish.price, -highest((d) => -d.price));
});

test('a kitchen named after a dish it does not sell is no answer to that dish', async () => {
  const token = await getToken(profile);
  const find = async (query: string) => (await api(token, 'GET', `/api/restaurants?query=${query}`)).body;
  const dish = await find('biryani'); // Bengaluru has Biryani Express 31, which sells desserts
  assert.deepEqual([dish.matched_by, dish.restaurants.length, dish.did_you_mean.length], ['none', 0, 0]);
  assert.ok(dish.alternatives.length > 0);
  assert.equal((await find('biryani express')).matched_by, 'restaurant_name');
});

test('ETA is preparation plus travel, and the ETA filter uses it', async () => {
  const { body } = await api(
    await getToken(profile),
    'GET',
    '/api/restaurants?max_eta_minutes=30&limit=20&dishes_per_restaurant=25',
  );
  assert.ok(body.restaurants.length > 0);
  for (const r of body.restaurants)
    for (const d of r.matching_dishes) {
      assert.equal(d.eta_minutes, dishById.get(d.dish_id)!.prep_minutes + r.travel_minutes);
      assert.ok(d.eta_minutes <= 30);
    }
});

test('closed restaurants are hidden by default and flagged when asked for', async () => {
  const token = await getToken(profile);
  const names = async (q: string) =>
    (await api(token, 'GET', `/api/restaurants?limit=20${q}`)).body.restaurants.map((r: any) => r.restaurant_id);
  assert.ok(!(await names('')).includes('R013'));
  assert.ok((await names('&include_closed=true')).includes('R013'));
});

test('one restaurant per cart, with an explicit switch', async () => {
  const token = await getToken(profile);
  const other = dishes.find(
    (d) =>
      d.restaurant_id !== 'R001' &&
      restaurantById.get(d.restaurant_id)!.city === 'Bengaluru' &&
      restaurantById.get(d.restaurant_id)!.is_open,
  )!;
  await api(token, 'POST', '/api/cart/items', { dish_id: 'D0001' });
  assert.equal(err(await api(token, 'POST', '/api/cart/items', { dish_id: other.id })), 'CART_RESTAURANT_CONFLICT');
  const { body } = await api(token, 'POST', '/api/cart/items', { dish_id: other.id, replace_cart: true });
  assert.deepEqual(
    body.cart.items.map((i: any) => i.dish_id),
    [other.id],
  );
});

test('bad input is rejected', async () => {
  const token = await getToken(profile);
  for (const body of [
    {},
    { dish_id: 'D0001', quantity: 0 },
    { dish_id: 'D0001', quantity: 1.5 },
    { dish_id: 'D0001', quantity: 51 },
    { dish_id: "D0001'; drop table dishes;--" },
  ]) {
    assert.ok((await api(token, 'POST', '/api/cart/items', body)).status >= 400);
  }
  assert.equal((await api('', 'POST', '/api/eval/token', { diet: 'carnivore' })).status, 400);
});

test('double-clicking place creates exactly one order', async () => {
  const token = await getToken(profile);
  await api(token, 'POST', '/api/cart/items', { dish_id: 'D0001' });
  const { body: preview } = await api(token, 'POST', '/api/orders/preview');
  const tries = await Promise.all(
    Array.from({ length: 5 }, () => api(token, 'POST', '/api/orders', { confirmation_id: preview.confirmation_id })),
  );
  assert.equal(tries.filter((t) => t.status === 201).length, 1);
  assert.equal((await api(token, 'GET', '/api/orders')).body.orders.length, 1);
});

test('an expired confirmation is refused', async () => {
  const token = await getToken(profile);
  await api(token, 'POST', '/api/cart/items', { dish_id: 'D0001' });
  const { body: preview } = await api(token, 'POST', '/api/orders/preview');
  await server.db.query(`update confirmations set expires_at = now() - interval '1 second' where id = $1`, [
    preview.confirmation_id,
  ]);
  assert.equal(
    err(await api(token, 'POST', '/api/orders', { confirmation_id: preview.confirmation_id })),
    'CONFIRMATION_EXPIRED',
  );
});

test('changing the profile after the preview voids it and re-checks the cart', async () => {
  const { token } = await server.services.auth.createGuest(profile, 'session');
  await api(token, 'POST', '/api/cart/items', { dish_id: 'D0002' }); // Chettinad Chicken
  const { body: preview } = await api(token, 'POST', '/api/orders/preview');
  await api(token, 'PUT', '/api/profile', { diet: 'veg' });
  assert.equal(
    err(await api(token, 'POST', '/api/orders', { confirmation_id: preview.confirmation_id })),
    'CART_CHANGED',
  );
  assert.equal(err(await api(token, 'POST', '/api/orders/preview')), 'DIET_BLOCKED');
});

test('the simulator walks the lifecycle in order, and cancelling stops working once it is out for delivery', async () => {
  const token = await getToken(profile);
  await api(token, 'POST', '/api/cart/items', { dish_id: 'D0001' });
  const { body: preview } = await api(token, 'POST', '/api/orders/preview');
  const {
    body: { order },
  } = await api(token, 'POST', '/api/orders', { confirmation_id: preview.confirmation_id });
  assert.equal(order.status, 'PLACED');
  const shift = async (seconds: number) => {
    await server.db.query(`update order_events set at = at - $2 * interval '1 second' where order_id = $1`, [
      order.order_id,
      seconds,
    ]);
    await server.db.query(
      `update orders set placed_at = placed_at - $2 * interval '1 second', next_status_at = next_status_at - $2 * interval '1 second' where id = $1`,
      [order.order_id, seconds],
    );
  };
  await shift(4);
  assert.equal(err(await api(token, 'POST', `/api/orders/${order.order_id}/cancel`)), 'NOT_CANCELLABLE');
  await shift(3);
  const { body } = await api(token, 'GET', `/api/orders/${order.order_id}`);
  assert.deepEqual(
    body.order.timeline.map((e: any) => e.status),
    ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'],
  );
});

test('the usual is learned from past orders', async () => {
  const token = await getToken(profile);
  for (let i = 0; i < 2; i++) {
    await api(token, 'POST', '/api/cart/items', { dish_id: 'D0001' });
    const { body: p } = await api(token, 'POST', '/api/orders/preview');
    await api(token, 'POST', '/api/orders', { confirmation_id: p.confirmation_id });
  }
  const { body } = await api(token, 'GET', '/api/suggestions');
  assert.equal(body.usual.times_ordered, 2);
  assert.equal(body.usual.items[0].dish_id, 'D0001');
});
