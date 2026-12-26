import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startServer } from '../evals/server.ts';
import { normalizeArguments } from '../src/mcp/arguments.ts';

const port = 3207;
const server = await startServer(port, { NO_LLM: '1' });
const { api, getToken } = await import('../evals/client.ts');
after(() => server.stop());

test('arguments the way clients really send them', () => {
  const add = (args: unknown) => normalizeArguments('add_to_cart', args);
  assert.deepEqual(add({ dishId: 'D0001', qty: '2' }), { dish_id: 'D0001', quantity: 2 });
  assert.deepEqual(add({ dish_id: 'D0001', quantity: null, exclude_allergens: '' }), { dish_id: 'D0001' });
  assert.deepEqual(add('{"id":"D0001"}'), { dish_id: 'D0001' });
  const search = (args: object) => normalizeArguments('search_restaurants', args);
  assert.deepEqual(search({ maxPrice: '₹1,300', vegOnly: 'true', excludeAllergens: 'peanut, soy' }), {
    max_price: 1300,
    veg_only: true,
    exclude_allergens: ['peanut', 'soy'],
  });
  assert.deepEqual(search({ q: 'thali', veg: true, max_eta: 30, city: 'Pune' }), {
    query: 'thali',
    veg_only: true,
    max_eta_minutes: 30,
    city: 'Pune', // unknown names are ignored by the schema, the city comes from the profile
  });
  assert.deepEqual(normalizeArguments('place_order', { previewId: 'cnf_1' }), { confirmation_id: 'cnf_1' });
  // What is not clear is left for the schema to refuse, never guessed.
  assert.deepEqual(add({ dish_id: 'D0001', quantity: 'two' }), { dish_id: 'D0001', quantity: 'two' });
  assert.deepEqual(add([1]), {});
});

test('input schemas use only what every model API accepts', async () => {
  const { client } = await (await import('../evals/mcp.ts')).connectAs({ city: 'Pune' });
  const { tools } = await client.listTools();
  const allowed = new Set(
    'type properties required items enum description minimum maximum minItems maxItems maxLength additionalProperties $schema'.split(
      ' ',
    ),
  );
  const visit = (node: unknown, path: string) => {
    if (Array.isArray(node) || !node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties')
        for (const [name, child] of Object.entries(value as object)) visit(child, `${path}.${name}`);
      else {
        assert.ok(allowed.has(key), `${path}: ${key}`);
        if (key === 'items') visit(value, `${path}[]`);
      }
    }
  };
  for (const tool of tools) {
    visit(tool.inputSchema, tool.name);
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.annotations && tool.title && tool.description!.length < 1000, tool.name);
  }
  assert.equal(tools.length, 11);
});

/** An app that can put a question in front of the person itself. The answers are what the person taps. */
async function appWithDirectLine(profile: object, answers: ({ action: string; content?: object } | 'link')[]) {
  const asked: string[] = [];
  const client = new Client(
    { name: 'direct', version: '1.0.0' },
    { capabilities: { elicitation: { form: {}, url: {} } }, versionNegotiation: { mode: 'auto' } },
  );
  client.setRequestHandler('elicitation/create', async (request) => {
    asked.push(request.params.message);
    const answer = answers.shift()!;
    return (answer === 'link' ? { action: 'accept' } : answer) as { action: 'accept' };
  });
  const token = await getToken({ diet: 'nonveg', city: 'Bengaluru', ...profile });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  await client.listTools();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text?: string }[])[0]?.text ?? '{}';
    return { data: result.structuredContent as any, code: result.isError ? JSON.parse(text).error.code : null };
  };
  return { call, asked, orders: async () => (await api(token, 'GET', '/api/orders')).body.orders.length };
}
const yes = { action: 'accept', content: { confirm: true } };

test('above ₹2,000 the person is asked directly, and the model cannot answer for them', async () => {
  const app = await appWithDirectLine({}, [{ action: 'accept', content: { confirm: false } }, yes]);
  await app.call('add_to_cart', { dish_id: 'D0001', quantity: 8 });
  const { confirmation_id } = (await app.call('preview_order')).data;
  assert.equal((await app.call('place_order', { confirmation_id })).code, 'DECLINED');
  assert.equal(await app.orders(), 0);
  assert.equal((await app.call('place_order', { confirmation_id })).data.order.status, 'PLACED');
  assert.equal(app.asked.length, 2);
  assert.match(app.asked[0]!, /₹2,744/);
});

test('over the usual budget the person is asked directly, whatever the model claims', async () => {
  const app = await appWithDirectLine({ budget: 200 }, [{ action: 'decline' }]);
  await app.call('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = (await app.call('preview_order')).data;
  assert.equal((await app.call('place_order', { confirmation_id, accept_over_budget: true })).code, 'DECLINED');
  assert.equal(await app.orders(), 0);
});
