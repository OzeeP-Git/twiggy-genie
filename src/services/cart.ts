import type { Db, Queryable } from '../db/index.ts';
import { rules } from '../config.ts';
import { AppError } from '../domain/errors.ts';
import { distanceKm, travelMinutes } from '../domain/geo.ts';
import { allergenHits, allergenLabel, normalizeAllergens } from '../domain/allergens.ts';
import type { Guests } from '../domain/party.ts';
import { blockers, buildPolicy, type Blocker, type Dish, type Restaurant } from '../domain/guard.ts';
import type { EventBus } from '../events.ts';
import type { AuthService, Profile } from './auth.ts';
import type { CatalogueService } from './catalogue.ts';

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  price: number;
  line_total: number;
  veg_type: Dish['veg_type'];
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  added_by: string | null;
  guest_id: string | null;
}
export interface CartView {
  restaurant: { restaurant_id: string; name: string; cuisine: string; is_open: boolean } | null;
  items: CartLine[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  /** What this person usually spends. A guide, not a limit. */
  usual_budget: number | null;
  over_budget: boolean;
  avoiding_allergens: string[];
  problems: Blocker[];
}
export interface LoadedCart {
  view: CartView;
  version: number;
  profile: Profile;
  restaurant: Restaurant | null;
  /** Friends in a group order and what they must avoid. */
  guests: { name: string; allergens: string[] }[];
  /** Who is eating, if the meal was planned for several people. */
  party: Guests[] | null;
}
export interface AddOptions {
  exclude_allergens?: string[];
  veg_only?: boolean;
  replace_cart?: boolean;
  party?: Guests[];
  guest?: { id: string; name: string; allergens: string[] };
}
export interface AddInput extends AddOptions {
  dish_id: string;
  quantity?: number;
}

export class CartService {
  private readonly db: Db;
  private readonly auth: AuthService;
  private readonly catalogue: CatalogueService;
  private readonly bus: EventBus;
  constructor(db: Db, auth: AuthService, catalogue: CatalogueService, bus: EventBus) {
    this.db = db;
    this.auth = auth;
    this.catalogue = catalogue;
    this.bus = bus;
  }

  /** Reads the cart and re-checks every line against today's rules. Preview and place both rely on this. */
  async load(userId: string, q: Queryable = this.db): Promise<LoadedCart> {
    const profile = await this.auth.profile(userId, q);
    const [cart] = await q.query('select * from carts where user_id = $1', [userId]);
    const rows = await q.query<
      Dish & { quantity: number; guest_id: string | null; guest_name: string | null; guest_allergens: string[] | null }
    >(
      `select d.*, i.quantity, i.guest_id, g.name as guest_name, g.allergens as guest_allergens
         from cart_items i join dishes d on d.id = i.dish_id left join group_guests g on g.id = i.guest_id
        where i.user_id = $1 order by i.added_at, d.id`,
      [userId],
    );
    const restaurant = rows[0] ? await this.catalogue.restaurant(rows[0].restaurant_id, q) : null;
    const policy = buildPolicy(profile, { allergens: cart?.extra_allergens });
    const problems = restaurant
      ? rows.flatMap((d) => [...blockers(policy, restaurant, d), ...guestBlockers(d, d.guest_name, d.guest_allergens)])
      : [];
    const total = rows.reduce((sum, d) => sum + d.price * d.quantity, 0);
    return {
      version: cart?.version ?? 0,
      profile,
      restaurant,
      guests: guestsIn(rows),
      party: cart?.party ?? null,
      view: {
        restaurant: restaurant && {
          restaurant_id: restaurant.id,
          name: restaurant.name,
          cuisine: restaurant.cuisine,
          is_open: restaurant.is_open,
        },
        items: rows.map((d) => ({
          dish_id: d.id,
          name: d.name,
          quantity: d.quantity,
          price: d.price,
          line_total: d.price * d.quantity,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly,
          spice_level: d.spice_level,
          allergens: d.allergens,
          prep_minutes: d.prep_minutes,
          added_by: d.guest_name,
          guest_id: d.guest_id,
        })),
        item_count: rows.reduce((n, d) => n + d.quantity, 0),
        total,
        // The kitchen cooks in parallel, so the slowest dish sets the pace, then the rider travels.
        eta_minutes: restaurant
          ? Math.max(...rows.map((d) => d.prep_minutes)) + travelMinutes(distanceKm(restaurant, profile))
          : null,
        usual_budget: profile.budget,
        over_budget: profile.budget != null && total > profile.budget,
        avoiding_allergens: policy.allergens,
        problems: dedupe(problems),
      },
    };
  }

