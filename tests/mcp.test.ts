import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startServer } from '../evals/server.ts';

const server = await startServer(3203, { NO_LLM: '1' });
const { tasks } = await import('../evals/guardrail-tasks.ts');
const { connectAs } = await import('../evals/mcp.ts');
before(() => {});
after(() => server.stop());

for (const era of ['legacy', 'auto'] as const) {
  test(`all required tools are listed with input and output schemas (${era} protocol)`, async () => {
    const { client } = await connectAs({ diet: 'veg', city: 'Bengaluru' }, era);
    const { tools } = await client.listTools();
    for (const name of [
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'preview_order',
      'place_order',
      'track_order',
      'cancel_order',
    ]) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool?.inputSchema && tool.outputSchema && tool.description, name);
    }
    assert.deepEqual(tools.find((t) => t.name === 'place_order')!.inputSchema.required, ['confirmation_id']);
  });
}

test('requests without a valid token get 401 and a challenge', async () => {
  for (const headers of [{}, { Authorization: 'Bearer nope' }] as Record<string, string>[]) {
    const res = await fetch('http://localhost:3203/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate')!, /^Bearer/);
  }
});

test('a plain script without MCP headers gets a plain JSON answer', async () => {
  const { getToken } = await import('../evals/client.ts');
  const token = await getToken({ diet: 'veg', city: 'Bengaluru' });
  const call = {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'get_menu', arguments: { restaurant_id: 'R001' } },
  };
  for (const headers of [
    { Accept: '*/*', 'Content-Type': 'application/json' },
    { Accept: 'application/json', 'Content-Type': 'application/json' },
    { Accept: '*/*', 'Content-Type': 'text/plain' },
  ]) {
    const res = await fetch('http://localhost:3203/mcp', {
      method: 'POST',
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body: JSON.stringify(call),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.id, 7);
    assert.equal(body.result.structuredContent.dishes.length, 25);
  }
});

test('a client that reads only event streams gets one', async () => {
  const { getToken } = await import('../evals/client.ts');
  const res = await fetch('http://localhost:3203/mcp', {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${await getToken({ city: 'Pune' })}`,
    },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  });
  assert.match(res.headers.get('content-type')!, /^text\/event-stream/);
  assert.match(await res.text(), /^(?:event: message\n)?data: \{.*search_restaurants/ms);
});

test('camelCase and short argument names are understood', async () => {
  const { call } = await connectAs({ diet: 'nonveg', city: 'Bengaluru' });
  assert.equal((await call('add_to_cart', { dishId: 'D0001', qty: 2 })).data.cart.item_count, 2);
  assert.ok((await call('get_menu', { restaurantId: 'r001' })).ok);
});

test('a restaurant can be named instead of looked up, and no hint shows an id that could be mistaken for the answer', async () => {
  const { call, client } = await connectAs({ diet: 'veg', city: 'Pune' });
  assert.equal((await call('get_menu', { restaurant_id: 'Dosa House 41' })).data.restaurant.restaurant_id, 'R041');
  const plan = await call('plan_group_meal', { guests: [{ count: 3 }], restaurant_id: 'dosa house 41' });
  assert.equal(plan.data.plans[0].restaurant_id, 'R041');
  assert.ok(!/\b[RD]\d{3,4}\b/.test(JSON.stringify((await client.listTools()).tools)));
});

test('searches phrased the way models phrase them still work', async () => {
  const { call } = await connectAs({ diet: 'veg', city: 'Chennai' });
  const nulls = await call('search_restaurants', { query: 'masala dosa', max_price: null, cuisine: null });
  assert.ok(nulls.ok && nulls.data.total_matching_dishes > 0);
  const both = await call('search_restaurants', { query: 'one masala dosa and two medu vadas' });
  const names = both.data.restaurants[0].matching_dishes.map((d: any) => d.name).join();
  assert.ok(/Masala Dosa/.test(names) && /Medu Vada/.test(names), names);
  const free = await call('search_restaurants', { query: 'jain gluten-free food' });
  assert.ok(free.data.total_matching_dishes > 0 && free.data.applied.allergens_excluded.includes('gluten'));
  assert.equal((await call('search_restaurants', { query: 'pepperoni pizza' })).data.total_matching_dishes, 0);
});

for (const task of tasks) test(`guardrail: ${task.name}`, task.run);
