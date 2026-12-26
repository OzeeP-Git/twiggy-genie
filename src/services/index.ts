import type { Db } from '../db/index.ts';
import { EventBus } from '../events.ts';
import { AuthService } from './auth.ts';
import { CartService } from './cart.ts';
import { CatalogueService } from './catalogue.ts';
import { GroupService } from './groups.ts';
import { OrderService } from './orders.ts';
import { PreferenceService } from './preferences.ts';

export function createServices(db: Db) {
  const bus = new EventBus();
  const auth = new AuthService(db);
  const catalogue = new CatalogueService(db);
  const carts = new CartService(db, auth, catalogue, bus);
  const orders = new OrderService(db, carts, bus);
  const preferences = new PreferenceService(db, auth);
  const groups = new GroupService(db, auth, carts, catalogue);
  return { db, bus, auth, catalogue, carts, orders, preferences, groups };
}
export type Services = ReturnType<typeof createServices>;
