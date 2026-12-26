import { randomBytes, randomUUID } from 'node:crypto';
import type { Db } from '../db/index.ts';
import { AppError } from '../domain/errors.ts';
import { personName } from '../domain/sanitize.ts';
import { normalizeAllergens } from '../domain/allergens.ts';
import { hashToken, newSecret, type AuthService } from './auth.ts';
import type { CartService } from './cart.ts';
import type { CatalogueService } from './catalogue.ts';

/** Friends add dishes to the host's cart from a link. Only the host can order, and every add passes the same guard. */
export class GroupService {
  private readonly db: Db;
  private readonly auth: AuthService;
  private readonly carts: CartService;
  private readonly catalogue: CatalogueService;
  constructor(db: Db, auth: AuthService, carts: CartService, catalogue: CatalogueService) {
    this.db = db;
    this.auth = auth;
    this.carts = carts;
    this.catalogue = catalogue;
  }

  async open(hostId: string, restaurantId?: string) {
    await this.db.query(
      'update group_orders set closed_at = now() where host_user_id = $1 and closed_at is null and expires_at <= now()',
      [hostId],
    );
    const current = await this.current(hostId);
    if (current) return current;
    const cart = await this.carts.view(hostId);
    const id = cart.restaurant?.restaurant_id ?? restaurantId;
    if (!id)
      throw new AppError('CART_EMPTY', 'Add one dish first, so friends know which restaurant you are ordering from.');
    const restaurant = await this.catalogue.restaurant(id);
    if (!restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed.`);
    const code = randomBytes(9).toString('base64url');
    await this.db.query(
      `insert into group_orders (code, host_user_id, restaurant_id, expires_at) values ($1, $2, $3, now() + interval '3 hours')`,
      [code, hostId, restaurant.id],
    );
    return { code, restaurant_name: restaurant.name };
  }

  async current(hostId: string) {
    const [row] = await this.db.query<{ code: string; restaurant_name: string }>(
      `select g.code, r.name as restaurant_name from group_orders g join restaurants r on r.id = g.restaurant_id
        where g.host_user_id = $1 and g.closed_at is null and g.expires_at > now()`,
      [hostId],
    );
    return row ?? null;
  }

  async close(hostId: string) {
    await this.db.query('update group_orders set closed_at = now() where host_user_id = $1 and closed_at is null', [
      hostId,
    ]);
  }

  private async group(code: string) {
    const [row] = await this.db.query(
      `select g.*, u.name as host_name, (g.closed_at is not null or g.expires_at <= now()) as closed, o.status as order_status
         from group_orders g join users u on u.id = g.host_user_id left join orders o on o.id = g.order_id where g.code = $1`,
      [code],
    );
    if (!row) throw new AppError('NOT_FOUND', 'This group order link is not valid.');
    return row;
  }

  /** What a friend sees. The host's address, email and allergies stay private; blocked dishes are just unavailable. */
  async view(code: string) {
    const group = await this.group(code);
    const host = await this.auth.profile(group.host_user_id);
    const { restaurant, dishes } = await this.catalogue.menu(host, group.restaurant_id);
    const cart = await this.carts.view(group.host_user_id);
    return {
      code,
      host_name: group.host_name as string,
      closed: group.closed as boolean,
      order_status: (group.order_status ?? null) as string | null,
      restaurant: {
        restaurant_id: restaurant.restaurant_id,
        name: restaurant.name,
        cuisine: restaurant.cuisine,
        rating: restaurant.rating,
      },
      dishes: dishes.filter((d) => d.can_order).map(({ blocked_reasons: _b, can_order: _c, ...d }) => d),
      items: group.closed
        ? []
        : cart.items.map((i) => ({
            dish_id: i.dish_id,
            name: i.name,
            quantity: i.quantity,
            line_total: i.line_total,
            added_by: i.added_by ?? group.host_name,
            guest_id: i.guest_id,
          })),
      total: group.closed ? 0 : cart.total,
    };
  }

  async join(code: string, givenName: string, allergens: string[]) {
    const name = personName(givenName);
    if (!name) throw new AppError('INVALID_INPUT', 'Please enter just your name.');
    const group = await this.group(code);
    if (group.closed) throw new AppError('GROUP_CLOSED', 'This group order is closed.');
    const [{ count } = { count: 0 }] = await this.db.query<{ count: number }>(
      'select count(*)::int as count from group_guests where code = $1',
      [code],
    );
    if (count >= 30) throw new AppError('GROUP_CLOSED', 'This group order is full.');
    const id = randomUUID(),
      token = newSecret('twg_guest');
    await this.db.query(
      'insert into group_guests (id, code, name, allergens, token_hash) values ($1, $2, $3, $4, $5)',
      [id, code, name, normalizeAllergens(allergens), hashToken(token)],
    );
    return { guest_id: id, name, token };
  }

  private async guest(code: string, token: string) {
    const [row] = await this.db.query('select * from group_guests where code = $1 and token_hash = $2', [
      code,
      hashToken(token),
    ]);
    if (!row) throw new AppError('UNAUTHENTICATED', 'Join the group order first.');
    const group = await this.group(code);
    if (group.closed) throw new AppError('GROUP_CLOSED', 'This group order is closed.');
    return {
      hostId: group.host_user_id as string,
      guest: { id: row.id as string, name: row.name as string, allergens: row.allergens as string[] },
    };
  }

  async addItem(code: string, token: string, dishId: string, quantity: number) {
    const { hostId, guest } = await this.guest(code, token);
    await this.carts.add(hostId, { dish_id: dishId, quantity, guest });
    return this.view(code);
  }
  async removeItem(code: string, token: string, dishId: string) {
    const { hostId, guest } = await this.guest(code, token);
    await this.carts.setQuantity(hostId, dishId, 0, guest.id);
    return this.view(code);
  }
}
