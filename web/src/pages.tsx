import { useEffect, useState, type FormEvent } from 'react';
import { api, rupees, STEPS, type Cart, type Order, type Profile, type User, type VegType } from './api.ts';
import { clock, Icon, Notice, ProfileFields, Spice, Tracker, VegMark } from './ui.tsx';

const blank = { diet: 'veg', allergens: [] as string[], city: 'Bengaluru', budget: '500', address_line: '' };
const toBody = (v: typeof blank) => ({ ...v, budget: v.budget ? Number(v.budget) : null, address_line: v.address_line || undefined });

export function Auth({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [profile, setProfile] = useState(blank);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => { setBusy(true); setProblem(null); try { await work(); onDone(); } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); } };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { email, password, name } = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void run(() => api(`/api/auth/${mode}`, { body: mode === 'signup' ? { email, password, name, ...toBody(profile) } : { email, password } }));
  };
  return (
    <div className="auth">
      <section className="pitch">
        <p className="brand"><img src="/icon.svg" alt="" />Twiggy</p>
        <h1>Ask for dinner. Get exactly that.</h1>
        <p>Genie orders from 120 kitchens in six cities. It knows what you eat, what you must avoid and what you want to spend, and it never orders before you say yes.</p>
        <button onClick={() => run(() => api('/api/auth/demo', { method: 'POST' }))} disabled={busy}>Try it without an account</button>
      </section>
      <form onSubmit={submit}>
        <div className="segments" role="group" aria-label="Account">
          <label><input type="radio" name="mode" checked={mode === 'signup'} onChange={() => setMode('signup')} /><span>Sign up</span></label>
          <label><input type="radio" name="mode" checked={mode === 'login'} onChange={() => setMode('login')} /><span>Log in</span></label>
        </div>
        {mode === 'signup' && <label className="field">Name<input name="name" required maxLength={80} autoComplete="name" /></label>}
        <label className="field">Email<input name="email" type="email" required autoComplete="email" /></label>
        <label className="field">Password<input name="password" type="password" required minLength={mode === 'signup' ? 8 : 1} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />{mode === 'signup' && <small>At least 8 characters</small>}</label>
        {mode === 'signup' && <ProfileFields value={profile} onChange={setProfile} />}
        {problem && <Notice>{problem}</Notice>}
        <button className="primary wide" disabled={busy}>{mode === 'signup' ? 'Create account' : 'Log in'}</button>
      </form>
    </div>
  );
}

