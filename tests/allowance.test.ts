import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Db } from '../src/db/index.ts';
import type { AllowanceService } from '../src/services/allowance.ts';

let db: Db, allowance: AllowanceService;
before(async () => {
  Object.assign(process.env, {
    LLM_DAILY_TURNS: '8',
    LLM_DAILY_TURNS_PER_PERSON: '2',
    LLM_DAILY_TURNS_PER_ADDRESS: '3',
    LLM_DAILY_TURNS_GUESTS: '5',
    LLM_DAILY_USD: '0.5',
  });
  db = await (await import('../src/db/index.ts')).openDb({ dir: 'memory://' });
  const { LimitService } = await import('../src/services/limits.ts');
  const { AllowanceService } = await import('../src/services/allowance.ts');
  allowance = new AllowanceService(db, new LimitService(db));
});
after(() => db.close());

const reset = () => db.query('delete from llm_usage').then(() => db.query('delete from rate_limits'));
const ask = (userId: string, address = userId, guest = true) => allowance.claim({ userId, address, guest });
const today = async () => (await db.query('select turns, guest_turns, cost_usd from llm_usage'))[0]!;

test('one person, one address and all guests each have a share, and a refusal takes nothing from the rest', async () => {
  await reset();
  assert.ok((await ask('a')) && (await ask('a')));
  assert.equal(await ask('a'), null); // a third time
  assert.ok((await ask('b', 'office')) && (await ask('c', 'office')) && (await ask('d', 'office')));
  assert.equal(await ask('e', 'office'), null);
  assert.equal((await today()).turns, 5);
  assert.equal(await ask('f'), null); // the guests' share is gone
  assert.ok(await ask('member', 'home', false));
  assert.deepEqual([(await today()).turns, (await today()).guest_turns], [6, 5]);
});

test('turns that start at the same moment cannot pass the total together', async () => {
  await reset();
  const claims = await Promise.all(Array.from({ length: 20 }, (_, i) => ask(`m${i}`, `m${i}`, false)));
  assert.equal(claims.filter(Boolean).length, 8);
});

test('the money ceiling holds whatever the number of turns, and an unknown cost keeps its reserve', async () => {
  await reset();
  await (await ask('a'))!.settle(0.1);
  assert.ok(Math.abs((await today()).cost_usd - 0.125) < 1e-9);
  await (await ask('b'))!.settle(null);
  assert.ok(Math.abs((await today()).cost_usd - 0.135) < 1e-9);
  await (await ask('c'))!.settle(0.4);
  assert.equal(await ask('d'), null);
});
