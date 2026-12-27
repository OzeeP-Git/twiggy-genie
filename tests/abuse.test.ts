import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { startServer } from '../evals/server.ts';
import { withoutSecrets } from '../src/log.ts';

const CRON_SECRET = 'a-secret-only-for-this-test';
const server = await startServer(3209, { NO_LLM: '1', SHOW_MODEL_DETAILS: 'false', CRON_SECRET });
const { api, baseUrl, chat, getToken } = await import('../evals/client.ts');
after(() => server.stop());

const list = (token?: string) =>
  fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

test('nothing secret or personal survives in a log line', () => {
  const line =
    'key sk-proj-abc123DEF456ghi, Bearer twg_mcp_abcdef123456, twg_web_abcdef, postgres://me:hunter2@db.example:5432/x, meera@example.com';
  const clean = withoutSecrets(line);
  for (const secret of ['abc123DEF', 'abcdef', 'hunter2', 'meera']) assert.ok(!clean.includes(secret), clean);
  assert.equal(withoutSecrets('the cart is empty'), 'the cart is empty');
});

test('only the scheduler starts the daily clean-up', async () => {
  assert.equal((await api('', 'GET', '/api/cron/daily')).status, 403);
  assert.equal((await api('a-wrong-one', 'GET', '/api/cron/daily')).status, 403);
  assert.equal((await api(CRON_SECRET, 'GET', '/api/cron/daily')).status, 200);
});

test('visitors do not learn what a turn costs', async () => {
  const token = await getToken({ city: 'Pune' });
  assert.equal((await chat(token, 'thanks', 'rules')).usage.cost_usd, null);
  assert.ok(!('engine' in (await api(token, 'GET', '/api/chat')).body));
});

test('one person cannot flood /mcp, and others go on', async () => {
  const [busy, quiet] = [await getToken({ city: 'Pune' }), await getToken({ city: 'Pune' })];
  const statuses: number[] = [];
  for (let i = 0; i < 31; i++) {
    const answers = await Promise.all(Array.from({ length: 10 }, () => list(busy)));
    statuses.push(...answers.map((r) => r.status));
  }
  assert.deepEqual([statuses.filter((s) => s === 200).length, statuses.filter((s) => s === 429).length], [300, 10]);
  assert.equal((await list(quiet)).status, 200);
});

test('knocking without a token is limited too, and says when to come back', async () => {
  const answers = await Promise.all(Array.from({ length: 125 }, () => list()));
  assert.equal(answers.filter((r) => r.status === 401).length, 120);
  const refused = answers.find((r) => r.status === 429)!;
  assert.ok(Number(refused.headers.get('retry-after')) > 0);
});
