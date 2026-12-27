import { useEffect, useState } from 'react';
import { allergenLabel } from '../../../src/domain/allergens.ts';
import { api, messageOf, rupees, type ApiError, type Cart, type Profile, type VegType } from '../api.ts';
import { Food } from '../parts/food.tsx';
import { Empty, Icon, Notice, Rating, Spice, VegMark } from '../parts/ui.tsx';
import { Link } from '../router.tsx';

export interface Dish {
  dish_id: string;
  name: string;
  veg_type: VegType;
  spice_level: number;
  allergens: string[];
  price: number;
  rating: number;
  eta_minutes: number;
  can_order: boolean;
  blocked_reasons: string[];
}
interface Place {
  restaurant_id: string;
  name: string;
  cuisine: string;
  rating: number;
  eta_minutes: number;
  distance_km: number;
  is_open: boolean;
  description: string;
  open_hours: string;
  matching_dishes: Dish[];
}

/** Every cuisine with the dish that stands for it. The first one is all of them. */
const CUISINES = [
  ['', 'All', 'Veg Thali'],
  ['South Indian', 'South Indian', 'Masala Dosa'],
  ['North Indian', 'North Indian', 'Paneer Butter Masala'],
  ['Chinese', 'Chinese', 'Veg Hakka Noodles'],
  ['Biryani', 'Biryani', 'Paneer Biryani'],
  ['Street Food', 'Street food', 'Pani Puri'],
  ['Healthy', 'Healthy', 'Quinoa Salad'],
  ['Desserts', 'Desserts', 'Gulab Jamun'],
  ['Seafood', 'Seafood', 'Fish Fry'],
] as const;
const SELECTS: [
  key: 'max_price' | 'max_eta_minutes' | 'min_rating' | 'sort_by',
  label: string,
  options: [value: string, text: string][],
][] = [
  [
    'sort_by',
    'Sort by',
    [
      ['', 'Best match'],
      ['restaurant_rating', 'Best rated'],
      ['eta', 'Fastest'],
      ['price', 'Cheapest first'],
      ['price_desc', 'Most expensive first'],
    ],
  ],
  [
    'max_price',
    'Price',
    [['', 'Any price'], ...[150, 250, 350, 500].map((n) => [`${n}`, `Up to ₹${n}`] as [string, string])],
  ],
  [
    'max_eta_minutes',
    'Arrives in',
    [['', 'Any time'], ...[25, 30, 45].map((n) => [`${n}`, `Within ${n} min`] as [string, string])],
  ],
  [
    'min_rating',
    'Rating',
    [['', 'Any rating'], ...[3.5, 4, 4.5].map((n) => [`${n}`, `${n} and up`] as [string, string])],
  ],
];
const nothing = { query: '', cuisine: '', max_price: '', max_eta_minutes: '', min_rating: '', sort_by: '' };

