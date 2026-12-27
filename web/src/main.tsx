import { lazy, StrictMode, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anek-devanagari';
import '@fontsource-variable/anek-latin';
import '@fontsource-variable/instrument-sans';
import './styles.css';
import { api, type Me } from './api.ts';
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
import { Boundary, Brand, Icon, type IconName } from './parts/ui.tsx';
import { go, Link, usePath } from './router.tsx';
import { startTheme } from './theme.ts';

// Most people come to order, so these two arrive only when someone opens them.
const Developers = lazy(() => import('./pages/Developers.tsx').then((page) => ({ default: page.Developers })));
const Results = lazy(() => import('./pages/Results.tsx').then((page) => ({ default: page.Results })));

const TABS: readonly [to: string, label: string, icon: IconName][] = [
  ['/', 'Genie', 'genie'],
  ['/browse', 'Browse', 'search'],
  ['/orders', 'Orders', 'receipt'],
  ['/profile', 'Profile', 'person'],
];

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
    const page = <Suspense>{path === '/results' ? <Results /> : <Developers />}</Suspense>;
    return me ? (
      <Shell path={path}>{page}</Shell>
    ) : (
      <>
        <header className="visitor">
          <Link to="/" className="brand" aria-label="Twiggy, home">
            <Brand />
          </Link>
          <Link to="/" className="button">
            Order food
          </Link>
        </header>
        {page}
      </>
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
  const count = waiting || (cart?.item_count ?? 0);
  return (
    <Shell
      path={path}
      docked={path !== '/orders' && path !== '/profile'}
      cart={
        <button
          className={`tab ${waiting ? 'waiting' : ''}`}
          onClick={() => cartDialog.current?.showModal()}
          aria-label={waiting ? 'An assistant is waiting for your yes' : `Open cart, ${count} items`}
        >
          <Icon name={waiting ? 'plug' : 'cart'} />
          {waiting ? 'Your yes' : 'Cart'}
          {count > 0 && <span className="badge num">{count}</span>}
        </button>
      }
    >
      {menu ? (
        <Menu id={menu} cart={cart} onCart={setCart} />
      ) : path === '/browse' ? (
        <Browse profile={me.profile} />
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
      {/* The same panel where it does not fit beside the page. A real dialog brings its own focus handling and closes on Escape. */}
      <dialog ref={cartDialog} aria-label="Your cart" closedby="any">
        <CartPanel live={live} onReview={review} onClose={() => cartDialog.current?.close()} />
      </dialog>
    </Shell>
  );
}

/** One navigation for every size: styles.css turns it into a bottom bar, a rail or a sidebar. docked keeps the cart open. */
function Shell(props: { path: string; cart?: ReactNode; docked?: boolean; children: ReactNode }) {
  const at = (to: string) => props.path === to || (to !== '/' && props.path.startsWith(`${to}/`));
  const tabs = TABS.map(([to, label, icon]) => (
    <li key={to}>
      <Link to={to} className="tab" aria-current={at(to) ? 'page' : undefined}>
        <Icon name={icon} />
        {label}
      </Link>
    </li>
  ));
  return (
    <div className="app">
      <nav className="nav" aria-label="Main">
        <Link to="/" className="brand" aria-label="Twiggy, home">
          <Brand />
        </Link>
        <ul>
          {tabs.slice(0, 2)}
          {props.cart && <li className="cart-tab">{props.cart}</li>}
          {tabs.slice(2)}
        </ul>
        <div className="more">
          <Link to="/developers">Use it in Claude or ChatGPT</Link>
          <Link to="/results">How well it works</Link>
        </div>
      </nav>
      <div className={props.docked ? 'stage docked' : 'stage'}>{props.children}</div>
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
