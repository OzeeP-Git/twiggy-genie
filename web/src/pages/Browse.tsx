import { useEffect, useState } from 'react';
import { allergenLabel } from '../../../src/domain/allergens.ts';
import { api, messageOf, rupees, type ApiError, type Cart, type VegType } from '../api.ts';
import { Food } from '../parts/food.tsx';
import { Notice, Spice, VegMark } from '../parts/ui.tsx';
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

const CUISINES = [
  'South Indian',
  'North Indian',
  'Chinese',
  'Biryani',
  'Street Food',
  'Healthy',
  'Desserts',
  'Seafood',
];
const SELECTS: [
  key: 'cuisine' | 'max_price' | 'max_eta_minutes' | 'min_rating' | 'sort_by',
  string,
  [string, string][],
][] = [
  ['cuisine', 'Cuisine', [['', 'Any'], ...CUISINES.map((c) => [c, c] as [string, string])]],
  [
    'max_price',
    'Price',
    [['', 'Any'], ...[150, 250, 350, 500].map((n) => [`${n}`, `Up to ₹${n}`] as [string, string])],
  ],
  [
    'max_eta_minutes',
    'Arrives in',
    [['', 'Any time'], ...[25, 30, 45].map((n) => [`${n}`, `${n} min`] as [string, string])],
  ],
  ['min_rating', 'Rating', [['', 'Any'], ...[3.5, 4, 4.5].map((n) => [`${n}`, `${n} and up`] as [string, string])]],
  [
    'sort_by',
    'Sort by',
    [
      ['', 'Best match'],
      ['restaurant_rating', 'Rating'],
      ['eta', 'Fastest'],
      ['price', 'Cheapest'],
      ['price_desc', 'Most expensive'],
    ],
  ],
];
const nothing = { query: '', cuisine: '', max_price: '', max_eta_minutes: '', min_rating: '', sort_by: '' };

export function Browse() {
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
  return (
    <main className="page">
      <h1>Restaurants near you</h1>
      <div className="filters">
        <label className="field grow">
          Dish, cuisine or restaurant
          <input type="search" value={filters.query} onChange={(e) => set({ query: e.target.value })} />
        </label>
        {SELECTS.map(([key, text, options]) => (
          <label key={key} className="field">
            {text}
            <select value={filters[key]} onChange={(e) => set({ [key]: e.target.value })}>
              {options.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="check">
          <input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} />
          Veg only
        </label>
      </div>
      {problem && <Notice>{problem}</Notice>}
      {places?.length === 0 && (
        <p className="empty">
          Nothing matches those filters and your profile. Try a higher price or a longer delivery time.
        </p>
      )}
      <ul className="places">
        {places?.map((r) => (
          <li key={r.restaurant_id}>
            <Link to={`/browse/${r.restaurant_id}`} className={r.is_open ? '' : 'shut'}>
              <span className="plates">
                {highlights(r.matching_dishes).map((name) => (
                  <Food key={name} name={name} size={58} />
                ))}
              </span>
              <strong>{r.name}</strong>
              <span className="num rating">{r.rating}</span>
              <span>{r.cuisine}</span>
              <span className="muted">{r.is_open ? `${r.eta_minutes} min, ${r.distance_km} km` : 'Closed now'}</span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
/** Four different dishes, so that a card does not show the same plate in three sizes. */
const highlights = (dishes: Dish[]) => [...new Set(dishes.map((d) => d.name.replace(/ \(.*\)$/, '')))].slice(0, 4);

export function Menu({ id, onCart }: { id: string; onCart: (cart: Cart) => void }) {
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
      const { cart } = await api('/api/cart/items', { body: { dish_id: dish.dish_id, replace_cart: replace } });
      onCart(cart);
    } catch (error) {
      if ((error as ApiError).code === 'CART_RESTAURANT_CONFLICT') setSwitching(dish);
      setProblem(messageOf(error));
    }
  };
  const place = menu?.restaurant;
  return (
    <main className="page">
      <Link to="/browse">All restaurants</Link>
      {place && (
        <>
          <h1>{place.name}</h1>
          <p className="muted">
            {place.cuisine}, rated {place.rating}, {place.distance_km} km away.{' '}
            {place.is_open ? (
              <span className="num">Open {place.open_hours}</span>
            ) : (
              'Closed now, so it cannot take orders'
            )}
          </p>
          <p>{place.description}</p>
        </>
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
      {menu && (
        <DishList
          dishes={menu.dishes}
          onAdd={(d) => add(d)}
          canAdd={(d) => d.can_order}
          note={(d) => (d.can_order ? null : d.blocked_reasons[0])}
        />
      )}
    </main>
  );
}

export function DishList<T extends Omit<Dish, 'can_order' | 'blocked_reasons'>>(props: {
  dishes: T[];
  onAdd: (dish: T) => void;
  canAdd: (dish: T) => boolean;
  note?: (dish: T) => string | null | undefined;
}) {
  return (
    <ul className="dishes">
      {props.dishes.map((d) => {
        const allowed = props.canAdd(d);
        const note = props.note?.(d);
        return (
          <li key={d.dish_id} className={allowed ? '' : 'blocked'}>
            <Food name={d.name} size={52} />
            <div className="grow">
              <strong>
                <VegMark type={d.veg_type} /> {d.name}
              </strong>
              <span className="muted">
                Rated {d.rating}, {d.eta_minutes} min <Spice level={d.spice_level} />{' '}
                {d.allergens.length > 0 && `Contains ${d.allergens.map(allergenLabel).join(', ')}`}
              </span>
              {note && <span className="why">{note}</span>}
            </div>
            <span className="num amount">{rupees(d.price)}</span>
            {allowed && (
              <button onClick={() => props.onAdd(d)} aria-label={`Add ${d.name}`}>
                Add
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