interface Found { restaurant_id: string; name: string; cuisine: string; rating: number; eta_minutes: number; distance_km: number; is_open: boolean; description: string; open_hours: string }
interface Dish { dish_id: string; name: string; veg_type: VegType; spice_level: number; allergens: string[]; price: number; rating: number; eta_minutes: number; can_order: boolean; blocked_reasons: string[] }
export function Browse({ onCart }: { onCart: (c: Cart) => void }) {
  const [filters, setFilters] = useState({ query: '', cuisine: '', max_price: '', max_eta_minutes: '', min_rating: '', veg_only: false, include_closed: true });
  const [result, setResult] = useState<{ restaurants: Found[]; message: string } | null>(null);
  const [menu, setMenu] = useState<{ restaurant: Found; dishes: Dish[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [switching, setSwitching] = useState<Dish | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ limit: '20', dishes_per_restaurant: '1', include_closed: String(filters.include_closed), veg_only: String(filters.veg_only) });
      for (const k of ['query', 'cuisine', 'max_price', 'max_eta_minutes', 'min_rating'] as const) if (filters[k]) query.set(k, filters[k]);
      api(`/api/restaurants?${query}`).then((r) => { if (live) { setResult(r); setProblem(null); } }).catch((e) => live && setProblem(e.message));
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [filters]);
  const set = (patch: Partial<typeof filters>) => setFilters({ ...filters, ...patch });
  const open = (id: string) => api(`/api/restaurants/${id}/menu`).then((m) => { setMenu(m); setProblem(null); scrollTo(0, 0); }).catch((e) => setProblem(e.message));
  const add = async (dish: Dish, replace = false) => {
    setProblem(null); setSwitching(null);
    try { onCart((await api('/api/cart/items', { body: { dish_id: dish.dish_id, replace_cart: replace || undefined } })).cart); }
    catch (e: any) { if (e.code === 'CART_RESTAURANT_CONFLICT') setSwitching(dish); setProblem(e.message); }
  };
  const alert = problem && <Notice>{problem}{switching && <> <button className="link" onClick={() => add(switching, true)}>Start a new cart with {switching.name}</button></>}</Notice>;

  if (menu) return (
    <main className="page">
      <button className="link" onClick={() => { setMenu(null); setProblem(null); setSwitching(null); }}>Back to restaurants</button>
      <h1>{menu.restaurant.name}</h1>
      <p className="muted">{menu.restaurant.cuisine}, rated {menu.restaurant.rating}, {menu.restaurant.distance_km} km away{!menu.restaurant.is_open && ', closed now'}</p>
      <p>{menu.restaurant.description}</p>
      {alert}
      <ul className="dishes">
        {menu.dishes.map((d) => (
          <li key={d.dish_id} className={d.can_order ? '' : 'blocked'}>
            <VegMark type={d.veg_type} />
            <div className="grow"><strong>{d.name}</strong><span className="muted">Rated {d.rating}, {d.eta_minutes} min <Spice level={d.spice_level} />{d.allergens.length > 0 && <> Contains {d.allergens.join(', ').replace(/_/g, ' ')}</>}</span>{!d.can_order && <span className="why">{d.blocked_reasons[0]}</span>}</div>
            <span className="num amount">{rupees(d.price)}</span>
            {d.can_order && <button onClick={() => add(d)} aria-label={`Add ${d.name}`}>Add</button>}
          </li>
        ))}
      </ul>
    </main>
  );
  return (
    <main className="page">
      <h1>Restaurants near you</h1>
      <div className="filters">
        <label className="field grow">Dish, cuisine or restaurant<input type="search" value={filters.query} onChange={(e) => set({ query: e.target.value })} /></label>
        <label className="field">Cuisine<select value={filters.cuisine} onChange={(e) => set({ cuisine: e.target.value })}><option value="">Any</option>{['South Indian', 'North Indian', 'Chinese', 'Biryani', 'Street Food', 'Healthy', 'Desserts', 'Seafood'].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="field">Price<select value={filters.max_price} onChange={(e) => set({ max_price: e.target.value })}><option value="">Any</option>{[150, 250, 350, 500].map((n) => <option key={n} value={n}>Up to ₹{n}</option>)}</select></label>
        <label className="field">Arrives in<select value={filters.max_eta_minutes} onChange={(e) => set({ max_eta_minutes: e.target.value })}><option value="">Any time</option>{[25, 30, 45].map((n) => <option key={n} value={n}>{n} min</option>)}</select></label>
        <label className="field">Rating<select value={filters.min_rating} onChange={(e) => set({ min_rating: e.target.value })}><option value="">Any</option>{[3.5, 4, 4.5].map((n) => <option key={n} value={n}>{n} and up</option>)}</select></label>
        <label className="check"><input type="checkbox" checked={filters.veg_only} onChange={(e) => set({ veg_only: e.target.checked })} />Veg only</label>
      </div>
      {alert}
      {result && result.restaurants.length === 0 && <p className="empty">Nothing matches those filters and your profile. Try a higher price or a longer delivery time.</p>}
      <ul className="places">
        {result?.restaurants.map((r) => (
          <li key={r.restaurant_id}><button onClick={() => open(r.restaurant_id)} className={r.is_open ? '' : 'shut'}>
            <strong>{r.name}</strong><span className="num rating">{r.rating}</span><span>{r.cuisine}</span><span className="muted">{r.is_open ? `${r.eta_minutes} min, ${r.distance_km} km` : 'Closed now'}</span>
          </button></li>
        ))}
      </ul>
    </main>
  );
}

