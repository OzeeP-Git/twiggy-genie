import { lazy, StrictMode, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/instrument-sans';
import './styles.css';
import { api, rupees, type Me } from './api.ts';
import { useLive } from './live.ts';
import { Approve } from './pages/Approve.tsx';
import { Auth } from './pages/Auth.tsx';
import { Authorize } from './pages/Authorize.tsx';
import { Browse, Menu } from './pages/Browse.tsx';
import { Chat } from './pages/Chat.tsx';
import { GroupPage } from './pages/Group.tsx';
import { Orders } from './pages/Orders.tsx';
import { ProfilePage } from './pages/Profile.tsx';
import { CartPanel } from './parts/CartPanel.tsx';
import { Boundary, Brand, Icon } from './parts/ui.tsx';
import { go, Link, usePath } from './router.tsx';
import { startTheme } from './theme.ts';

// Most people come to order, so these two arrive only when someone opens them.
const Developers = lazy(() => import('./pages/Developers.tsx').then((page) => ({ default: page.Developers })));
const Results = lazy(() => import('./pages/Results.tsx').then((page) => ({ default: page.Results })));

const TABS = [
  ['/', 'Genie'],
  ['/browse', 'Browse'],
  ['/orders', 'Orders'],
  ['/profile', 'Profile'],
] as const;

function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [ask, setAsk] = useState<string | null>(null);
  const cartDialog = useRef<HTMLDialogElement>(null);
  const live = useLive(me?.user.id);
  const refresh = useCallback(() => api<Me>('/api/me').then(setMe, () => setMe(null)), []);
  useEffect(() => void refresh(), [refresh]);

  const review = () => {
    cartDialog.current?.close();
    setAsk('Show my cart');
    go('/');
  };

  // Pages that anyone may open.
  const shared = /^\/g\/([\w-]+)$/.exec(path)?.[1];
  if (shared) return <GroupPage code={shared} />;
  if (path === '/developers' || path === '/results') {
    return (
      <Shell path={path} tabs={me ? TABS : [['/', 'Order food']]}>
        <Suspense>{path === '/results' ? <Results /> : <Developers />}</Suspense>
      </Shell>
    );
  }
  if (me === undefined) return null;
  if (path === '/authorize') return <Authorize me={me} onMe={setMe} onSignIn={refresh} />;
  const approval = /^\/approve\/([\w-]+)$/.exec(path)?.[1];
  if (approval) return <Approve id={approval} me={me} live={live} onSignIn={refresh} />;
  if (me === null) return <Auth onDone={() => void refresh().then(() => go('/'))} />;

  const { cart, setCart, byId, approvals } = live;
  const menu = /^\/browse\/(R\d+)$/.exec(path)?.[1];
  const waiting = approvals.length;
  return (
    <Shell
      path={path}
      tabs={TABS}
      extra={
        <button
          className={`cartbutton ${waiting ? 'waiting' : ''}`}
          onClick={() => cartDialog.current?.showModal()}
          aria-label={waiting ? 'An assistant is waiting for your yes' : `Open cart, ${cart?.item_count ?? 0} items`}
        >
          <Icon name={waiting ? 'plug' : 'cart'} />
          <span className="num">{waiting || (cart?.item_count ?? 0)}</span>
          {!waiting && cart && cart.item_count > 0 && <span className="num sum">{rupees(cart.total)}</span>}
        </button>
      }
    >
      <div className="body">
        {menu ? (
          <Menu id={menu} onCart={setCart} />
        ) : path === '/browse' ? (
          <Browse />
        ) : path === '/orders' ? (
          <Orders live={live} onReorder={review} />
        ) : path === '/profile' ? (
          <ProfilePage
            key={me.user.id}
            me={me}
            onMe={setMe}
            onLeave={() => {
              setMe(null);
              go('/');
            }}
          />
        ) : (
          <Chat name={me.user.name} orders={byId} cart={cart} onCart={setCart} ask={ask} onAsked={() => setAsk(null)} />
        )}
        <aside aria-label="Your cart">
          <CartPanel live={live} onReview={review} />
        </aside>
        {/* The same panel on small screens. A real dialog brings its own focus handling and closes on Escape. */}
        <dialog ref={cartDialog} aria-label="Your cart" closedby="any">
          <CartPanel live={live} onReview={review} onClose={() => cartDialog.current?.close()} />
        </dialog>
      </div>
    </Shell>
  );
}

function Shell(props: {
  path: string;
  tabs: readonly (readonly [to: string, label: string])[];
  extra?: ReactNode;
  children: ReactNode;
}) {
  const at = (to: string) => props.path === to || (to !== '/' && props.path.startsWith(`${to}/`));
  return (
    <div className="app">
      <header className="top">
        <Link to="/" className="brand" aria-label="Twiggy, home">
          <Brand />
        </Link>
        <nav aria-label="Main">
          {props.tabs.map(([to, label]) => (
            <Link key={to} to={to} aria-current={at(to) ? 'page' : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        {props.extra}
      </header>
      {props.children}
    </div>
  );
}

const Broken = () => (
  <main className="sheet">
    <h1>Something went wrong on this page</h1>
    <p>Your cart and orders are safe.</p>
    <button className="primary" onClick={() => location.assign('/')}>
      Open Twiggy again
    </button>
  </main>
);

startTheme();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Boundary instead={<Broken />}>
      <App />
    </Boundary>
  </StrictMode>,
);
