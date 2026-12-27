import type { CSSProperties, ReactNode } from 'react';
import { clock, rupees, STEPS, type Order } from '../api.ts';
import { Icon } from './ui.tsx';

/** How far along the road the rider is, from the kitchen (0) to the door (1). */
const ROAD: Record<string, number> = { PLACED: 0, ACCEPTED: 0, PREPARING: 0, OUT_FOR_DELIVERY: 0.86, DELIVERED: 1 };

export function Tracker({ order, children }: { order: Order; children?: ReactNode }) {
  const at = STEPS.findIndex(([s]) => s === order.status);
  const cancelled = order.status === 'CANCELLED';
  const road = { '--at': ROAD[order.status] ?? 0 } as CSSProperties;
  return (
    <section className="tracker" role="group" aria-label={`Order ${order.order_id}`}>
      <header>
        <strong>{order.restaurant.name}</strong>
        <span className="num price">{rupees(order.total)}</span>
      </header>
      <p className="muted">{order.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
      {cancelled ? (
        <p className="warn">Cancelled</p>
      ) : (
        <>
          <div className={`road ${order.status.toLowerCase()}`} style={road} aria-hidden="true">
            <Icon name="pot" />
            <i />
            <span>
              <Icon name="scooter" />
            </span>
            <Icon name="home" />
          </div>
          <ol aria-live="polite">
            {STEPS.map(([status, text], i) => {
              const event = order.timeline.find((e) => e.status === status);
              return (
                <li
                  key={status}
                  className={i < at ? 'done' : i === at ? 'now' : ''}
                  aria-current={i === at ? 'step' : undefined}
                >
                  <span>{text}</span>
                  {event && <time className="num">{clock(event.at)}</time>}
                </li>
              );
            })}
          </ol>
        </>
      )}
      <footer>
        <span className="muted">
          <code>{order.order_id}</code>
          {!['Twiggy', 'Genie'].includes(order.placed_via) && ` through ${order.placed_via}`}
        </span>
        {children}
      </footer>
    </section>
  );
}

/** Who owes what in an order that friends shared. */
export function Split({ items, host }: { items: Order['items']; host: string }) {
  const shares = new Map<string, number>();
  for (const i of items) {
    const name = i.added_by ?? host;
    shares.set(name, (shares.get(name) ?? 0) + i.price * i.quantity);
  }
  if (shares.size < 2) return null;
  return (
    <ul className="split" aria-label="Each person's share">
      {[...shares].map(([name, amount]) => (
        <li key={name}>
          <span>{name}</span>
          <span className="num price">{rupees(amount)}</span>
        </li>
      ))}
    </ul>
  );
}
