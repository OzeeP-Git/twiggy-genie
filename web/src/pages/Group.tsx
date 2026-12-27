import { useEffect, useState, type FormEvent } from 'react';
import { api, messageOf, rupees, STEPS } from '../api.ts';
import { Food } from '../parts/food.tsx';
import { AllergenPicker } from '../parts/ProfileFields.tsx';
import { Split } from '../parts/Tracker.tsx';
import { Brand, Icon, Notice, Total } from '../parts/ui.tsx';
import { DishList, type Dish } from './Browse.tsx';

interface GroupView {
  host_name: string;
  closed: boolean;
  order_status: string | null;
  restaurant: { name: string; cuisine: string; rating: number };
  dishes: Omit<Dish, 'can_order' | 'blocked_reasons'>[];
  items: {
    dish_id: string;
    name: string;
    quantity: number;
    line_total: number;
    added_by: string;
    guest_id: string | null;
  }[];
  total: number;
}
interface Guest {
  guest_id: string;
  name: string;
  token: string;
}

/** What a friend sees after opening a shared link. No account needed. */
export function GroupPage({ code }: { code: string }) {
  const key = `twiggy.group.${code}`;
  const path = `/api/group/${encodeURIComponent(code)}`;
  const [me, setMe] = useState<Guest | null>(() => JSON.parse(localStorage.getItem(key) ?? 'null'));
  const [view, setView] = useState<GroupView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const load = () => {
      if (!document.hidden) api<GroupView>(path).then(setView, (e) => setProblem(messageOf(e)));
    };
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [path]);
  const act = (work: Promise<GroupView>) => {
    setProblem(null);
    work.then(setView, (e) => setProblem(messageOf(e)));
  };
  const headers = { 'X-Guest-Token': me?.token ?? '' };

  if (!view) {
    return (
      <main className="page narrow">
        {problem && (
          <>
            <h1>This link does not work</h1>
            <Notice>{problem}</Notice>
          </>
        )}
      </main>
    );
  }
  const step = STEPS.find(([status]) => status === view.order_status)?.[1];
  const title = !view.closed
    ? `Add your dishes to ${view.host_name}'s order`
    : step
      ? `${view.host_name} placed the order`
      : 'This group order is closed';
  return (
    <main className="page narrow">
      <p className="brand">
        <Brand />
      </p>
      <h1>{title}</h1>
      <p className="muted">
        {view.restaurant.name}, {view.restaurant.cuisine}, rated {view.restaurant.rating}
      </p>
      {step && (
        <p className="ok" role="status">
          {step}
        </p>
      )}
      {problem && <Notice>{problem}</Notice>}
      {!view.closed && !me && (
        <Join
          onJoin={(name, allergens) =>
            api<Guest>(`${path}/join`, { body: { name, allergens } }).then(
              (guest) => {
                localStorage.setItem(key, JSON.stringify(guest));
                setMe(guest);
                setProblem(null);
              },
              (e) => setProblem(messageOf(e)),
            )
          }
        />
      )}
      {view.items.length > 0 && (
        <section className="card">
          <h2>So far</h2>
          <ul className="lines">
            {view.items.map((i) => {
              const mine = i.guest_id !== null && i.guest_id === me?.guest_id;
              return (
                <li key={i.dish_id + (i.guest_id ?? '')}>
                  <Food name={i.name} size={40} />
                  <div className="grow">
                    <span>
                      {i.quantity} × {i.name}
                    </span>
                    <span className="muted">{mine ? 'You' : i.added_by}</span>
                  </div>
                  <span className="num price">{rupees(i.line_total)}</span>
                  {mine && !view.closed && (
                    <button
                      className="round"
                      aria-label={`Remove ${i.name}`}
                      onClick={() => act(api(`${path}/items/${i.dish_id}`, { method: 'DELETE', headers }))}
                    >
                      <Icon name="close" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <Total amount={rupees(view.total)} />
          <Split items={view.items.map((i) => ({ ...i, price: i.line_total / i.quantity }))} host={view.host_name} />
        </section>
      )}
      {!view.closed && me && (
        <DishList
          dishes={view.dishes}
          cuisine={view.restaurant.cuisine}
          canAdd={() => true}
          onAdd={(d) => act(api(`${path}/items`, { body: { dish_id: d.dish_id }, headers }))}
        />
      )}
    </main>
  );
}

function Join({ onJoin }: { onJoin: (name: string, allergens: string[]) => void }) {
  const [name, setName] = useState('');
  const [allergens, setAllergens] = useState<string[]>([]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onJoin(name, allergens);
  };
  return (
    <form className="card" onSubmit={submit}>
      <label className="field">
        Your name
        <input value={name} required maxLength={30} autoComplete="name" onChange={(e) => setName(e.target.value)} />
      </label>
      <AllergenPicker value={allergens} onChange={setAllergens} />
      <button className="primary">Join the order</button>
    </form>
  );
}
