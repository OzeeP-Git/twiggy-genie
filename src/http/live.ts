import type { Services } from '../services/index.ts';

const EVERY_MS = 1500;
/** Under the 300 second limit of a Vercel function. The browser reconnects by itself and gets a full sync. */
const MAX_MS = 240_000;

/**
 * Live updates for one user. The database is the source of truth, not this process: a friend's dish, another
 * assistant's edit or a status change may be handled by a different instance. So we compare a small fingerprint
 * every 1.5 seconds, and at once when something happens in this process.
 */
export function watchUser(s: Services, userId: string, send: (event: string, data: unknown) => void, end: () => void): () => void {
  let cartKey = '', statuses = new Map<string, string>(), first = true, running = false, again = false, stopped = false;

  const check = async (): Promise<void> => {
    if (stopped) return;
    if (running) { again = true; return; }
    running = true;
    try {
      await s.orders.advanceDue(userId);
      const [row] = await s.db.query<{ cart: string; orders: Record<string, string> | null }>(
        `select c.version || ':' || coalesce((select g.code from group_orders g where g.host_user_id = c.user_id and g.closed_at is null and g.expires_at > now()), '') as cart,
                (select jsonb_object_agg(o.id, o.status) from orders o where o.user_id = c.user_id and o.placed_at > now() - interval '1 day') as orders
           from carts c where c.user_id = $1`, [userId]);
      const now = new Map(Object.entries(row?.orders ?? {}));
      if (first) send('ready', {}); // the page loads its state now, so later differences are all it needs
      else {
        if (row!.cart !== cartKey) send('cart', { cart: await s.carts.view(userId), group: await s.groups.current(userId) });
        for (const [id, status] of now) if (statuses.get(id) !== status) send('order', { order: await s.orders.get(userId, id) });
      }
      cartKey = row!.cart; statuses = now; first = false;
    } catch (error) { console.error('live updates:', (error as Error).message); } finally { running = false; }
    if (again) { again = false; void check(); }
  };

  const unsubscribe = s.bus.subscribe(userId, () => void check());
  const timer = setInterval(() => void check(), EVERY_MS);
  const stop = () => { stopped = true; clearInterval(timer); clearTimeout(limit); unsubscribe(); };
  const limit = setTimeout(() => { stop(); end(); }, MAX_MS);
  void check();
  return stop;
}