  async view(userId: string) {
    return (await this.load(userId)).view;
  }

  async add(userId: string, input: AddInput) {
    const { view, added } = await this.addAll(userId, [input], input);
    return { view, ...added[0]! };
  }

  /** Adds dishes together: if one is refused, none is added and the cart stays as it was. */
  async addAll(userId: string, dishes: { dish_id: string; quantity?: number }[], options: AddOptions = {}) {
    for (const { quantity = 1 } of dishes) assertQuantity(quantity, 1);
    const result = await this.db.tx(async (q) => {
      const [cart] = await q.query('select * from carts where user_id = $1 for update', [userId]);
      const profile = await this.auth.profile(userId, q);
      const kept = options.replace_cart ? [] : (cart!.extra_allergens as string[]);
      const extra = [...new Set([...kept, ...normalizeAllergens(options.exclude_allergens ?? [])])];
      const policy = buildPolicy(profile, { allergens: extra, vegOnly: options.veg_only });
      const [group] = await q.query(
        'select restaurant_id from group_orders where host_user_id = $1 and closed_at is null and expires_at > now()',
        [userId],
      );
      if (options.replace_cart && !group) await q.query('delete from cart_items where user_id = $1', [userId]);

      const added: { dish: Dish; quantity: number; now_in_cart: number }[] = [];
      for (const { dish_id, quantity = 1 } of dishes) {
        const dish = await this.catalogue.dish(dish_id, q);
        const restaurant = await this.catalogue.restaurant(dish.restaurant_id, q);
        const [stop] = [
          ...blockers(policy, restaurant, dish),
          ...guestBlockers(dish, options.guest?.name ?? null, options.guest?.allergens ?? null),
        ];
        if (stop) {
          throw new AppError(stop.code, stop.message, {
            dish_id: dish.id,
            hint: 'Do not retry this dish. Offer one with can_order: true instead.',
          });
        }
        await this.assertSameRestaurant(userId, restaurant.id, group?.restaurant_id, q);
        const [saved] = await q.query<{ quantity: number }>(
          `insert into cart_items (user_id, dish_id, guest_id, quantity) values ($1, $2, $3, $4)
           on conflict (user_id, dish_id, guest_id)
           do update set quantity = cart_items.quantity + excluded.quantity returning quantity`,
          [userId, dish.id, options.guest?.id ?? null, quantity],
        );
        if (saved!.quantity > rules.maxQuantityPerDish) {
          throw new AppError('INVALID_INPUT', `At most ${rules.maxQuantityPerDish} of one dish per order.`);
        }
        added.push({ dish, quantity, now_in_cart: saved!.quantity });
      }
      await q.query(
        `update carts set restaurant_id = $2, extra_allergens = $3, version = version + 1, updated_at = now(),
                party = case when $4::boolean then $5::jsonb else party end
          where user_id = $1`,
        [
          userId,
          added[0]!.dish.restaurant_id,
          extra,
          options.party !== undefined || options.replace_cart === true,
          options.party ? JSON.stringify(options.party) : null,
        ],
      );
      return { view: (await this.load(userId, q)).view, added };
    });
    this.bus.publish({ type: 'cart', userId });
    return result;
  }

  private async assertSameRestaurant(
    userId: string,
    restaurantId: string,
    groupRestaurant: string | undefined,
    q: Queryable,
  ) {
    const [line] = await q.query(
      'select d.restaurant_id from cart_items i join dishes d on d.id = i.dish_id where i.user_id = $1 limit 1',
      [userId],
    );
    const locked: string | undefined = groupRestaurant ?? line?.restaurant_id;
    if (!locked || locked === restaurantId) return;
    const current = await this.catalogue.restaurant(locked, q);
    throw new AppError(
      'CART_RESTAURANT_CONFLICT',
      `The cart already has items from ${current.name}. One order comes from one restaurant.`,
      {
        current_restaurant: { restaurant_id: current.id, name: current.name },
        hint: groupRestaurant
          ? 'A group order is open for that restaurant.'
          : 'Ask the user whether to start over, then call this again with replace_cart: true.',
      },
    );
  }

