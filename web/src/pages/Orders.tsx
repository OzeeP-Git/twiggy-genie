import { useState } from 'react';
import { api, clock, day, isOver, type ApiError, type Order } from '../api.ts';
import type { Live } from '../live.ts';
import { Split, Tracker } from '../parts/Tracker.tsx';
import { Notice, useAttempt } from '../parts/ui.tsx';

export function Orders({ live, onReorder }: { live: Live; onReorder: () => void }) {
  const { problem, attempt } = useAttempt();
  /** The past order that would push something else out of the cart. */
  const [replacing, setReplacing] = useState<string | null>(null);
  const cancel = (o: Order) => attempt(() => api(`/api/orders/${o.order_id}/cancel`, { method: 'POST' }));
  const again = (o: Order, replace_cart: boolean) =>
    attempt(async () => {
      try {
        live.setCart((await api(`/api/orders/${o.order_id}/again`, { body: { replace_cart } })).cart);
        onReorder();
      } catch (error) {
        if ((error as ApiError).code !== 'CART_RESTAURANT_CONFLICT') throw error;
        setReplacing(o.order_id);
      }
    });
  return (
    <main className="page narrow">
      <h1>Your orders</h1>
      {problem && <Notice>{problem}</Notice>}
      {live.cart && live.orders.length === 0 && (
        <p className="empty">No orders yet. Ask Genie for something and it will show up here.</p>
      )}
      {live.orders.map((o) => (
        <article key={o.order_id} className="past">
          <h2 className="muted">
            {day(o.placed_at)}, {clock(o.placed_at)}
          </h2>
          <Tracker order={o}>
            {o.cancellable && (
              <button className="link" onClick={() => cancel(o)}>
                Cancel order
              </button>
            )}
            {isOver(o) &&
              (replacing === o.order_id ? (
                <button className="link" onClick={() => again(o, true)}>
                  Empty my cart and order this again
                </button>
              ) : (
                <button className="link" onClick={() => again(o, false)}>
                  Order again
                </button>
              ))}
          </Tracker>
          <Split items={o.items} host="You" />
        </article>
      ))}
    </main>
  );
}
