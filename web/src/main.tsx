import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/instrument-sans';
import './styles.css';
import { api, rupees, type Cart, type Group, type Order, type Profile, type User } from './api.ts';
import { CartPanel } from './CartPanel.tsx';
import { Chat } from './Chat.tsx';
import { Auth, Browse, GroupPage, Orders, ProfilePage } from './pages.tsx';
import { Icon } from './ui.tsx';

const tabs = [['/', 'Genie'], ['/browse', 'Browse'], ['/orders', 'Orders'], ['/profile', 'Profile']] as const;

function App() {
  const [path, setPath] = useState(location.pathname);
  const [me, setMe] = useState<{ user: User; profile: Profile } | null | undefined>(undefined);
  const [cart, setCart] = useState<Cart | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [orders, setOrders] = useState<Record<string, Order>>({});
  const [cartOpen, setCartOpen] = useState(false);
  const [ask, setAsk] = useState<string | null>(null);
  const go = useCallback((to: string) => { history.pushState(null, '', to); setPath(to); scrollTo(0, 0); }, []);
  const load = useCallback(() => api('/api/me').then(setMe).catch(() => setMe(null)), []);
  const shared = /^\/g\/([\w-]+)$/.exec(path)?.[1];

  useEffect(() => { const back = () => setPath(location.pathname); addEventListener('popstate', back); return () => removeEventListener('popstate', back); }, []);
  useEffect(() => { if (!shared) void load(); }, [shared, load]);

  const userId = me?.user.id;
  useEffect(() => {
    if (!userId) return;
    const sync = () => {
      api('/api/cart').then((r) => { setCart(r.cart); setGroup(r.group); }).catch(() => {});
      api('/api/orders').then((r) => setOrders(Object.fromEntries(r.orders.map((o: Order) => [o.order_id, o])))).catch(() => {});
    };
    // Closed while the tab is hidden, so an idle tab costs the server nothing. Reopening syncs everything.
    let stream: EventSource | undefined;
    const connect = () => {
      stream?.close();
      if (document.hidden) return;
      stream = new EventSource('/api/events');
      stream.addEventListener('ready', sync); // also after every reconnect, so nothing is missed
      stream.addEventListener('cart', (e) => { const d = JSON.parse(e.data); setCart(d.cart); setGroup(d.group); });
      stream.addEventListener('order', (e) => { const { order } = JSON.parse(e.data); setOrders((all) => ({ ...all, [order.order_id]: order })); });
    };
    connect();
    document.addEventListener('visibilitychange', connect);
    return () => { document.removeEventListener('visibilitychange', connect); stream?.close(); };
  }, [userId]);

  if (shared) return <GroupPage code={shared} />;
  if (me === undefined) return null;
  if (me === null) return <Auth onDone={() => { go('/'); void load(); }} />;

  const recent = Object.values(orders).sort((a, b) => b.placed_at.localeCompare(a.placed_at));
  const page = tabs.some(([to]) => to === path) ? path : '/';
  return (
    <div className="app">
      <header className="top">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); go('/'); }}><img src="/icon.svg" alt="" />Twiggy</a>
        <nav aria-label="Main">{tabs.map(([to, label]) => <a key={to} href={to} aria-current={page === to ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go(to); }}>{label}</a>)}</nav>
        <button className="cartbutton" onClick={() => setCartOpen(true)} aria-label={`Open cart, ${cart?.item_count ?? 0} items`}><Icon name="cart" /><span className="num">{cart?.item_count ?? 0}</span><span className="num sum">{cart?.item_count ? rupees(cart.total) : ''}</span></button>
      </header>
      <div className="body">
        {page === '/' && <Chat name={me.user.name} orders={orders} onCart={setCart} ask={ask} onAsked={() => setAsk(null)} />}
        {page === '/browse' && <Browse onCart={setCart} />}
        {page === '/orders' && <Orders live={orders} />}
        {page === '/profile' && <ProfilePage key={me.user.id} user={me.user} profile={me.profile} onSaved={(profile) => setMe({ ...me, profile })} onLogout={() => { setMe(null); setCart(null); setOrders({}); go('/'); }} />}
        <div className={`drawer ${cartOpen ? 'open' : ''}`} onClick={(e) => { if (e.target === e.currentTarget) setCartOpen(false); }}>
          <CartPanel cart={cart} group={group} orders={recent} onCart={setCart} onGroup={setGroup} onClose={() => setCartOpen(false)} onReview={() => { setCartOpen(false); go('/'); setAsk('Show my cart'); }} />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
