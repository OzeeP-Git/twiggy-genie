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
    for (const name of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool?.inputSchema && tool.outputSchema && tool.description, name);
    }
    assert.deepEqual(tools.find((t) => t.name === 'place_order')!.inputSchema.required, ['confirmation_id']);
  });
}

test('requests without a valid token get 401 and a challenge', async () => {
  for (const headers of [{}, { Authorization: 'Bearer nope' }] as Record<string, string>[]) {
    const res = await fetch('http://localhost:3203/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate')!, /^Bearer/);
  }
});

test('camelCase and short argument names are understood', async () => {
  const { call } = await connectAs({ diet: 'nonveg', city: 'Bengaluru' });
  assert.equal((await call('add_to_cart', { dishId: 'D0001', qty: 2 })).data.cart.item_count, 2);
  assert.ok((await call('get_menu', { restaurantId: 'r001' })).ok);
});

for (const task of tasks) test(`guardrail: ${task.name}`, task.run);
