import type { Db } from '../db/index.ts';

/** Clears what has expired. Runs once a day; anything missed is simply picked up the next time. */
export async function housekeeping(db: Db) {
  const statements = {
    test_users: `delete from users where kind = 'eval' and created_at < now() - interval '14 days'`,
    tokens: `delete from access_tokens where expires_at < now()`,
    confirmations: `delete from confirmations where order_id is null and expires_at < now() - interval '1 day'`,
    sign_in_requests: `delete from oauth_requests where expires_at < now()`,
    refresh_tokens: `delete from oauth_refresh_tokens where expires_at < now()`,
    dead_connections: `delete from oauth_grants g where g.created_at < now() - interval '1 day'
       and not exists (select 1 from oauth_refresh_tokens r where r.grant_id = g.id and r.used_at is null)`,
    unused_clients: `delete from oauth_clients c where c.created_at < now() - interval '30 days'
       and not exists (select 1 from oauth_grants g where g.client_id = c.id)`,
    activity: `delete from assistant_activity where at < now() - interval '30 days'`,
    rate_limits: `delete from rate_limits where resets_at < now() - interval '1 hour'`,
  };
  const removed: Record<string, number> = {};
  for (const [name, sql] of Object.entries(statements)) {
    const [row] = await db.query<{ n: number }>(
      `with gone as (${sql} returning 1) select count(*)::int as n from gone`,
    );
    removed[name] = row!.n;
  }
  return removed;
}
