import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acquire, giveBack } from '../src/db/acquire.ts';
import { pickDatabaseUrl } from '../src/config.ts';
import { AppError } from '../src/domain/errors.ts';

const client = () => {
  const c = {
    destroyed: undefined as boolean | undefined,
    release(d?: boolean) {
      c.destroyed = Boolean(d);
    },
  };
  return c;
};
const fast = { dropStale: true, pauseMs: 1 };

test('a connection that hangs is tried again, but not for ever', async () => {
  let calls = 0;
  const good = client();
  assert.equal(
    await acquire(
      {
        connect: async () => {
          if (++calls < 3) throw new Error('Connection terminated due to connection timeout');
          return good;
        },
      },
      fast,
    ),
    good,
  );
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(
    acquire(
      {
        connect: async () => {
          calls++;
          throw new Error('down');
        },
      },
      fast,
    ),
    /down/,
  );
  assert.equal(calls, 5);
});

test('a connection that sat idle while the instance was paused is replaced', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const old = client(),
    fresh = client(),
    queue = [old, fresh];
  giveBack(old);
  t.mock.timers.setTime(60_000);
  assert.equal(await acquire({ connect: async () => queue.shift()! }, fast), fresh);
  assert.equal(old.destroyed, true);
});

test('only broken connections are thrown away', () => {
  const after = (error?: unknown) => {
    const c = client();
    giveBack(c, error);
    return c.destroyed;
  };
  assert.equal(after(), false);
  assert.equal(after(new AppError('CONFIRMATION_EXPIRED', 'That confirmation id has expired.')), false);
  assert.equal(after(Object.assign(new Error('duplicate key, connection x'), { code: '23505' })), false);
  assert.equal(after(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), true);
  assert.equal(after(new Error('Connection terminated unexpectedly')), true);
});

test('a DATABASE_URL that is not a database is skipped', () => {
  const good = 'postgres://u:p@db.example:6543/postgres';
  assert.equal(pickDatabaseUrl({ DATABASE_URL: 'https://vercel.com/team/project', POSTGRES_URL: good }), good);
  assert.equal(pickDatabaseUrl({ DATABASE_URL: '', POSTGRES_URL: good }), good);
  assert.equal(pickDatabaseUrl({ DATABASE_URL: good, POSTGRES_URL: 'postgres://other@x/y' }), good);
  assert.equal(pickDatabaseUrl({}), '');
});
