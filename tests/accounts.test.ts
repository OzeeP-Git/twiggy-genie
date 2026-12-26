import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startServer } from '../evals/server.ts';

const base = 'http://localhost:3202';
let server: Awaited<ReturnType<typeof startServer>>;
before(async () => { server = await startServer(3202, { NO_LLM: '1' }); });
after(() => server.stop());

const send = async (path: string, options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
  const res = await fetch(base + path, { method: options.method ?? (options.body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...options.headers }, body: options.body ? JSON.stringify(options.body) : undefined });
  return { status: res.status, body: await res.json() as any, cookie: res.headers.get('set-cookie') };
};
const account = { email: 'asha@example.com', password: 'correct horse', name: 'Asha', diet: 'jain', allergens: ['peanuts'], city: 'Pune', budget: 400 };

test('sign up, log in, profile and log out', async () => {
  const created = await send('/api/auth/signup', { body: account });
  assert.equal(created.status, 201);
  assert.match(created.cookie!, /HttpOnly; SameSite=Lax/i);
  assert.equal((await send('/api/auth/signup', { body: account })).body.error.code, 'EMAIL_TAKEN');
  assert.equal((await send('/api/auth/login', { body: { email: account.email, password: 'wrong' } })).status, 401);
  const login = await send('/api/auth/login', { body: { email: 'ASHA@example.com', password: account.password } });
  const headers = { Cookie: login.cookie!.split(';')[0]! };
  const me = await send('/api/me', { headers });
  assert.deepEqual([me.body.profile.diet, me.body.profile.allergens, me.body.profile.budget], ['jain', ['peanut'], 400]);
  await send('/api/auth/logout', { method: 'POST', headers });
  assert.equal((await send('/api/me', { headers })).status, 401);
});

test('passwords and tokens are stored hashed', async () => {
  const [user] = await server.db.query('select password_hash from users where email = $1', [account.email]);
  assert.ok(!user!.password_hash.includes(account.password));
  const { body } = await send('/api/eval/token', { body: { diet: 'veg' } });
  assert.equal((await server.db.query('select 1 from access_tokens where token_hash = $1', [body.token])).length, 0);
});

test('a cookie request from another site is refused, and /mcp ignores cookies', async () => {
  const login = await send('/api/auth/login', { body: { email: account.email, password: account.password } });
  const Cookie = login.cookie!.split(';')[0]!;
  assert.equal((await send('/api/cart', { method: 'DELETE', headers: { Cookie, Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await send('/mcp', { headers: { Cookie }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401);
});

test('personal MCP tokens can be issued and revoked', async () => {
  const login = await send('/api/auth/login', { body: { email: account.email, password: account.password } });
  const headers = { Cookie: login.cookie!.split(';')[0]! };
  const { body: { token } } = await send('/api/tokens', { headers, body: { label: 'Cursor' } });
  const call = () => send('/mcp', { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }).then((r) => r.status, () => 200);
  assert.equal(await call(), 200);
  const { body: { tokens } } = await send('/api/tokens', { headers });
  await send(`/api/tokens/${tokens[0].id}`, { method: 'DELETE', headers });
  assert.equal(await call(), 401);
});

test('the chat limit is per person, not per network', async () => {
  const token = async () => ({ Authorization: `Bearer ${(await send('/api/eval/token', { body: {} })).body.token}` });
  const [busy, quiet] = [await token(), await token()];
  const say = (headers: Record<string, string>) => fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{"message":"thanks"}' }).then(async (r) => { await r.text(); return r.status; });
  const statuses: number[] = [];
  for (let i = 0; i < 41; i++) statuses.push(await say(busy));
  assert.equal(statuses.at(-1), 429);
  assert.equal(await say(quiet), 200);
});

test('group order: friends add from the link, their allergies count, only the host orders', async () => {
  const auth = async (p: object) => ({ Authorization: `Bearer ${(await send('/api/eval/token', { body: p })).body.token}` });
  const host = await auth({ diet: 'veg', city: 'Bengaluru', allergens: [] });
  assert.equal((await send('/api/group', { method: 'POST', headers: host })).body.error.code, 'CART_EMPTY');
  await send('/api/cart/items', { headers: host, body: { dish_id: 'D0001' } });
  const { body: { code } } = await send('/api/group', { method: 'POST', headers: host });
  const { body: guest } = await send(`/api/group/${code}/join`, { body: { name: 'Ravi', allergens: ['gluten'] } });
  const friend = { 'X-Guest-Token': guest.token };
  assert.equal((await send(`/api/group/${code}/items`, { body: { dish_id: 'D0005' } })).status, 401);
  assert.equal((await send(`/api/group/${code}/items`, { headers: friend, body: { dish_id: 'D0003' } })).body.error.code, 'ALLERGEN_BLOCKED'); // gluten
  assert.equal((await send(`/api/group/${code}/items`, { headers: friend, body: { dish_id: 'D0002' } })).body.error.code, 'DIET_BLOCKED'); // host is vegetarian
  const old = (await send('/api/orders/preview', { method: 'POST', headers: host })).body.confirmation_id;
  assert.equal((await send(`/api/group/${code}/items`, { headers: friend, body: { dish_id: 'D0005' } })).status, 200);
  assert.equal((await send('/api/orders', { headers: host, body: { confirmation_id: old } })).body.error.code, 'CART_CHANGED');
  const fresh = (await send('/api/orders/preview', { method: 'POST', headers: host })).body;
  const { body: { order } } = await send('/api/orders', { headers: host, body: { confirmation_id: fresh.confirmation_id } });
  assert.deepEqual(order.items.map((i: any) => i.added_by), [null, 'Ravi']);
  assert.equal((await send(`/api/group/${code}/items`, { headers: friend, body: { dish_id: 'D0005' } })).body.error.code, 'GROUP_CLOSED');
  assert.ok(!JSON.stringify((await send(`/api/group/${code}`)).body).includes('City centre'));
});
