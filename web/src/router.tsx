import { useSyncExternalStore, type AnchorHTMLAttributes } from 'react';

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
addEventListener('popstate', changed);

export function go(to: string) {
  history.pushState(null, '', to);
  scrollTo(0, 0);
  changed();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname);

/** An ordinary link that changes the page without loading it again. New-tab clicks stay ordinary. */
export const Link = ({ to, children, ...props }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
  <a
    {...props}
    href={to}
    onClick={(e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      go(to);
    }}
  >
    {children}
  </a>
);
