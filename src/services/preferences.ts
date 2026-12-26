import type { Db } from '../db/index.ts';
import { blockers, buildPolicy, type Dish, type Restaurant } from '../domain/guard.ts';
import type { AuthService } from './auth.ts';
import { baseName, type Taste } from './search.ts';

export interface Usual {
  restaurant_id: string;
  restaurant_name: string;
  times_ordered: number;
  available: boolean;
  items: { dish_id: string; name: string; quantity: number; price: number }[];
}
export interface TasteSummary {
  orders: number;
  favourite_cuisines: string[];
  favourite_dishes: string[];
  average_spice: number | null;
  average_spend: number | null;
}

/** Memory is computed from real orders, not from something a model wrote down, so it cannot be talked into a lie. */
export class PreferenceService {
  private readonly db: Db;
  private readonly auth: AuthService;
  constructor(db: Db, auth: AuthService) {
    this.db = db;
    this.auth = auth;
  }

  /** The basket this person orders most from each of their restaurants, most frequent restaurant first. */
  async usuals(userId: string): Promise<Usual[]> {
    const policy = buildPolicy(await this.auth.profile(userId));
    const rows = await this.db.query(
      `with baskets as (
         select o.id, o.restaurant_id, o.placed_at,
                jsonb_agg(jsonb_build_object('dish_id', i.dish_id, 'quantity', i.quantity) order by i.dish_id) as items
           from orders o join order_items i on i.order_id = o.id
          where o.user_id = $1 and o.status <> 'CANCELLED' and i.added_by is null group by o.id),
       ranked as (
         select restaurant_id, items, count(*)::int as same, max(placed_at) as last,
                sum(count(*)) over (partition by restaurant_id)::int as times,
                row_number() over (partition by restaurant_id order by count(*) desc, max(placed_at) desc) as pick
           from baskets group by restaurant_id, items)
       select restaurant_id, items, times, last from ranked where pick = 1 order by times desc, last desc limit 3`,
      [userId],
    );
    if (!rows.length) return [];
    const baskets = rows as { restaurant_id: string; times: number; items: { dish_id: string; quantity: number }[] }[];
    const [restaurants, dishes] = await Promise.all([
      this.db.query<Restaurant>('select * from restaurants where id = any($1::text[])', [
        baskets.map((b) => b.restaurant_id),
      ]),
      this.db.query<Dish>('select * from dishes where id = any($1::text[])', [
        baskets.flatMap((b) => b.items.map((i) => i.dish_id)),
      ]),
    ]);
    return baskets.map((basket) => {
      const restaurant = restaurants.find((r) => r.id === basket.restaurant_id)!;
      const lines = basket.items.map((i) => ({ dish: dishes.find((d) => d.id === i.dish_id)!, quantity: i.quantity }));
      return {
        restaurant_id: restaurant.id,
        restaurant_name: restaurant.name,
        times_ordered: basket.times,
        available: lines.every(({ dish }) => blockers(policy, restaurant, dish).length === 0),
        items: lines.map(({ dish, quantity }) => ({ dish_id: dish.id, name: dish.name, quantity, price: dish.price })),
      };
    });
  }

  /** What past orders say, for ranking search results. Null for someone who has not ordered yet. */
  async taste(userId: string): Promise<Taste | null> {
    const rows = await this.history(userId);
    if (!rows.length) return null;
    const taste: Taste = {
      dishes: new Map(),
      restaurants: new Map(),
      cuisines: new Map(),
      orders: new Set(rows.map((r) => r.order_id)).size,
    };
    const seen = new Set<string>();
    const add = (map: Map<string, number>, key: string, orderId: string) => {
      const once = `${orderId}|${key}`;
      if (!seen.has(once)) map.set(key, (map.get(key) ?? 0) + 1);
      seen.add(once);
    };
    for (const row of rows) {
      add(taste.dishes, baseName(row.name), row.order_id);
      add(taste.restaurants, row.restaurant_id, row.order_id);
      add(taste.cuisines, row.cuisine, row.order_id);
    }
    return taste;
  }

  /** The same memory in words, shown to the user in their profile and to assistants. */
  async summary(userId: string): Promise<TasteSummary> {
    const [rows, taste] = await Promise.all([this.history(userId), this.taste(userId)]);
    if (!taste) {
      return {
        orders: 0,
        favourite_cuisines: [],
        favourite_dishes: [],
        average_spice: null,
        average_spend: null,
      };
    }
    const top = (map: Map<string, number>) =>
      [...map.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([key]) => key);
    const portions = rows.reduce((n, r) => n + r.quantity, 0);
    const totals = new Map(rows.map((r) => [r.order_id, r.total]));
    return {
      orders: taste.orders,
      favourite_cuisines: top(taste.cuisines),
      favourite_dishes: top(taste.dishes),
      average_spice: Math.round((rows.reduce((n, r) => n + r.spice_level * r.quantity, 0) / portions) * 10) / 10,
      average_spend: Math.round([...totals.values()].reduce((a, b) => a + b, 0) / totals.size),
    };
  }

  private history(userId: string) {
    return this.db.query<{
      order_id: string;
      restaurant_id: string;
      cuisine: string;
      name: string;
      spice_level: number;
      quantity: number;
      total: number;
    }>(
      `select o.id as order_id, o.restaurant_id, r.cuisine, i.name, d.spice_level, i.quantity, o.total
         from (select * from orders where user_id = $1 and status <> 'CANCELLED' order by placed_at desc limit 30) o
         join order_items i on i.order_id = o.id and i.added_by is null
         join dishes d on d.id = i.dish_id
         join restaurants r on r.id = o.restaurant_id`,
      [userId],
    );
  }
}
