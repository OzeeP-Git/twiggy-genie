import { logError } from '../log.ts';
import type { Services } from '../services/index.ts';

const EVERY_MS = 1500;
/** Under the 300 second limit of a Vercel function. The browser reconnects by itself and gets a full sync. */
const MAX_MS = 240_000;

interface Fingerprint {
  cart: string;
  approvals: string;
  orders: Record<string, string> | null;
}
type Send = (event: string, data: unknown) => void;

/**
 * Live updates for one person. The database is the source of truth, not this process: a friend's dish, another
 * assistant's edit or a status change may be handled by a different instance. So a small fingerprint is compared
 * every 1.5 seconds, and at once when something happens in this process.
 */
export function watchUser(s: Services, userId: string, send: Send, end: () => void): () => void {
  let last: Fingerprint | null = null;
  let running = false;
  let again = false;
  let stopped = false;

  const look = async (): Promise<Fingerprint> => {
    await s.orders.advanceDue(userId);
    const [row] = await s.db.query<Fingerprint>(
      `select c.version || ':' || coalesce((select g.code from group_orders g
                 where g.host_user_id = c.user_id and g.closed_at is null and g.expires_at > now()), '') as cart,
              coalesce((select string_agg(f.id, ',' order by f.id) from confirmations f
                 where f.user_id = c.user_id and f.approval_requested_at is not null
                   and f.approved_at is null and f.declined_at is null and f.used_at is null
                   and f.expires_at > now()), '') as approvals,
              (select jsonb_object_agg(o.id, o.status) from orders o
                where o.user_id = c.user_id and o.placed_at > now() - interval '1 day') as orders
         from carts c where c.user_id = $1`,
      [userId],
    );
    return row!;
  };
  const report = async (before: Fingerprint, now: Fingerprint) => {
    if (now.cart !== before.cart) {
      send('cart', { cart: await s.carts.view(userId), group: await s.groups.current(userId) });
    }
    // A changed cart also takes back what was asked about the old one.
    if (now.approvals !== before.approvals || (now.approvals && now.cart !== before.cart)) {
      send('approvals', { approvals: await s.checkout.approvals(userId) });
    }
    for (const [id, status] of Object.entries(now.orders ?? {})) {
      if (before.orders?.[id] !== status) send('order', { order: await s.orders.get(userId, id) });
    }
  };
  const check = async (): Promise<void> => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const now = await look();
      if (last) await report(last, now);
      else send('ready', {}); // the page loads its state now, so later differences are all it needs
      last = now;
    } catch (error) {
      logError('live updates', error);
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      void check();
    }
  };

  const unsubscribe = s.bus.subscribe(userId, () => void check());
  const timer = setInterval(() => void check(), EVERY_MS);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(limit);
    unsubscribe();
  };
  const limit = setTimeout(() => {
    stop();
    end();
  }, MAX_MS);
  void check();
  return stop;
}
