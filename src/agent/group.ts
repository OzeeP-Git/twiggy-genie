import { rupees } from '../domain/money.ts';
import type { Guests } from '../domain/party.ts';
import { matchesAll, tokens } from '../domain/text.ts';
import type { CartView } from '../services/cart.ts';
import type { MealPlan, PlanInput } from '../services/planner.ts';
import type { Understanding } from './language.ts';
import type { TurnContext } from './turn.ts';
import type { ChatState } from './toolbox.ts';

type Group = NonNullable<ChatState['group']>;

/** Same special needs, different number of people. */
function resize(guests: Guests[], people: number): Guests[] {
  const special = guests.filter((g) => g.diet || g.allergens?.length || g.max_spice != null);
  const named = special.reduce((sum, g) => sum + (g.count ?? 1), 0);
  return people > named ? [{ count: people - named }, ...special] : special;
}

/** What they said about this meal, as planner input. Limits and allergies are added by the toolbox. */
const wishes = (u: Understanding): Partial<PlanInput> => ({
  ...(u.food.length ? { query: u.food.join(' ') } : {}),
  ...(u.cuisine ? { cuisine: u.cuisine } : {}),
  ...(u.min_spice == null ? {} : { min_spice: u.min_spice }),
  ...(u.max_spice == null ? {} : { max_spice: u.max_spice }),
});

/** A new meal for several people, or the last one with a change. Null when the message is about something else. */
function changedPlan(u: Understanding, group: Group | null, cart: CartView): PlanInput | null {
  if (u.party) {
    const known = u.party.mixed || !group;
    const guests = known ? u.party.guests : resize(group.input.guests, u.party.people);
    return { ...(known ? {} : group.input), guests, ...wishes(u) };
  }
  if (!group || u.restaurant || u.food.length || u.unknown.length || !cart.items.length) return null;
  const { input } = group;
  const hottest = Math.max(...cart.items.map((i) => i.spice_level));
  if (u.intent === 'quantity' && u.quantity) return { ...input, guests: resize(input.guests, u.quantity) };
  if (u.intent === 'refine') {
    if (u.compare === 'cheaper') return { ...input, max_total: Math.floor(cart.total * 0.8) };
    if (u.compare === 'less_spicy') return { ...input, max_spice: Math.max(0, hottest - 1), min_spice: undefined };
    if (u.compare === 'more_spicy') return { ...input, min_spice: Math.min(5, hottest), max_spice: undefined };
    if (u.compare === 'faster') return { ...input, max_eta_minutes: Math.max(1, cart.eta_minutes! - 1) };
    return null;
  }
  const newLimit = u.max_total ?? u.max_eta ?? u.min_spice ?? u.max_spice ?? u.cuisine;
  const needs = u.exclude_allergens.length > 0 || u.veg_only || u.jain;
  return u.intent === 'order' && (newLimit != null || needs) ? { ...input, ...wishes(u) } : null;
}

/** Which of the plans on the table they mean: "the second one", "the meal from Spice Hub 9", "something else". */
function chosenPlan(u: Understanding, state: ChatState, cart: CartView): number | null {
  const plans = state.group?.plans;
  if (!plans?.length || state.options.length) return null;
  if (u.intent === 'choose') return (u.choice ?? 0) - 1;
  if (u.restaurant && !u.food.length) {
    const at = plans.findIndex((p) => matchesAll(tokens(u.restaurant!), tokens(p.restaurant_name)));
    return at < 0 ? null : at;
  }
  if (u.intent !== 'refine' || u.compare !== 'different') return null;
  const now = plans.findIndex((p) => p.restaurant_id === cart.restaurant?.restaurant_id);
  return (now + 1) % plans.length;
}

/**
 * Meals for several people. The server plans them, so the sums are right and everyone gets something they can eat.
 * Returns false when the message is not about such a meal.
 */
export async function groupMeal(ctx: TurnContext): Promise<boolean> {
  const { u, box, say, emit } = ctx;
  const { state } = box;
  if (!u.party && !state.group) return false;
  if (!box.cart) await box.call('view_cart');
  const cart = box.cart!;
  const choice = chosenPlan(u, state, cart);
  if (choice !== null) {
    if (state.group!.plans[choice]) await takePlan(ctx, choice);
    else say(`I only have ${state.group!.plans.length} plans. Which one?`);
    return true;
  }
  const input = changedPlan(u, state.group, cart);
  if (!input) return false;

  // Dishes they chose themselves are not thrown away without asking.
  const ours = (state.group !== null || !cart.items.length) && !u.asksOnly;
  const flags = ours ? { add_best_to_cart: true, replace_cart: cart.items.length > 0 } : {};
  const before = cart.total;
  let result = await box.call('plan_group_meal', { ...input, ...flags });
  if (u.compare === 'cheaper' && result.ok && !result.data.plans.length) {
    result = await box.call('plan_group_meal', { ...input, max_total: before - 1, ...flags });
    if (result.ok && !result.data.plans.length) {
      say(`${rupees(before)} is about the least it takes to feed ${result.data.people}, so I left it as it is.`);
      return true;
    }
  }
  if (!result.ok) {
    say(result.error.message);
    return true;
  }
  const [best] = result.data.plans as MealPlan[];
  const { people } = result.data;
  if (!best) {
    say(sorry(result.data.message));
    return true;
  }
  if (ours) return announce(ctx, best, people);
  state.asked = { kind: 'plan', turn: state.turn };
  const instead = cart.restaurant
    ? `Your cart still has dishes from ${cart.restaurant.name}. Shall I replace them with this?`
    : 'Shall I put that in your cart?';
  say(
    `For ${people} I would take ${dishes(best)} from ${best.restaurant_name}, ${rupees(best.total)} in all. ${instead}`,
  );
  emit({
    type: 'chips',
    chips: cart.restaurant ? ['Yes, replace it', 'No, keep my cart'] : ['Yes, please', 'No, thanks'],
  });
  return true;
}

/** Puts one of the plans in the cart instead of what is there. */
export async function takePlan(ctx: TurnContext, index: number) {
  const { box, say } = ctx;
  const { input, plans } = box.state.group!;
  const result = await box.call('plan_group_meal', {
    ...input,
    restaurant_id: plans[index]!.restaurant_id,
    add_best_to_cart: true,
    replace_cart: true,
  });
  if (!result.ok) return say(result.error.message);
  const [plan] = result.data.plans as MealPlan[];
  if (plan) announce(ctx, plan, result.data.people);
  else say(sorry(result.data.message));
}

function announce({ say }: TurnContext, plan: MealPlan, people: number) {
  say(
    `For ${people}, from ${plan.restaurant_name}: ${dishes(plan)}.`,
    `${people} logon ke liye ${plan.restaurant_name} se: ${dishes(plan)}.`,
  );
  return true;
}

const dishes = (plan: MealPlan) =>
  plan.items
    .map((i) => {
      const needs = i.for.filter((label) => label !== 'anyone');
      return `${i.quantity} × ${i.name}${needs.length ? ` (${needs.join('; ')})` : ''}`;
    })
    .join(', ');

/** The server's messages end with advice for assistants. People only need the first part. */
const sorry = (message: string) =>
  `${message
    .replace(/\s*(?:Tell the user|Offer)[\s\S]*$/, '')
    .trim()} Want me to try a higher limit, another cuisine, or two separate orders?`;
