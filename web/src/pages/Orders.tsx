import { useState } from 'react';
import { api, clock, day, isOver, rupees, type ApiError, type Order } from '../api.ts';
import type { Live } from '../live.ts';
import { Split, Tracker } from '../parts/Tracker.tsx';
import { Empty, Icon, Notice, useAttempt } from '../parts/ui.tsx';
import { Food } from '../parts/food.tsx';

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
  const active = live.orders.filter((o) => !isOver(o));
  const over = live.orders.filter(isOver);
  return (
    <main className="page narrow">
      <h1>Your orders</h1>
      {problem && <Notice>{problem}</Notice>}
      {live.cart && live.orders.length === 0 && (
        <Empty title="No orders yet" art={<Food name="empty plate" size={88} />}>
          Ask Genie for something. You can follow it here until it is at your door.
        </Empty>
      )}
      {active.length > 0 && (
        <section>
          <h2>On its way</h2>
          {active.map((o) => (
            <article key={o.order_id} className="past">
              <Tracker order={o}>
                {o.cancellable && (
                  <button className="link" onClick={() => cancel(o)}>
                    Cancel order
                  </button>
                )}
              </Tracker>
              <Split items={o.items} host="You" />
            </article>
          ))}
        </section>
      )}
      {over.length > 0 && (
        <section>
          <h2>Earlier</h2>
          <ul className="done-orders">
            {over.map((o) => (
              <li key={o.order_id}>
                <Food name={o.items[0]?.name ?? ''} size={56} />
                <div className="grow">
                  <strong>{o.restaurant.name}</strong>
                  <span className="muted">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</span>
                </div>
                <span className="num price">{rupees(o.total)}</span>
                <div className="foot">
                  <span className="facts">
                    {o.status === 'DELIVERED' ? (
                      <span className="state">
                        <Icon name="check" />
                        Delivered
                      </span>
                    ) : (
                      <span className="state off">Cancelled</span>
                    )}
                    <span>
                      {day(o.placed_at)}, {clock(o.placed_at)}
                    </span>
                    {!['Twiggy', 'Genie'].includes(o.placed_via) && <span>Through {o.placed_via}</span>}
                  </span>
                  {replacing === o.order_id ? (
                    <button onClick={() => again(o, true)}>Empty my cart and order this again</button>
                  ) : (
                    <button onClick={() => again(o, false)}>Order again</button>
                  )}
                </div>
                <Split items={o.items} host="You" />
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
