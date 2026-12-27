import { Component, useState, type ReactNode } from 'react';
import type { VegType } from '../api.ts';

const foodLabel: Record<VegType, string> = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' };
/** The square-and-dot mark every Indian food label carries. */
export const VegMark = ({ type }: { type: VegType }) => (
  <span className={`vegmark ${type}`} role="img" aria-label={foodLabel[type]} title={foodLabel[type]} />
);
export const Spice = ({ level }: { level: number }) =>
  level > 0 ? (
    <span className="spice">
      <Icon name="flame" />
      Spice {level}/5
    </span>
  ) : null;
export const Rating = ({ value }: { value: number }) => (
  <span className="rating num">
    <Icon name="star" />
    <span className="hidden">Rated </span>
    {value.toFixed(1)}
  </span>
);

const icons = {
  genie:
    'M12 20.500c-5 0-8.500-3-8.500-7.200S7 6 12 6s8.500 3 8.500 7.300c0 1.700-.6 3.200-1.600 4.400l.8 3.300-3.600-1.200c-1.200.5-2.600.7-4.100.7ZM12 2.500V6M8.800 13h.01M15.200 13h.01',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16.200 16.200 20.500 20.500',
  receipt:
    'M6 3.500v17l2-1.300 2 1.300 2-1.300 2 1.300 2-1.300 2 1.300v-17l-2 1.300-2-1.300-2 1.300-2-1.300-2 1.300-2-1.300ZM9 9.500h6M9 13.500h4',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.500 20.500a7.500 7.500 0 0 1 15 0',
  pin: 'M12 21s-6.500-5.700-6.500-11a6.500 6.500 0 0 1 13 0c0 5.300-6.500 11-6.500 11ZM12 12.300a2.300 2.300 0 1 0 0-4.600 2.300 2.300 0 0 0 0 4.600Z',
  clock: 'M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17ZM12 7.500V12l3 2',
  star: 'm12 4 2.500 5.100 5.600.8-4 4 .9 5.600L12 16.800l-5 2.700.9-5.600-4-4 5.600-.8Z',
  flame:
    'M12 21c3.600 0 6-2.400 6-5.800 0-4.200-4-5.700-4.500-11.200C9.500 6 6 10.500 6 15.200 6 18.600 8.400 21 12 21Z',
  plus: 'M12 5v14M5 12h14',
  send: 'M12 19V5M6 11l6-6 6 6',
  mic: 'M12 4a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3ZM6 11.500a6 6 0 0 0 12 0M12 17.500V21',
  sound: 'M4 10v4h3.500L12 18V6L7.500 10H4ZM15.500 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11',
  mute: 'M4 10v4h3.500L12 18V6L7.500 10H4ZM16 10l4 4M20 10l-4 4',
  chevron: 'M8 10l4 4 4-4',
  cart: 'M4 5h2l2 10h9l2-7H7M9.500 19.500h.01M16 19.500h.01',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  people:
    'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.500 19a5.500 5.500 0 0 1 11 0M16 5.500a3 3 0 0 1 0 5.500M17 14a5 5 0 0 1 3.500 5',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4',
  home: 'M4 11.500 12 5l8 6.500M6.500 10v9h11v-9',
  pot: 'M4 10h16M6 10v7a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-7M9 6.500c0-1 1-1 1-2M14 6.500c0-1 1-1 1-2',
  scooter:
    'M5.500 18.500a2 2 0 1 0 0-.01M17 18.500a2 2 0 1 0 0-.01M7.500 18.500H15c0-3 1-5 3-6l-2-7h-2.500M4 14h6l1.500 4M4.500 11h5',
};
export type IconName = keyof typeof icons;
export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={icons[name]} />
  </svg>
);

export const Brand = () => (
  <>
    <img src="/icon.svg" alt="" width="28" height="28" />
    Twiggy
  </>
);
export const Notice = ({ children }: { children: ReactNode }) => (
  <p className="notice" role="alert">
    {children}
  </p>
);
/** Keeps one part that cannot be drawn from taking the whole page with it. */
export class Boundary extends Component<{ children: ReactNode; instead: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    return this.state.broken ? this.props.instead : this.props.children;
  }
}
/** A full stop with something to look at, instead of a blank page. */
export const Empty = ({ title, art, children }: { title: string; art: ReactNode; children: ReactNode }) => (
  <div className="empty">
    {art}
    <strong>{title}</strong>
    <span>{children}</span>
  </div>
);
export const Total = ({ amount, children = 'Total' }: { amount: string; children?: ReactNode }) => (
  <div className="total">
    <span>{children}</span>
    <strong className="num">{amount}</strong>
  </div>
);

/** Runs something that can fail and keeps what went wrong for the page to show. */
export function useAttempt() {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = async (work: () => Promise<unknown>) => {
    setProblem(null);
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { problem, setProblem, busy, attempt };
}

/** Text to take somewhere else: an address, a command, a configuration. */
export function Copyable({ text, label, block = false }: { text: string; label: string; block?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className={`copyable ${block ? 'block' : ''}`}>
      {block ? (
        <pre tabIndex={0} aria-label={label}>
          {text}
        </pre>
      ) : (
        <input readOnly value={text} aria-label={label} onFocus={(e) => e.target.select()} />
      )}
      <button type="button" onClick={copy} aria-label={`Copy ${label}`}>
        <Icon name={copied ? 'check' : 'copy'} />
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

/** One choice out of a few, shown side by side. */
export function Choice<T extends string>(props: {
  name: string;
  legend: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
  quiet?: boolean;
}) {
  return (
    <fieldset>
      <legend className={props.quiet ? 'hidden' : undefined}>{props.legend}</legend>
      <div className={props.options.some(([, text]) => text.length > 16) ? 'segments tall' : 'segments'}>
        {props.options.map(([id, text]) => (
          <label key={id}>
            <input type="radio" name={props.name} checked={props.value === id} onChange={() => props.onChange(id)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
