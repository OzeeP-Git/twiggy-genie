import { rupees } from '../domain/money.ts';
import type { ToolName } from './schemas.ts';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line about what a tool call did, for Genie's trace and for the activity list in the profile. */
export function summarize(name: ToolName, d: any): string {
  switch (name) {
    case 'search_restaurants':
      return d.total_matching_dishes
        ? `${plural(d.total_matching_dishes, 'dish', 'dishes')} in ${plural(d.restaurants.length, 'restaurant')}`
        : 'Nothing fits';
    case 'get_menu': {
      const allowed = d.dishes.filter((x: { can_order: boolean }) => x.can_order).length;
      return `${d.restaurant.name}: ${allowed} of ${d.dishes.length} dishes allowed`;
    }
    case 'plan_group_meal': {
      const [best] = d.plans;
      if (!best) return `No plan for ${plural(d.people, 'person', 'people')}`;
      return `${best.restaurant_name} for ${d.people}: ${rupees(best.total)}`;
    }
    case 'add_to_cart':
      return `Added ${d.added.quantity} × ${d.added.name}`;
    case 'update_cart_item':
    case 'view_cart':
      return `${plural(d.cart.item_count, 'item')}, ${rupees(d.cart.total)}`;
    case 'preview_order':
      return `${rupees(d.total)}, about ${d.eta_minutes} min`;
    case 'place_order':
    case 'track_order':
    case 'cancel_order':
      return `${d.order.order_id}: ${d.order.status.toLowerCase().replace(/_/g, ' ')}`;
    case 'get_profile':
      return `${d.diet}, ${d.allergens.length ? `avoids ${d.allergens.join(', ')}` : 'no allergies'}, ${d.city}`;
  }
}
