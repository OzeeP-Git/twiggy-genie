import type { Db } from '../db/index.ts';
import type { AuthService } from './auth.ts';
import { blockers, buildPolicy, type Dish, type Restaurant } from '../domain/guard.ts';

export interface Usual {
  restaurant_id: string; restaurant_name: string; times_ordered: number; available: boolean;
  items: { dish_id: string; name: string; quantity: number; price: number }[];
}

/** Memory is computed from real orders, not from something a model wrote down, so it cannot be talked into a lie. */
export class PreferenceService {
  private readonly db: Db;
  private readonly auth: AuthService;
  constructor(db: Db, auth: AuthService) { this.db = db; this.auth = auth; }

  async usuals(userId: string): Promise<Usual[]> {
    const policy = buildPolicy(await this.auth.profile(userId));
    const rows = await this.db.query(
      `with baskets as (
         select o.id, o.restaurant_id, o.placed_at, jsonb_agg(jsonb_build_object('dish_id', i.dish_id, 'quantity', i.quantity) order by i.dish_id) as items
           from orders o join order_items i on i.order_id = o.id
          where o.user_id = $1 and o.status <> 'CANCELLED' and i.added_by is null group by o.id),
       ranked as (
         select restaurant_id, items, count(*)::int as same, max(placed_at) as last,
                sum(count(*)) over (partition by restaurant_id)::int as times,
                row_number() over (partition by restaurant_id order by count(*) desc, max(placed_at) desc) as pick
           from baskets group by restaurant_id, items)
       select restaurant_id, items, times, last from ranked where pick = 1 order by times desc, last desc limit 3`, [userId]);
    const out: Usual[] = [];
    for (const row of rows) {
      const [restaurant] = await this.db.query<Restaurant>('select * from restaurants where id = $1', [row.restaurant_id]);
      const wanted = row.items as { dish_id: string; quantity: number }[];
      const dishes = await this.db.query<Dish>('select * from dishes where id = any($1::text[])', [wanted.map((w) => w.dish_id)]);
      out.push({
        restaurant_id: restaurant!.id, restaurant_name: restaurant!.name, times_ordered: row.times,
        available: dishes.every((d) => blockers(policy, restaurant!, d).length === 0),
        items: wanted.map((w) => { const d = dishes.find((x) => x.id === w.dish_id)!; return { dish_id: d.id, name: d.name, quantity: w.quantity, price: d.price }; }),
      });
    }
    return out;
  }
}