export function Browse({ profile }: { profile: Profile }) {
  const [filters, setFilters] = useState(nothing);
  const [vegOnly, setVegOnly] = useState(false);
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams({
      limit: '20',
      dishes_per_restaurant: '25',
      include_closed: 'true',
      veg_only: String(vegOnly),
    });
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    const timer = setTimeout(async () => {
      try {
        const { restaurants } = await api(`/api/restaurants?${query}`);
        if (current) setPlaces(restaurants);
        setProblem(null);
      } catch (error) {
        if (current) setProblem(messageOf(error));
      }
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [filters, vegOnly]);
  const set = (patch: Partial<typeof nothing>) => setFilters({ ...filters, ...patch });
  const open = places?.filter((r) => r.is_open).length ?? 0;
  const filtered = vegOnly || Object.values(filters).some(Boolean);
  const clear = () => {
    setFilters(nothing);
    setVegOnly(false);
  };
  return (
    <main className="page">
      <div className="title">
        <h1>Restaurants near you</h1>
        <p className="where">
          <Icon name="pin" />
          {[profile.area, profile.city].filter(Boolean).join(', ')}
        </p>
      </div>
      <div className="finder">
        <label className="search">
          <span className="hidden">Dish, cuisine or restaurant</span>
          <Icon name="search" />
          <input
            type="search"
            value={filters.query}
            placeholder="Dosa, biryani, Chaat Hub…"
            onChange={(e) => set({ query: e.target.value })}
          />
        </label>
        <fieldset>
          <legend className="hidden">Cuisine</legend>
          <div className="slide cuisines">
            {CUISINES.map(([id, label, dish]) => (
              <label key={label}>
                <input
                  type="radio"
                  name="cuisine"
                  checked={filters.cuisine === id}
                  onChange={() => set({ cuisine: id })}
                />
                <span>
                  <span className="cloth" data-cuisine={id}>
                    <Food name={dish} size={50} />
                  </span>
                  {label}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="slide">
          {SELECTS.map(([key, label, options]) => (
            <span key={key} className={filters[key] ? 'pill on' : 'pill'}>
              <select aria-label={label} value={filters[key]} onChange={(e) => set({ [key]: e.target.value })}>
                {options.map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </select>
            </span>
          ))}
          <label className="pill">
            <input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} />
            Veg only
          </label>
          {filtered && (
            <button className="quiet" onClick={clear}>
              Clear all
            </button>
          )}
        </div>
      </div>
      {problem && <Notice>{problem}</Notice>}
      {places && (
        <p className="muted" role="status">
          {open} open now{places.length > open && `, ${places.length - open} closed`}. Only dishes that fit your profile
          count.
        </p>
      )}
      {places?.length === 0 && (
        <Empty title="No kitchen fits all of that" art={<Food name="empty plate" size={88} />}>
          Try a higher price, a longer delivery time, or{' '}
          <button className="link" onClick={clear}>
            clear the filters
          </button>
          .
        </Empty>
      )}
      <ul className="places">
        {places?.map((r) => (
          <li key={r.restaurant_id}>
            <Link to={`/browse/${r.restaurant_id}`} className={r.is_open ? '' : 'shut'}>
              <span className="cloth" data-cuisine={r.cuisine}>
                <span className="plates">
                  {highlights(r.matching_dishes).map((name) => (
                    <Food key={name} name={name} size={96} />
                  ))}
                </span>
                {!r.is_open && <span className="closed">Closed now</span>}
              </span>
              <span className="about">
                <strong>{r.name}</strong>
                <Rating value={r.rating} />
                <span className="facts">
                  <span>{r.cuisine}</span>
                  {r.is_open && (
                    <span>
                      <Icon name="clock" />
                      {r.eta_minutes} min
                    </span>
                  )}
                  <span>{r.distance_km} km</span>
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
/** Three different dishes, so that a card does not show the same plate in three sizes. */
const highlights = (dishes: Dish[]) => [...new Set(dishes.map((d) => d.name.replace(/ \(.*\)$/, '')))].slice(0, 3);

export function Menu({ id, cart, onCart }: { id: string; cart: Cart | null; onCart: (cart: Cart) => void }) {
  const [menu, setMenu] = useState<{ restaurant: Place; dishes: Dish[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [switching, setSwitching] = useState<Dish | null>(null);
  useEffect(() => {
    api(`/api/restaurants/${id}/menu`).then(setMenu, (error) => setProblem(messageOf(error)));
  }, [id]);
  const add = async (dish: Dish, replace = false) => {
    setProblem(null);
    setSwitching(null);
    try {
      const { cart: now } = await api('/api/cart/items', { body: { dish_id: dish.dish_id, replace_cart: replace } });
      onCart(now);
    } catch (error) {
      if ((error as ApiError).code === 'CART_RESTAURANT_CONFLICT') setSwitching(dish);
      setProblem(messageOf(error));
    }
  };
  const place = menu?.restaurant;
  const [fits, others] = [menu?.dishes.filter((d) => d.can_order), menu?.dishes.filter((d) => !d.can_order)];
  const inCart = (d: Dish) => cart?.items.reduce((n, i) => (i.dish_id === d.dish_id ? n + i.quantity : n), 0) ?? 0;
  return (
    <main className="page">
      <Link to="/browse" className="back">
        <Icon name="chevron" />
        All restaurants
      </Link>
      {place && (
        <header className="kitchen cloth" data-cuisine={place.cuisine}>
          <div>
            <h1>{place.name}</h1>
            <p>{place.description}</p>
            <p className="facts">
              <Rating value={place.rating} />
              <span>{place.cuisine}</span>
              <span>{place.distance_km} km away</span>
              {place.is_open ? (
                <span className="num">Open {place.open_hours}</span>
              ) : (
                <strong>Closed now, so it cannot take orders</strong>
              )}
            </p>
          </div>
          <span className="plates">
            {highlights(menu.dishes).map((name) => (
              <Food key={name} name={name} size={124} />
            ))}
          </span>
        </header>
      )}
      {problem && (
        <Notice>
          {problem}{' '}
          {switching && (
            <button className="link" onClick={() => add(switching, true)}>
              Start a new cart with {switching.name}
            </button>
          )}
        </Notice>
      )}
      {place && fits && fits.length > 0 && (
        <DishList dishes={fits} cuisine={place.cuisine} onAdd={(d) => add(d)} canAdd={() => true} inCart={inCart} />
      )}
      {place && others && others.length > 0 && (
        <details className="cannot" open={!fits?.length}>
          <summary>
            {others.length} {others.length === 1 ? 'dish' : 'dishes'} you cannot order here, and why
            <Icon name="chevron" />
          </summary>
          <DishList
            dishes={others}
            cuisine={place.cuisine}
            onAdd={() => {}}
            canAdd={() => false}
            note={(d) => d.blocked_reasons[0]}
          />
        </details>
      )}
    </main>
  );
}

export function DishList<T extends Omit<Dish, 'can_order' | 'blocked_reasons'>>(props: {
  dishes: T[];
  cuisine: string;
  onAdd: (dish: T) => void;
  canAdd: (dish: T) => boolean;
  note?: (dish: T) => string | null | undefined;
  inCart?: (dish: T) => number;
}) {
  return (
    <ul className="dishes">
      {props.dishes.map((d) => {
        const allowed = props.canAdd(d);
        const note = props.note?.(d);
        const count = props.inCart?.(d) ?? 0;
        return (
          <li key={d.dish_id} className={allowed ? '' : 'blocked'}>
            <span className="cloth" data-cuisine={props.cuisine}>
              <Food name={d.name} size={68} />
            </span>
            <div className="about">
              <strong>
                <VegMark type={d.veg_type} />
                <span>{d.name}</span>
              </strong>
              {note ? (
                <span className="why">{note}</span>
              ) : (
                <span className="facts">
                  <Rating value={d.rating} />
                  <span>{d.eta_minutes} min</span>
                  <Spice level={d.spice_level} />
                  {d.allergens.length > 0 && <span>Contains {d.allergens.map(allergenLabel).join(', ')}</span>}
                </span>
              )}
              <span className="buy">
                <span className="num price">{rupees(d.price)}</span>
                {count > 0 && <span className="in">{count} in cart</span>}
                {allowed && (
                  <button onClick={() => props.onAdd(d)} aria-label={`Add ${d.name}`}>
                    Add
                  </button>
                )}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
