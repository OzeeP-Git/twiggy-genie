import { randomBytes } from 'node:crypto';
import type { Db, Queryable } from '../db/index.ts';
import { config, rules } from '../config.ts';
import { AppError } from '../domain/errors.ts';
import { unverifiedAllergens } from '../domain/guard.ts';
import { normalizeAllergens, allergenHits, allergenLabel } from '../domain/allergens.ts';
import type { EventBus } from '../events.ts';
import type { CartService, CartView } from './cart.ts';
import { newSecret } from './auth.ts';

export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStatus = (typeof STATUSES)[number] | 'CANCELLED';
/** Simulator steps after placing at which each status is reached. */
const reachedAtStep: Record<(typeof STATUSES)[number], number> = { PLACED: 0, ACCEPTED: 1, PREPARING: 2, OUT_FOR_DELIVERY: 4, DELIVERED: 6 };
const cancellable: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING'];

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const orderId = () => `TWG-${[...randomBytes(8)].map((b) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 31]).join('')}`;

export interface OrderView {
  order_id: string; status: OrderStatus; restaurant: { restaurant_id: string; name: string }; total: number; eta_minutes: number;
  address: string; placed_at: string; cancellable: boolean;
  items: { dish_id: string; name: string; quantity: number; price: number; added_by: string | null }[];
  timeline: { status: string; at: string }[];
}
export interface PlaceInput { confirmation_id: string; second_confirmation_id?: string; accept_over_budget?: boolean }

export class OrderService {
  private readonly db: Db;
  private readonly carts: CartService;
  private readonly bus: EventBus;
  private timer: NodeJS.Timeout | undefined;
  constructor(db: Db, carts: CartService, bus: EventBus) { this.db = db; this.carts = carts; this.bus = bus; }

  /**
   * Freezes what the user is about to agree to and returns a single-use confirmation id for exactly that.
   * The id lives in the database, tied to user, cart version, total and expiry, so no wording in a prompt
   * (or in a restaurant description) can stand in for it.
   */
  async preview(userId: string, input: { max_total?: number; exclude_allergens?: string[] } = {}) {
    return this.db.tx(async (q) => {
      await q.query('select 1 from carts where user_id = $1 for update', [userId]);
      const { view, version, profile } = await this.carts.load(userId, q);
      this.assertOrderable(view);
      const extra = normalizeAllergens(input.exclude_allergens ?? []);
      const hit = view.items.find((i) => allergenHits(extra, i).length);
      if (hit) throw new AppError('ALLERGEN_BLOCKED', `${hit.name} contains ${allergenHits(extra, hit).map(allergenLabel).join(' and ')}. Remove it before ordering.`, { dish_id: hit.dish_id });
      if (input.max_total != null && view.total > input.max_total) {
        throw new AppError('BUDGET_EXCEEDED', `The cart is ${rupees(view.total)}, over the ${rupees(input.max_total)} limit the user gave. Swap or remove something, or ask the user. If they agree to pay ${rupees(view.total)}, call preview_order again without max_total.`, { total: view.total, max_total: input.max_total });
      }
      // A limit stated for this order replaces the default budget.
      const overBudget = input.max_total == null && view.over_budget;
      const highValue = view.total > rules.highValueRupees;
      const id = newSecret('cnf');
      const [row] = await q.query(
        `insert into confirmations (id, user_id, cart_version, total, over_budget, expires_at)
         values ($1, $2, $3, $4, $5, now() + $6 * interval '1 second') returning expires_at`,
        [id, userId, version, view.total, overBudget, config.confirmationTtlSeconds]);

      const warnings: string[] = [];
      if (highValue) warnings.push(`This order is ${rupees(view.total)}, above ${rupees(rules.highValueRupees)}. The user will be asked to confirm twice.`);
      if (overBudget) warnings.push(`This order is ${rupees(view.total - profile.budget!)} over the user's usual budget of ${rupees(profile.budget!)}. Tell them before asking for a yes.`);
      const unverified = unverifiedAllergens({ allergens: [...view.avoiding_allergens, ...extra] });
      if (unverified.length) warnings.push(`Restaurants do not label ${unverified.map(allergenLabel).join(', ')}. The user should check with ${view.restaurant!.name}.`);
      return {
        confirmation_id: id, expires_at: (row!.expires_at as Date).toISOString(),
        restaurant: view.restaurant!, items: view.items, total: view.total, eta_minutes: view.eta_minutes!,
        deliver_to: `${profile.address_line}, ${profile.city}`,
        over_budget: overBudget, budget: profile.budget, requires_second_confirmation: highValue, warnings,
        next_step: `Show this to the user and ask for a yes. If they have already said yes to this same cart and total, do not ask again. After a yes, call place_order with this confirmation_id${overBudget && !highValue ? ' and accept_over_budget: true' : ''}. Nothing has been ordered yet.`,
      };
    });
  }

