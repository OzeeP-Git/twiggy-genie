import type { ReactNode } from 'react';
import { rupees, STEPS, type Option, type Order, type Part, type Preview, type VegType } from './api.ts';

const vegLabel: Record<VegType, string> = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' };
/** The square-and-dot mark every Indian food label carries. */
export const VegMark = ({ type }: { type: VegType }) => <span className={`vegmark ${type}`} role="img" aria-label={vegLabel[type]} title={vegLabel[type]} />;
export const Spice = ({ level }: { level: number }) => (level > 0 ? <span className="spice" title={`Spice ${level} of 5`}>Spice {level}/5</span> : null);

const icons = {
  send: 'M4 12h15M13 6l6 6-6 6', mic: 'M12 4a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3ZM6 11.500a6 6 0 0 0 12 0M12 17.500V21', sound: 'M4 10v4h3.500L12 18V6L7.500 10H4ZM15.500 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11',
  mute: 'M4 10v4h3.500L12 18V6L7.500 10H4ZM16 10l4 4M20 10l-4 4', chevron: 'M8 10l4 4 4-4', cart: 'M4 5h2l2 10h9l2-7H7M9.500 19.500h.01M16 19.500h.01', close: 'M6 6l12 12M18 6 6 18', copy: 'M9 9h10v10H9zM5 15V5h10', people: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.500 19a5.500 5.500 0 0 1 11 0M16 5.500a3 3 0 0 1 0 5.500M17 14a5 5 0 0 1 3.500 5',
};
export const Icon = ({ name }: { name: keyof typeof icons }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={icons[name]} /></svg>;

export const Notice = ({ children }: { children: ReactNode }) => <p className="notice" role="alert">{children}</p>;

/** The order slip. Reads like a restaurant bill, because that is the moment to check it. */
export function Slip({ preview, active, onAnswer }: { preview: Preview; active: boolean; onAnswer: (text: string) => void }) {
  return (
    <section className="slip" aria-label="Order preview">
      <header><strong>{preview.restaurant.name}</strong><span>about {preview.eta_minutes} min</span></header>
      <ul>
        {preview.items.map((i) => (
          <li key={i.dish_id + (i.guest_id ?? '')}>
            <VegMark type={i.veg_type} /><span className="grow">{i.name}{i.added_by && <em> for {i.added_by}</em>}</span>
            <span className="num">{i.quantity} × {rupees(i.price)}</span><span className="num amount">{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <div className="total"><span>Total, taxes and delivery included</span><strong className="num">{rupees(preview.total)}</strong></div>
      <p className="to">To {preview.deliver_to}</p>
      {preview.over_budget && <p className="warn">{rupees(preview.total - preview.budget!)} over your usual {rupees(preview.budget!)}</p>}
      {preview.requires_second_confirmation && <p className="warn">Above ₹2,000, so Genie will ask you twice</p>}
      {active && <div className="actions"><button className="primary" onClick={() => onAnswer('Yes, place it')}>Yes, place it</button><button onClick={() => onAnswer('Not now')}>Not now</button></div>}
    </section>
  );
}

export function Tracker({ order, onCancel }: { order: Order; onCancel?: () => void }) {
  const at = STEPS.findIndex(([s]) => s === order.status);
  const cancelled = order.status === 'CANCELLED';
  return (
    <section className="tracker" aria-label={`Order ${order.order_id}`}>
      <header><strong>{order.restaurant.name}</strong><span className="num">{rupees(order.total)}</span></header>
      <p className="muted">{order.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
      {cancelled ? <p className="warn">Cancelled</p> : (
        <ol aria-live="polite">
          {STEPS.map(([status, label], i) => {
            const event = order.timeline.find((e) => e.status === status);
            return <li key={status} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}><span>{label}</span>{event && <time className="num">{clock(event.at)}</time>}</li>;
          })}
        </ol>
      )}
      <footer><code>{order.order_id}</code>{onCancel && order.cancellable && <button className="link" onClick={onCancel}>Cancel order</button>}</footer>
    </section>
  );
}
export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

export function Options({ options, active, instead, onPick }: { options: Option[]; active: boolean; instead: boolean; onPick: (text: string) => void }) {
  return (
    <ul className="options" aria-label={instead ? 'Other choices' : 'Choices'}>
      {instead && <li className="muted">Or have one of these instead</li>}
      {options.map((o) => (
        <li key={o.dish_id}>
          <VegMark type={o.veg_type} />
          <div className="grow"><strong>{o.name}</strong><span className="muted">{o.restaurant_name}, {o.eta_minutes} min, rated {o.rating}</span></div>
          <span className="num amount">{rupees(o.price)}</span>
          {active && <button onClick={() => onPick(`Add ${o.name} from ${o.restaurant_name}`)} aria-label={`Choose ${o.name}`}>Choose</button>}
        </li>
      ))}
    </ul>
  );
}

const toolLabels: Record<string, string> = {
  search_restaurants: 'Searched restaurants', get_menu: 'Read the menu', add_to_cart: 'Added to cart', update_cart_item: 'Changed the cart', view_cart: 'Checked the cart',
  preview_order: 'Previewed the order', place_order: 'Placed the order', track_order: 'Checked the order', cancel_order: 'Cancelled the order', get_profile: 'Read your profile',
};
type ToolPart = Extract<Part, { type: 'tool' }>;
/** What Genie did, in plain words first, with the raw call one level down. */
export function Trace({ tools, running }: { tools: ToolPart[]; running: string | null }) {
  if (!tools.length && !running) return null;
  const refused = tools.filter((t) => !t.ok).length;
  return (
    <details className="trace">
      <summary>
        {running ? <span className="working">{toolLabels[running]?.replace(/^(\w+)ed\b/, '$1ing') ?? running}…</span>
          : <span>{tools.length} {tools.length === 1 ? 'step' : 'steps'}{refused > 0 && <b> {refused} refused</b>}</span>}
        <Icon name="chevron" />
      </summary>
      <ol>
        {tools.map((t, i) => (
          <li key={i} className={t.ok ? '' : 'refused'}>
            <span className="what">{t.ok ? toolLabels[t.name] : `${t.blocked_by ? 'Genie stopped' : 'Twiggy refused'} ${t.name}`}</span><span className="num muted">{t.ms} ms</span>
            <span className="summary">{t.summary}</span><code>{t.name}({Object.entries(t.args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')})</code>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function ProfileFields({ value, onChange }: { value: { diet: string; allergens: string[]; city: string; budget: string; address_line: string }; onChange: (v: any) => void }) {
  const set = (patch: object) => onChange({ ...value, ...patch });
  return (
    <>
      <fieldset><legend>I eat</legend><div className="segments">
        {[['veg', 'Veg'], ['jain', 'Jain'], ['eggetarian', 'Veg + egg'], ['nonveg', 'Non-veg']].map(([id, label]) => (
          <label key={id}><input type="radio" name="diet" checked={value.diet === id} onChange={() => set({ diet: id })} /><span>{label}</span></label>))}
      </div></fieldset>
      <fieldset><legend>I am allergic to</legend><div className="tags">
        {[['peanut', 'Peanuts'], ['tree_nut', 'Tree nuts'], ['dairy', 'Dairy'], ['gluten', 'Gluten'], ['soy', 'Soy'], ['egg', 'Egg'], ['shellfish', 'Shellfish']].map(([id, label]) => (
          <label key={id}><input type="checkbox" checked={value.allergens.includes(id!)} onChange={(e) => set({ allergens: e.target.checked ? [...value.allergens, id] : value.allergens.filter((a) => a !== id) })} /><span>{label}</span></label>))}
        {value.allergens.filter((a) => !['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'].includes(a)).map((a) => <label key={a}><input type="checkbox" checked onChange={() => set({ allergens: value.allergens.filter((x) => x !== a) })} /><span>{a}</span></label>)}
      </div></fieldset>
      <div className="row">
        <label className="field">City<select value={value.city} onChange={(e) => set({ city: e.target.value })}>{['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="field">Usual budget (₹)<input type="number" min="1" max="100000" inputMode="numeric" value={value.budget} placeholder="No limit" onChange={(e) => set({ budget: e.target.value })} /></label>
      </div>
      <label className="field">Delivery address<input value={value.address_line} maxLength={200} placeholder="Flat, street, area" autoComplete="street-address" onChange={(e) => set({ address_line: e.target.value })} /></label>
    </>
  );
}
