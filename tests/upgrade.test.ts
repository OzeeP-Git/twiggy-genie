import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../src/db/index.ts';
import { AuthService } from '../src/services/auth.ts';

test('chats saved by an older version open: cards without the new fields are dropped, the text stays', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'twiggy-upgrade-'));
  const before = await openDb({ dir });
  const { user } = await new AuthService(before).createGuest({ city: 'Pune' });
  const chat = 'b4b1c0de-0000-4000-8000-000000000001';
  await before.query('insert into conversations (id, user_id) values ($1, $2)', [chat, user.id]);
  const save = (content: string, parts: object[]) =>
    before.query(`insert into messages (conversation_id, role, content, parts) values ($1, 'assistant', $2, $3)`, [
      chat,
      content,
      JSON.stringify(parts),
    ]);
  await save('old bill', [
    { type: 'tool', name: 'x' },
    { type: 'preview', preview: { total: 1, budget: 500 } },
  ]);
  await save('old order', [{ type: 'order', order: { order_id: 'TWG-1' } }]);
  await save('new bill', [{ type: 'preview', preview: { total: 1, checks: [] } }]);
  await save('only words', [{ type: 'chips', chips: ['a'] }]);
  await before.query('update schema_version set version = 3');
  await before.close();

  const after = await openDb({ dir });
  const rows = await after.query('select content, jsonb_array_length(parts) as parts from messages order by id');
  assert.deepEqual(
    rows.map((r) => [r.content, r.parts]),
    [
      ['old bill', 0],
      ['old order', 0],
      ['new bill', 1],
      ['only words', 1],
    ],
  );
  assert.equal((await after.query('select 1 from restaurants')).length, 120);
  await after.close();
  rmSync(dir, { recursive: true, force: true });
});
