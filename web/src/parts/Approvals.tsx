import { api, rupees, type Approval, type Order } from '../api.ts';
import { Slip } from './Slip.tsx';
import { Notice, useAttempt } from './ui.tsx';

/** An order that Claude, ChatGPT or another assistant wants to place. Nothing happens until this person decides. */
export function ApprovalCard({ approval, onDone }: { approval: Approval; onDone: (order: Order | null) => void }) {
  const { problem, busy, attempt } = useAttempt();
  const answer = (approve: boolean) =>
    attempt(async () => {
      const { order } = await api(`/api/approvals/${approval.confirmation_id}`, { body: { approve } });
      onDone(order);
    });
  return (
    <section className="approval">
      <h2>{approval.assistant} wants to order this for you</h2>
      <Slip bill={approval}>
        {problem && <Notice>{problem}</Notice>}
        <div className="actions">
          <button className="primary" disabled={busy} onClick={() => answer(true)}>
            Order for {rupees(approval.total)}
          </button>
          <button disabled={busy} onClick={() => answer(false)}>
            Decline
          </button>
        </div>
      </Slip>
    </section>
  );
}
