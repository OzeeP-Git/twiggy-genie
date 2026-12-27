import { renderSVG } from 'uqr';
import { api, isOver, rupees, type CartLine } from '../api.ts';
import type { Live } from '../live.ts';
import { ApprovalCard } from './Approvals.tsx';
import { Food } from './food.tsx';
import { Split, Tracker } from './Tracker.tsx';
import { Copyable, Empty, Icon, Notice, Total, useAttempt } from './ui.tsx';

export function CartPanel(props: { live: Live; onReview: () => void; onClose?: () => void }) {
  const { cart, setCart, group, setGroup, orders, approvals, setApprovals } = props.live;
  const { problem, attempt } = useAttempt();
  const change = (line: CartLine, quantity: number) =>
    attempt(async () => {
      const body = { quantity, guest_id: line.guest_id ?? undefined };
      setCart((await api(`/api/cart/items/${line.dish_id}`, { method: 'PATCH', body })).cart);
    });
  const active = orders.filter((o) => !isOver(o));
  return (
    // Beside the page it scrolls by itself, so the keyboard must be able to reach it.
    <div className="cart" tabIndex={props.onClose ? undefined : 0}>
      <header>
        <h2>Your cart</h2>
        {props.onClose && (
          <button className="round" onClick={props.onClose} aria-label="Close cart">
            <Icon name="close" />
          </button>
        )}
      </header>
      {approvals.map((a) => (
        <ApprovalCard
          key={a.confirmation_id}
          approval={a}
          onDone={() => setApprovals((all) => all.filter((x) => x.confirmation_id !== a.confirmation_id))}
        />
      ))}
      {cart?.items.length === 0 && approvals.length === 0 && active.length > 0 && (
        <p className="muted">Empty again. Your order is on its way.</p>
      )}
      {cart?.items.length === 0 && approvals.length === 0 && active.length === 0 && (
        <Empty title="Nothing on the table yet" art={<Food name="empty plate" size={88} />}>
          Ask Genie or pick a dish. It shows up here straight away.
        </Empty>
      )}
      {cart && cart.items.length > 0 && approvals.length === 0 && (
        <>
          <p className="from">
            <strong>{cart.restaurant!.name}</strong>
            {cart.eta_minutes && <span className="muted">Arrives in about {cart.eta_minutes} min</span>}
          </p>
          <ul className="lines">
            {cart.items.map((i) => (
              <li key={i.dish_id + (i.guest_id ?? '')}>
                <Food name={i.name} size={46} />
                <div className="grow">
                  <span>{i.name}</span>
                  <span className="muted num">
                    {rupees(i.line_total)}
                    {i.added_by && `, from ${i.added_by}`}
                  </span>
                </div>
                <div className="stepper">
                  <button onClick={() => change(i, i.quantity - 1)} aria-label={`One less ${i.name}`}>
                    −
                  </button>
                  <span className="num" aria-live="polite">
                    {i.quantity}
                  </span>
                  <button onClick={() => change(i, i.quantity + 1)} aria-label={`One more ${i.name}`}>
                    +
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {cart.problems.map((p) => (
            <Notice key={p.message}>{p.message}</Notice>
          ))}
          <Total amount={rupees(cart.total)} />
          <Split items={cart.items} host="You" />
          {cart.usual_budget && (
            <div className={`budget ${cart.over_budget ? 'over' : ''}`}>
              <div className="bar">
                <i style={{ width: `${Math.min(100, (cart.total / cart.usual_budget) * 100)}%` }} />
              </div>
              <span>
                {cart.over_budget
                  ? `${rupees(cart.total - cart.usual_budget)} over your usual ${rupees(cart.usual_budget)}`
                  : `${rupees(cart.usual_budget - cart.total)} left of your usual ${rupees(cart.usual_budget)}`}
              </span>
            </div>
          )}
          <button className="primary wide" onClick={props.onReview} disabled={cart.problems.length > 0}>
            Review order
          </button>
          {!group && (
            <button
              className="wide"
              onClick={() => attempt(async () => setGroup(await api('/api/group', { method: 'POST' })))}
            >
              <Icon name="people" />
              Order with friends
            </button>
          )}
        </>
      )}
      {group && (
        <GroupInvite
          code={group.code}
          restaurant={group.restaurant_name}
          onClose={() =>
            attempt(async () => {
              await api('/api/group', { method: 'DELETE' });
              setGroup(null);
            })
          }
        />
      )}
      {problem && <Notice>{problem}</Notice>}
      {active.map((o) => (
        <Tracker key={o.order_id} order={o}>
          {o.cancellable && (
            <button
              className="link"
              onClick={() => attempt(() => api(`/api/orders/${o.order_id}/cancel`, { method: 'POST' }))}
            >
              Cancel order
            </button>
          )}
        </Tracker>
      ))}
    </div>
  );
}

function GroupInvite(props: { code: string; restaurant: string; onClose: () => void }) {
  const link = `${location.origin}/g/${props.code}`;
  return (
    <section className="group">
      <strong>Your friends can add dishes</strong>
      <p className="muted">From {props.restaurant}, with this link or code. Only you can place the order.</p>
      <div className="invite">
        {/* Made here from our own link, so there is nothing foreign in this markup. */}
        <div
          className="qr"
          role="img"
          aria-label="QR code of the link"
          dangerouslySetInnerHTML={{ __html: renderSVG(link, { border: 1 }) }}
        />
        <Copyable text={link} label="group order link" />
      </div>
      <button className="link" onClick={props.onClose}>
        Close to friends
      </button>
    </section>
  );
}