  /** Sets a line to an exact quantity; 0 removes it. Raising a quantity re-runs the guard. */
  async setQuantity(userId: string, dishIdRaw: string, quantity: number, guestId?: string): Promise<CartView> {
    assertQuantity(quantity, 0);
    const dishId = dishIdRaw.trim().toUpperCase();
    const view = await this.db.tx(async (q) => {
      await q.query('select 1 from carts where user_id = $1 for update', [userId]);
      const lines = await q.query(
        'select guest_id from cart_items where user_id = $1 and dish_id = $2 and ($3::uuid is null or guest_id = $3::uuid) order by guest_id nulls first',
        [userId, dishId, guestId ?? null],
      );
      if (!lines.length) {
        const { items } = (await this.load(userId, q)).view;
        const has = items.map((i) => `${i.quantity} × ${i.name} (${i.dish_id})`).join(', ');
        throw new AppError('NOT_FOUND', `${dishId} is not in the cart. ${has ? `It has ${has}.` : 'It is empty.'}`);
      }
      if (quantity === 0) {
        await q.query(
          'delete from cart_items where user_id = $1 and dish_id = $2 and ($3::uuid is null or guest_id = $3::uuid)',
          [userId, dishId, guestId ?? null],
        );
      } else {
        await q.query(
          'update cart_items set quantity = $3 where user_id = $1 and dish_id = $2 and guest_id is not distinct from $4::uuid',
          [userId, dishId, quantity, lines[0]!.guest_id],
        );
      }
      await this.touch(userId, q);
      const loaded = await this.load(userId, q);
      const [stop] = quantity > 0 ? loaded.view.problems : [];
      if (stop) throw new AppError(stop.code, stop.message);
      return loaded.view;
    });
    this.bus.publish({ type: 'cart', userId });
    return view;
  }

  async clear(userId: string): Promise<CartView> {
    await this.db.tx(async (q) => {
      await q.query('delete from cart_items where user_id = $1', [userId]);
      await this.touch(userId, q);
    });
    this.bus.publish({ type: 'cart', userId });
    return this.view(userId);
  }

  /** Any edit bumps the version. An empty cart also forgets its restaurant, one-off allergens and party. */
  async touch(userId: string, q: Queryable) {
    await q.query(
      `update carts c set version = version + 1, updated_at = now(),
         restaurant_id = case when exists (select 1 from cart_items i where i.user_id = c.user_id) then restaurant_id end,
         extra_allergens = case when exists (select 1 from cart_items i where i.user_id = c.user_id) then extra_allergens else '{}' end,
         party = case when exists (select 1 from cart_items i where i.user_id = c.user_id) then party end
       where user_id = $1`,
      [userId],
    );
  }
}

function guestsIn(rows: { guest_id: string | null; guest_name: string | null; guest_allergens: string[] | null }[]) {
  const guests = new Map(
    rows
      .filter((r) => r.guest_id && r.guest_allergens?.length)
      .map((r) => [r.guest_id, { name: r.guest_name!, allergens: r.guest_allergens! }]),
  );
  return [...guests.values()];
}

function assertQuantity(quantity: number, least: number) {
  if (Number.isInteger(quantity) && quantity >= least && quantity <= rules.maxQuantityPerDish) return;
  throw new AppError('INVALID_INPUT', `quantity must be a whole number from ${least} to ${rules.maxQuantityPerDish}.`);
}

function guestBlockers(dish: Dish, name: string | null, allergens: string[] | null): Blocker[] {
  const hits = allergenHits(allergens ?? [], dish);
  return hits.length
    ? [
        {
          code: 'ALLERGEN_BLOCKED',
          message: `${dish.name} contains ${hits.map(allergenLabel).join(' and ')}, which ${name} is allergic to.`,
        },
      ]
    : [];
}
const dedupe = (list: Blocker[]) => [...new Map(list.map((b) => [b.message, b])).values()];
