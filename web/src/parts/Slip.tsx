import type { ReactNode } from 'react';
import { rupees, type Bill, type Preview } from '../api.ts';
import { Food } from './food.tsx';
import { Icon, Total, VegMark } from './ui.tsx';

/** The order slip. Reads like a restaurant bill, because that is the moment to check it. */
export function Slip({ bill, children }: { bill: Bill; children?: ReactNode }) {
  return (
    <section className="slip" role="group" aria-label={`Bill from ${bill.restaurant.name}`}>
      <header>
        <strong>{bill.restaurant.name}</strong>
        <span className="num">about {bill.eta_minutes} min</span>
      </header>
      <ul className="bill">
        {bill.items.map((i) => (
          <li key={i.dish_id + (i.guest_id ?? '')}>
            <Food name={i.name} size={36} />
            <VegMark type={i.veg_type} />
            <span className="grow">
              {i.name}
              {i.added_by && <em> for {i.added_by}</em>}
            </span>
            <span className="num times">× {i.quantity}</span>
            <span className="num amount">{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <Total amount={rupees(bill.total)}>Total, taxes and delivery included</Total>
      <ul className="checks" aria-label="Checked by Twiggy">
        {bill.checks.map((check) => (
          <li key={check}>
            <Icon name="check" />
            {check}
          </li>
        ))}
      </ul>
      <p className="muted">To {bill.deliver_to}</p>
      {children}
    </section>
  );
}

/** What the person should know before saying yes. The server writes some of these for assistants, so only ours are shown. */
export function Cautions({ preview: p }: { preview: Preview }) {
  const cautions = [
    ...(p.over_budget ? [`${rupees(p.total - p.usual_budget!)} over your usual ${rupees(p.usual_budget!)}`] : []),
    ...(p.requires_second_confirmation ? ['Above ₹2,000, so you will be asked twice'] : []),
    ...p.warnings
      .filter((w) => /^(Restaurants do not label|This meal is for)/.test(w))
      .map((w) => w.replace('The user should', 'Please')),
  ];
  return cautions.map((text) => (
    <p key={text} className="warn">
      {text}
    </p>
  ));
}
