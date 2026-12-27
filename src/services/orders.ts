import { logError } from '../log.ts';
import { randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { AppError } from '../domain/errors.ts';
import type { EventBus } from '../events.ts';

const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
type LiveStatus = (typeof STATUSES)[number];
type OrderStatus = LiveStatus | 'CANCELLED';

/** Simulator steps after placing at which each status is reached. */
const reachedAtStep: Record<LiveStatus, number> = {
  PLACED: 0,
  ACCEPTED: 1,
  PREPARING: 2,
  OUT_FOR_DELIVERY: 4,
  DELIVERED: 6,
};
const cancellable: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING'];

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // nothing that looks like something else
export const newOrderId = () => `TWG-${[...randomBytes(8)].map((b) => LETTERS[b % LETTERS.length]).join('')}`;

export interface OrderView {
  order_id: string;
  status: OrderStatus;
  restaurant: { restaurant_id: string; name: string };
  total: number;
  eta_minutes: number;
  address: string;
  placed_at: string;
  placed_via: string;
  cancellable: boolean;
  items: { dish_id: string; name: string; quantity: number; price: number; added_by: string | null }[];
  timeline: { status: string; at: string }[];
}

/** Orders after they are placed: reading, cancelling and the delivery simulator. */
export class OrderService {
  private readonly db: Db;
  private readonly bus: EventBus;
  private timer: NodeJS.Timeout | undefined;
  constructor(db: Db, bus: EventBus) {
    this.db = db;
    this.bus = bus;
  }

  private async read(where: string, params: unknown[]): Promise<OrderView[]> {
    const orders = await this.db.query(
      `select o.*, r.name as restaurant_name from orders o join restaurants r on r.id = o.restaurant_id where ${where}`,
      params,
    );
    if (!orders.length) return [];
    const ids = orders.map((o) => o.id);
    const [items, events] = await Promise.all([
      this.db.query('select * from order_items where order_id = any($1::text[]) order by dish_id', [ids]),
      this.db.query('select * from order_events where order_id = any($1::text[]) order by at', [ids]),
    ]);
    return orders.map((o) => ({
      order_id: o.id,
      status: o.status,
      restaurant: { restaurant_id: o.restaurant_id, name: o.restaurant_name },
      total: o.total,
      eta_minutes: o.eta_minutes,
      address: `${o.address_line}, ${o.city}`,
      placed_at: o.placed_at.toISOString(),
      placed_via: o.placed_via,
      cancellable: cancellable.includes(o.status),
      items: items
        .filter((i) => i.order_id === o.id)
        .map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, price: i.price, added_by: i.added_by })),
      timeline: events.filter((e) => e.order_id === o.id).map((e) => ({ status: e.status, at: e.at.toISOString() })),
    }));
  }

  async list(userId: string, limit = 20) {
    await this.advanceDue(userId);
    return this.read(`o.user_id = $1 order by o.placed_at desc limit ${Math.floor(limit)}`, [userId]);
  }

  /** The latest order, or the one named. Another user's order id looks exactly like one that does not exist. */
  async get(userId: string, id?: string): Promise<OrderView> {
    await this.advanceDue(userId);
    const [order] = id
      ? await this.read('o.user_id = $1 and o.id = $2', [userId, id.trim().toUpperCase()])
      : await this.read('o.user_id = $1 order by o.placed_at desc limit 1', [userId]);
    if (order) return order;
    throw new AppError(
      'NOT_FOUND',
      id ? `No order ${id} on this account.` : 'There are no orders on this account yet.',
    );
  }

  async cancel(userId: string, id?: string): Promise<OrderView> {
    const { order_id } = await this.get(userId, id);
    const [row] = await this.db.query(
      `with changed as (
         update orders set status = 'CANCELLED', next_status_at = null
          where id = $1 and user_id = $2 and status = any($3::text[]) returning id)
       insert into order_events (order_id, status, at) select id, 'CANCELLED', now() from changed returning order_id`,
      [order_id, userId, cancellable],
    );
    const order = await this.get(userId, order_id);
    if (!row) {
      const state = order.status.toLowerCase().replace(/_/g, ' ');
      throw new AppError(
        'NOT_CANCELLABLE',
        order.status === 'CANCELLED'
          ? 'That order is already cancelled.'
          : `Order ${order_id} is ${state}, so it can no longer be cancelled.`,
        { status: order.status },
      );
    }
    this.bus.publish({ type: 'order', userId, orderId: order_id, status: 'CANCELLED' });
    return order;
  }

  /**
   * The simulator. State is derived from timestamps in the database, so it catches up after a restart
   * and runs both on a timer and whenever someone looks at an order.
   */
  async advanceDue(userId?: string) {
    const moved = await this.db.tx(async (q) => {
      const due = await q.query(
        `select id, user_id, status, placed_at from orders
          where next_status_at <= now() and ($1::uuid is null or user_id = $1::uuid) for update skip locked`,
        [userId ?? null],
      );
      const changes: { userId: string; orderId: string; status: OrderStatus }[] = [];
      for (const order of due) {
        const at = (status: LiveStatus) =>
          new Date(order.placed_at.getTime() + reachedAtStep[status] * config.simStepSeconds * 1000);
        let index = STATUSES.indexOf(order.status);
        while (index < STATUSES.length - 1 && at(STATUSES[index + 1]!) <= new Date()) {
          index++;
          await q.query('insert into order_events (order_id, status, at) values ($1, $2, $3) on conflict do nothing', [
            order.id,
            STATUSES[index],
            at(STATUSES[index]!),
          ]);
          changes.push({ userId: order.user_id, orderId: order.id, status: STATUSES[index]! });
        }
        const next = STATUSES[index + 1];
        await q.query('update orders set status = $2, next_status_at = $3 where id = $1', [
          order.id,
          STATUSES[index],
          next ? at(next) : null,
        ]);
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
      try {
        await this.advanceDue();
      } catch (error) {
        logError('simulator', error);
      } finally {
        busy = false;
      }
    }, 1000);
    this.timer.unref();
  }
  stopSimulator() {
    clearInterval(this.timer);
  }
}
