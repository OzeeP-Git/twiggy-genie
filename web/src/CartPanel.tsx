import { useState } from 'react';
import { api, rupees, type Cart, type CartLine, type Group, type Order } from './api.ts';
import { Icon, Notice, Tracker, VegMark } from './ui.tsx';

export function CartPanel({ cart, group, orders, onCart, onGroup, onReview, onClose }: {
  cart: Cart | null; group: Group | null; orders: Order[]; onCart: (c: Cart) => void; onGroup: (g: Group | null) => void; onReview: () => void; onClose: () => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const attempt = async (work: () => Promise<void>) => { setProblem(null); try { await work(); } catch (e) { setProblem((e as Error).message); } };
  const change = (line: CartLine, quantity: number) => attempt(async () => onCart((await api(`/api/cart/items/${line.dish_id}`, { method: 'PATCH', body: { quantity, guest_id: line.guest_id ?? undefined } })).cart));
  const link = group ? `${location.origin}/g/${group.code}` : '';
  const active = orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));

  return (
    <aside className="cart" aria-label="Your cart">
      <header><h2>Your cart</h2><button className="round close" onClick={onClose} aria-label="Close cart"><Icon name="close" /></button></header>
      {!cart ? <p className="muted">Loading…</p> : cart.items.length === 0 ? <p className="muted empty">Nothing here yet. Whatever Genie or your friends add shows up straight away.</p> : (
        <>
          <p className="from">From <strong>{cart.restaurant!.name}</strong>{cart.eta_minutes && <>, about {cart.eta_minutes} min</>}</p>
          <ul className="lines">
            {cart.items.map((i) => (
              <li key={i.dish_id + (i.guest_id ?? '')}>
                <VegMark type={i.veg_type} />
                <div className="grow"><span>{i.name}</span>{i.added_by && <span className="muted">Added by {i.added_by}</span>}</div>
                <div className="stepper"><button onClick={() => change(i, i.quantity - 1)} aria-label={`One less ${i.name}`}>−</button><span className="num" aria-live="polite">{i.quantity}</span><button onClick={() => change(i, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button></div>
                <span className="num amount">{rupees(i.line_total)}</span>
              </li>
            ))}
          </ul>
          {cart.problems.map((p) => <Notice key={p.message}>{p.message}</Notice>)}
          <div className="total"><span>Total</span><strong className="num">{rupees(cart.total)}</strong></div>
          {cart.budget && (
            <div className={`budget ${cart.over_budget ? 'over' : ''}`}>
              <div className="bar"><i style={{ width: `${Math.min(100, (cart.total / cart.budget) * 100)}%` }} /></div>
              <span>{cart.over_budget ? `${rupees(cart.total - cart.budget)} over your ${rupees(cart.budget)} budget` : `${rupees(cart.budget - cart.total)} left of ${rupees(cart.budget)}`}</span>
            </div>
          )}
          <button className="primary wide" onClick={onReview} disabled={cart.problems.length > 0}>Review order</button>
          {!group && <button className="wide" onClick={() => attempt(async () => onGroup(await api('/api/group', { method: 'POST' })))}><Icon name="people" />Order with friends</button>}
        </>
      )}
      {group && (
        <section className="group">
          <strong>Group order is open</strong>
          <p className="muted">Anyone with this link can add dishes from {group.restaurant_name}. Only you can place the order.</p>
          <div className="copy"><input readOnly value={link} aria-label="Group order link" onFocus={(e) => e.target.select()} /><button onClick={() => attempt(async () => { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1800); })}><Icon name="copy" />{copied ? 'Copied' : 'Copy'}</button></div>
          <button className="link" onClick={() => attempt(async () => { await api('/api/group', { method: 'DELETE' }); onGroup(null); })}>Close to friends</button>
        </section>
      )}
      {problem && <Notice>{problem}</Notice>}
      {active.map((o) => <Tracker key={o.order_id} order={o} onCancel={() => attempt(async () => { await api(`/api/orders/${o.order_id}/cancel`, { method: 'POST' }); })} />)}
    </aside>
  );
}