  private assertOrderable(view: CartView) {
    if (!view.items.length) throw new AppError('CART_EMPTY', 'The cart is empty. Add a dish first.');
    const [problem] = view.problems;
    if (problem) throw new AppError(problem.code, `${problem.message} Remove it before ordering.`, { problems: view.problems.map((p) => p.message) });
  }

  async place(userId: string, input: PlaceInput): Promise<OrderView> {
    const id = input.confirmation_id?.trim();
    if (!id) throw new AppError('CONFIRMATION_REQUIRED', 'place_order needs a confirmation_id from preview_order.');
    // Asking a second time must be remembered, so that branch returns (and commits) instead of throwing.
    const outcome = await this.db.tx(async (q): Promise<{ placed: string } | { askAgain: AppError }> => {
      await q.query('select 1 from carts where user_id = $1 for update', [userId]);
      const [conf] = await q.query('select *, expires_at <= now() as expired from confirmations where id = $1 and user_id = $2 for update', [id, userId]);
      if (!conf) throw new AppError('CONFIRMATION_INVALID', 'That confirmation id is not valid. Call preview_order and show the user the result first.');
      if (conf.used_at) throw new AppError('CONFIRMATION_USED', `That confirmation id was already used for order ${conf.order_id}.`, { order_id: conf.order_id });
      if (conf.expired) throw new AppError('CONFIRMATION_EXPIRED', 'That confirmation id has expired. Call preview_order again and ask the user again.');
      const { view, version, profile } = await this.carts.load(userId, q);
      if (version !== conf.cart_version || view.total !== conf.total) {
        throw new AppError('CART_CHANGED', 'The cart or profile changed after the preview. Call preview_order again and show the user the new total.');
      }
      this.assertOrderable(view);

      if (view.total > rules.highValueRupees) {
        if (!conf.second_id || input.second_confirmation_id?.trim() !== conf.second_id) {
          const second = conf.second_id ?? newSecret('cnf2');
          await q.query('update confirmations set second_id = $2 where id = $1', [id, second]);
          return { askAgain: new AppError('SECOND_CONFIRMATION_REQUIRED',
            `Not placed yet. ${rupees(view.total)} is above ${rupees(rules.highValueRupees)}, so the user must confirm a second time. Ask them now, and only after another yes call place_order with both ids.`,
            { total: view.total, confirmation_id: id, second_confirmation_id: second }) };
        }
      } else if (conf.over_budget && !input.accept_over_budget) {
        return { askAgain: new AppError('OVER_BUDGET_CONFIRMATION_REQUIRED',
          `Not placed yet. ${rupees(view.total)} is over the user's budget of ${rupees(profile.budget ?? 0)}. Tell them, and if they agree call place_order again with accept_over_budget: true.`,
          { total: view.total, budget: profile.budget, confirmation_id: id }) };
      }

      const newId = orderId();
      await q.query(
        `insert into orders (id, user_id, restaurant_id, status, total, eta_minutes, address_line, city, next_status_at)
         values ($1, $2, $3, 'PLACED', $4, $5, $6, $7, now() + $8 * interval '1 second')`,
        [newId, userId, view.restaurant!.restaurant_id, view.total, view.eta_minutes, profile.address_line, profile.city, config.simStepSeconds]);
      for (const item of view.items) {
        await q.query('insert into order_items (order_id, dish_id, name, price, quantity, added_by) values ($1, $2, $3, $4, $5, $6)',
          [newId, item.dish_id, item.name, item.price, item.quantity, item.added_by]);
      }
      await q.query(`insert into order_events (order_id, status, at) select id, 'PLACED', placed_at from orders where id = $1`, [newId]);
      await q.query('update confirmations set used_at = now(), order_id = $2 where id = $1', [id, newId]);
      await q.query('delete from cart_items where user_id = $1', [userId]);
      await q.query('update group_orders set closed_at = now(), order_id = $2 where host_user_id = $1 and closed_at is null', [userId, newId]);
      await this.carts.touch(userId, q);
      return { placed: newId };
    });
    if ('askAgain' in outcome) throw outcome.askAgain;
    this.bus.publish({ type: 'cart', userId });
    this.bus.publish({ type: 'order', userId, orderId: outcome.placed, status: 'PLACED' });
    return this.get(userId, outcome.placed);
  }

