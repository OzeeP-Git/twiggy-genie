import { useEffect, useMemo, useState } from 'react';
import { api, SILENT_MS, type Approval, type Cart, type Group, type Order } from './api.ts';

/** The cart, orders and waiting approvals of the signed-in person, kept current by the server's event stream. */
export function useLive(userId: string | undefined) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [byId, setOrders] = useState<Record<string, Order>>({});
  const [approvals, setApprovals] = useState<Approval[]>([]);

  useEffect(() => {
    if (!userId) return;
    const ignore = () => {}; // the next event or reconnect brings it again
    const sync = () => {
      api('/api/cart').then((r) => (setCart(r.cart), setGroup(r.group)), ignore);
      api('/api/orders').then((r) => {
        setOrders(Object.fromEntries(r.orders.map((o: Order) => [o.order_id, o])));
      }, ignore);
      api('/api/approvals').then((r) => setApprovals(r.approvals), ignore);
    };
    // A connection that dies without a word looks open for minutes. So one that goes quiet is replaced.
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      clearTimeout(quiet);
      quiet = setTimeout(connect, SILENT_MS);
    };
    const on = (stream: EventSource, name: string, use: (data: any) => void) =>
      stream.addEventListener(name, (e) => {
        heard();
        use(JSON.parse((e as MessageEvent).data));
      });
    // Closed while the tab is hidden, so an idle tab costs the server nothing. Coming back syncs everything.
    let stream: EventSource | undefined;
    const connect = () => {
      stream?.close();
      clearTimeout(quiet);
      if (document.hidden) return;
      heard();
      stream = new EventSource('/api/events');
      on(stream, 'alive', ignore);
      on(stream, 'ready', sync); // also after every reconnect, so nothing is missed
      on(stream, 'cart', (d) => (setCart(d.cart), setGroup(d.group)));
      on(stream, 'approvals', (d) => setApprovals(d.approvals));
      on(stream, 'order', ({ order }) => setOrders((all) => ({ ...all, [order.order_id]: order })));
    };
    connect();
    document.addEventListener('visibilitychange', connect);
    return () => {
      document.removeEventListener('visibilitychange', connect);
      clearTimeout(quiet);
      stream?.close();
      setCart(null);
      setGroup(null);
      setOrders({});
      setApprovals([]);
    };
  }, [userId]);

  const orders = useMemo(() => Object.values(byId).sort((a, b) => b.placed_at.localeCompare(a.placed_at)), [byId]);
  return { cart, setCart, group, setGroup, byId, orders, approvals, setApprovals };
}
export type Live = ReturnType<typeof useLive>;
