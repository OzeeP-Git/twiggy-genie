import type { Db, Queryable } from '../db/index.ts';
import { normalizeAllergens } from '../domain/allergens.ts';
import { AppError } from '../domain/errors.ts';
import { distanceKm, travelMinutes } from '../domain/geo.ts';
import { blockers, buildPolicy, type Dish, type Restaurant } from '../domain/guard.ts';
import type { Profile } from './auth.ts';
import {
  dishView,
  publicRestaurant,
  searchDishes,
  type Entry,
  type SearchInput,
  type SearchOptions,
} from './search.ts';

/** Restaurants and dishes as they are in the database. How they are searched and ranked is in search.ts. */
export class CatalogueService {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** By id, or by its full name: models send either, and no two kitchens share a name. */
  async restaurant(id: string, q: Queryable = this.db): Promise<Restaurant> {
    const [row] = await q.query<Restaurant>('select * from restaurants where id = $1 or upper(name) = $1', [
      id.trim().toUpperCase(),
    ]);
    if (row) return row;
    throw new AppError('NOT_FOUND', `No restaurant "${id}". Take the restaurant_id from search_restaurants.`);
  }

  async dish(id: string, q: Queryable = this.db): Promise<Dish> {
    const [row] = await q.query<Dish>('select * from dishes where id = $1', [id.trim().toUpperCase()]);
    if (row) return row;
    throw new AppError('NOT_FOUND', `No dish "${id}". Take the dish_id from search_restaurants or get_menu.`);
  }

  /** Every dish in the user's city with its delivery time to them. About 500 rows. */
  async entries(profile: Profile): Promise<Entry[]> {
    const [restaurants, dishes] = await Promise.all([
      this.db.query<Restaurant>('select * from restaurants where city = $1', [profile.city]),
      this.db.query<Dish>(
        'select d.* from dishes d join restaurants r on r.id = d.restaurant_id where r.city = $1 order by d.id',
        [profile.city],
      ),
    ]);
    const byId = new Map(
      restaurants.map((restaurant) => [
        restaurant.id,
        { restaurant, travel: travelMinutes(distanceKm(restaurant, profile)) },
      ]),
    );
    return dishes.map((dish) => {
      const { restaurant, travel } = byId.get(dish.restaurant_id)!;
      return { dish, restaurant, travel, eta: dish.prep_minutes + travel };
    });
  }

  async search(profile: Profile, input: SearchInput, options?: SearchOptions) {
    return searchDishes(await this.entries(profile), profile, input, options);
  }

  async menu(profile: Profile, restaurantId: string, extra: { exclude_allergens?: string[]; veg_only?: boolean } = {}) {
    const restaurant = await this.restaurant(restaurantId);
    const policy = buildPolicy(profile, {
      allergens: normalizeAllergens(extra.exclude_allergens ?? []),
      vegOnly: extra.veg_only,
    });
    const dishes = await this.db.query<Dish>('select * from dishes where restaurant_id = $1 order by id', [
      restaurant.id,
    ]);
    const view = publicRestaurant(restaurant, profile);
    return {
      restaurant: view,
      dishes: dishes.map((dish) => {
        const blocked_reasons = blockers(policy, restaurant, dish).map((b) => b.message);
        return {
          ...dishView({ dish, eta: dish.prep_minutes + view.travel_minutes }),
          can_order: blocked_reasons.length === 0,
          blocked_reasons,
        };
      }),
    };
  }
}
