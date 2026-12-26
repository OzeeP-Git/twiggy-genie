import { useEffect, useState } from 'react';
import { api, type Approval, type Me, type Order } from '../api.ts';
import type { Live } from '../live.ts';
import { ApprovalCard } from '../parts/Approvals.tsx';
import { Tracker } from '../parts/Tracker.tsx';
import { Brand } from '../parts/ui.tsx';
import { Link } from '../router.tsx';
import { Auth } from './Auth.tsx';

/** Opened from another assistant when this person wants the last word on orders. */
export function Approve(props: { id: string; me: Me | null; live: Live; onSignIn: () => void }) {
  const [approval, setApproval] = useState<Approval | null | undefined>(undefined);
  const [outcome, setOutcome] = useState<{ order: Order | null } | null>(null);
  const signedIn = props.me !== null;
  useEffect(() => {
    if (!signedIn) return;
    const find = (all: Approval[]) => setApproval(all.find((a) => a.confirmation_id === props.id) ?? null);
    api('/api/approvals').then(
      (r) => find(r.approvals),
      () => setApproval(null),
    );
  }, [props.id, signedIn]);

  if (!props.me) {
    return (
      <Auth
        onDone={props.onSignIn}
        reason={
          <>
            <h1>An assistant is waiting for your yes</h1>
            <p>Log in to see what it wants to order.</p>
          </>
        }
      />
    );
  }
  const order = outcome?.order;
  return (
    <main className="sheet">
      <p className="brand">
        <Brand />
      </p>
      {order ? (
        <>
          <h1>Ordered</h1>
          <p>{order.placed_via} will see it too.</p>
          <Tracker order={props.live.byId[order.order_id] ?? order} />
        </>
      ) : outcome ? (
        <>
          <h1>Declined</h1>
          <p>Nothing was ordered.</p>
        </>
      ) : approval ? (
        <ApprovalCard approval={approval} onDone={(placed) => setOutcome({ order: placed })} />
      ) : (
        approval === null && (
          <>
            <h1>Nothing is waiting for you</h1>
            <p>This request was already answered, has expired, or the cart changed since.</p>
          </>
        )
      )}
      <Link to="/">Open Twiggy</Link>
    </main>
  );
}
