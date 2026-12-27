import type { Db } from '../db/index.ts';
import { EventBus } from '../events.ts';
import { OAuthService } from '../oauth/service.ts';
import { ActivityService } from './activity.ts';
import { AllowanceService } from './allowance.ts';
import { AuthService } from './auth.ts';
import { CartService } from './cart.ts';
import { CatalogueService } from './catalogue.ts';
import { CheckoutService } from './checkout.ts';
import { GroupService } from './groups.ts';
import { LimitService } from './limits.ts';
import { OrderService } from './orders.ts';
import { planGroupMeal } from './planner.ts';
import { PreferenceService } from './preferences.ts';

/** All services on one database. Everything above this line (REST, MCP, Genie) goes through them. */
export function createServices(db: Db) {
  const bus = new EventBus();
  const auth = new AuthService(db);
  const catalogue = new CatalogueService(db);
  const carts = new CartService(db, auth, catalogue, bus);
  const orders = new OrderService(db, bus);
  const limits = new LimitService(db);
  return {
    db,
    bus,
    auth,
    catalogue,
    carts,
    orders,
    checkout: new CheckoutService(db, carts, orders, bus),
    preferences: new PreferenceService(db, auth),
    planner: planGroupMeal,
    groups: new GroupService(db, auth, carts, catalogue),
    oauth: new OAuthService(db),
    activity: new ActivityService(db),
    limits,
    allowance: new AllowanceService(db, limits),
  };
}
export type Services = ReturnType<typeof createServices>;