export function Orders({ live }: { live: Record<string, Order> }) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { api('/api/orders').then((r) => setOrders(r.orders)).catch((e) => setProblem(e.message)); }, []);
  const cancel = (id: string) => api(`/api/orders/${id}/cancel`, { method: 'POST' }).then((r) => setOrders((all) => all!.map((o) => (o.order_id === id ? r.order : o)))).catch((e) => setProblem(e.message));
  return (
    <main className="page narrow">
      <h1>Your orders</h1>
      {problem && <Notice>{problem}</Notice>}
      {orders?.length === 0 && <p className="empty">No orders yet. Ask Genie for something and it will show up here.</p>}
      {orders?.map((o) => { const now = live[o.order_id] ?? o; return <div key={o.order_id} className="past"><p className="muted">{new Date(o.placed_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' })}, {clock(o.placed_at)}</p><Tracker order={now} onCancel={() => cancel(o.order_id)} /></div>; })}
    </main>
  );
}

export function ProfilePage({ user, profile, onSaved, onLogout }: { user: User; profile: Profile; onSaved: (p: Profile) => void; onLogout: () => void }) {
  const [form, setForm] = useState({ ...profile, budget: profile.budget ? String(profile.budget) : '' });
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [tokens, setTokens] = useState<{ id: string; label: string; expires_at: string }[]>([]);
  const [fresh, setFresh] = useState<string | null>(null);
  const load = () => api('/api/tokens').then((r) => setTokens(r.tokens)).catch(() => {});
  useEffect(() => { void load(); }, []);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try { const r = await api('/api/profile', { method: 'PUT', body: toBody(form) }); onSaved(r.profile); setStatus({ ok: true, text: 'Saved. Genie uses this from your next message.' }); }
    catch (error) { setStatus({ ok: false, text: (error as Error).message }); }
  };
  const url = `${location.origin}/mcp`;
  const config = JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${fresh ?? 'YOUR_TOKEN'}` } } } }, null, 2);
  return (
    <main className="page narrow">
      <h1>{user.name}</h1>
      <form onSubmit={save} className="card">
        <h2>What Genie must respect</h2>
        <ProfileFields value={form} onChange={(v) => { setForm(v); setStatus(null); }} />
        {status && (status.ok ? <p className="ok" role="status">{status.text}</p> : <Notice>{status.text}</Notice>)}
        <button className="primary">Save profile</button>
      </form>
      <section className="card">
        <h2>Order from your own assistant</h2>
        <p>Twiggy works in Claude, Cursor and any other app that supports MCP. Create a token, then add this server. Your diet, allergies and confirmations apply there too.</p>
        <button onClick={() => api('/api/tokens', { body: { label: 'My assistant' } }).then((r) => { setFresh(r.token); void load(); }).catch((e) => setStatus({ ok: false, text: e.message }))}>Create a token</button>
        {fresh && <p className="ok">Copy it now. It will not be shown again.</p>}
        <pre tabIndex={0}>{config}</pre>
        {tokens.length > 0 && <ul className="tokens">{tokens.map((t) => <li key={t.id}><span className="grow">{t.label}</span><span className="muted">until {new Date(t.expires_at).toLocaleDateString('en-IN')}</span><button className="link" onClick={() => api(`/api/tokens/${t.id}`, { method: 'DELETE' }).then(load)}>Revoke</button></li>)}</ul>}
      </section>
      <button className="link" onClick={() => api('/api/auth/logout', { method: 'POST' }).finally(onLogout)}>Log out</button>
    </main>
  );
}

interface GroupView { host_name: string; closed: boolean; order_status: string | null; restaurant: { name: string; cuisine: string; rating: number }; dishes: Omit<Dish, 'can_order' | 'blocked_reasons'>[]; items: { dish_id: string; name: string; quantity: number; line_total: number; added_by: string; guest_id: string | null }[]; total: number }
/** What a friend sees after opening a shared link. No account needed. */
export function GroupPage({ code }: { code: string }) {
  const key = `twiggy.group.${code}`;
  const [me, setMe] = useState<{ guest_id: string; name: string; token: string } | null>(() => JSON.parse(localStorage.getItem(key) ?? 'null'));
  const [view, setView] = useState<GroupView | null>(null);
  const [name, setName] = useState('');
  const [allergies, setAllergies] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const path = `/api/group/${encodeURIComponent(code)}`;
  useEffect(() => {
    const load = () => api<GroupView>(path).then(setView).catch((e) => setProblem(e.message));
    void load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [path]);
  const act = (work: Promise<GroupView>) => { setProblem(null); work.then(setView).catch((e) => setProblem(e.message)); };
  const headers = { 'X-Guest-Token': me?.token ?? '' };
  const join = (e: FormEvent) => {
    e.preventDefault(); setProblem(null);
    api(`${path}/join`, { body: { name, allergens: allergies.split(',').map((a) => a.trim()).filter(Boolean) } }).then((g) => { localStorage.setItem(key, JSON.stringify(g)); setMe(g); }).catch((x) => setProblem(x.message));
  };
  if (!view) return <main className="page narrow">{problem ? <><h1>This link does not work</h1><Notice>{problem}</Notice></> : <p className="muted">Loading…</p>}</main>;
  const step = STEPS.find(([s]) => s === view.order_status)?.[1];
  return (
    <main className="page narrow">
      <p className="brand"><img src="/icon.svg" alt="" />Twiggy</p>
      <h1>{view.closed ? (view.order_status ? `${view.host_name} placed the order` : 'This group order is closed') : `Add your dishes to ${view.host_name}'s order`}</h1>
      <p className="muted">{view.restaurant.name}, {view.restaurant.cuisine}, rated {view.restaurant.rating}</p>
      {step && <p className="ok">{step}</p>}
      {problem && <Notice>{problem}</Notice>}
      {!view.closed && !me && (
        <form className="card" onSubmit={join}>
          <label className="field">Your name<input value={name} required maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field">Allergies, if any<input value={allergies} placeholder="peanuts, dairy" onChange={(e) => setAllergies(e.target.value)} /></label>
          <button className="primary">Join the order</button>
        </form>
      )}
      {view.items.length > 0 && (
        <section className="card"><h2>So far</h2>
          <ul className="lines">{view.items.map((i) => <li key={i.dish_id + (i.guest_id ?? '')}><div className="grow"><span>{i.quantity} × {i.name}</span><span className="muted">{i.guest_id && i.guest_id === me?.guest_id ? 'You' : i.added_by}</span></div><span className="num amount">{rupees(i.line_total)}</span>{i.guest_id && i.guest_id === me?.guest_id && <button className="round" aria-label={`Remove ${i.name}`} onClick={() => act(api(`${path}/items/${i.dish_id}`, { method: 'DELETE', headers }))}><Icon name="close" /></button>}</li>)}</ul>
          <div className="total"><span>Total</span><strong className="num">{rupees(view.total)}</strong></div>
        </section>
      )}
      {!view.closed && me && <ul className="dishes">{view.dishes.map((d) => <li key={d.dish_id}><VegMark type={d.veg_type} /><div className="grow"><strong>{d.name}</strong><span className="muted">Rated {d.rating} <Spice level={d.spice_level} />{d.allergens.length > 0 && <> Contains {d.allergens.join(', ').replace(/_/g, ' ')}</>}</span></div><span className="num amount">{rupees(d.price)}</span><button aria-label={`Add ${d.name}`} onClick={() => act(api(`${path}/items`, { body: { dish_id: d.dish_id }, headers }))}>Add</button></li>)}</ul>}
    </main>
  );
}