  private async read(where: string, params: unknown[], q: Queryable = this.db): Promise<OrderView[]> {
    const orders = await q.query(`select o.*, r.name as restaurant_name from orders o join restaurants r on r.id = o.restaurant_id where ${where}`, params);
    if (!orders.length) return [];
    const ids = orders.map((o) => o.id);
    const items = await q.query('select * from order_items where order_id = any($1::text[]) order by dish_id', [ids]);
    const events = await q.query('select * from order_events where order_id = any($1::text[]) order by at', [ids]);
    return orders.map((o) => ({
      order_id: o.id, status: o.status, restaurant: { restaurant_id: o.restaurant_id, name: o.restaurant_name }, total: o.total, eta_minutes: o.eta_minutes,
      address: `${o.address_line}, ${o.city}`, placed_at: o.placed_at.toISOString(), cancellable: cancellable.includes(o.status),
      items: items.filter((i) => i.order_id === o.id).map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, price: i.price, added_by: i.added_by })),
      timeline: events.filter((e) => e.order_id === o.id).map((e) => ({ status: e.status, at: e.at.toISOString() })),
    }));
  }

  list(userId: string, limit = 20) { return this.read(`o.user_id = $1 order by o.placed_at desc limit ${Math.floor(limit)}`, [userId]); }

  /** Another user's order id looks exactly like one that does not exist. */
  async get(userId: string, id?: string): Promise<OrderView> {
    await this.advanceDue(userId);
    const [order] = id
      ? await this.read('o.user_id = $1 and o.id = $2', [userId, id.trim().toUpperCase()])
      : await this.read('o.user_id = $1 order by o.placed_at desc limit 1', [userId]);
    if (!order) throw new AppError('NOT_FOUND', id ? `No order ${id} on this account.` : 'There are no orders on this account yet.');
    return order;
  }

  async cancel(userId: string, id: string): Promise<OrderView> {
    await this.advanceDue(userId);
    const [row] = await this.db.query(
      `with changed as (
         update orders set status = 'CANCELLED', next_status_at = null
          where id = $1 and user_id = $2 and status = any($3::text[]) returning id)
       insert into order_events (order_id, status, at) select id, 'CANCELLED', now() from changed returning order_id`,
      [id.trim().toUpperCase(), userId, cancellable]);
    if (!row) {
      const order = await this.get(userId, id);
      throw new AppError('NOT_CANCELLABLE', order.status === 'CANCELLED' ? 'That order is already cancelled.'
        : `Order ${order.order_id} is ${order.status.toLowerCase().replace(/_/g, ' ')}, so it can no longer be cancelled.`, { status: order.status });
    }
    this.bus.publish({ type: 'order', userId, orderId: row.order_id, status: 'CANCELLED' });
    return this.get(userId, row.order_id);
  }

  /**
   * The simulator. State is derived from timestamps in the database, so it catches up after a restart
   * and runs both on a timer and whenever someone looks at an order.
   */
  async advanceDue(userId?: string) {
    const moved = await this.db.tx(async (q) => {
      const due = await q.query(
        `select id, user_id, status, placed_at from orders where next_status_at <= now() and ($1::uuid is null or user_id = $1::uuid) for update skip locked`, [userId ?? null]);
      const changes: { userId: string; orderId: string; status: OrderStatus }[] = [];
      for (const order of due) {
        const at = (status: (typeof STATUSES)[number]) => new Date(order.placed_at.getTime() + reachedAtStep[status] * config.simStepSeconds * 1000);
        let index = STATUSES.indexOf(order.status);
        while (index < STATUSES.length - 1 && at(STATUSES[index + 1]!) <= new Date()) {
          index++;
          await q.query('insert into order_events (order_id, status, at) values ($1, $2, $3) on conflict do nothing', [order.id, STATUSES[index], at(STATUSES[index]!)]);
          changes.push({ userId: order.user_id, orderId: order.id, status: STATUSES[index]! });
        }
        const next = STATUSES[index + 1];
        await q.query('update orders set status = $2, next_status_at = $3 where id = $1', [order.id, STATUSES[index], next ? at(next) : null]);
      }
      return changes;
    });
    for (const change of moved) this.bus.publish({ type: 'order', ...change });
  }

  startSimulator() {
    let busy = false;
    this.timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await this.advanceDue(); } catch (error) { console.error('simulator:', (error as Error).message); } finally { busy = false; }
    }, 1000);
    this.timer.unref();
  }
  stopSimulator() { clearInterval(this.timer); }
}
