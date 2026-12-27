import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { ALLERGENS } from '../domain/allergens.ts';
import { AppError } from '../domain/errors.ts';
import type { Scope } from '../services/auth.ts';
import { streetAddress } from '../services/auth.ts';
import type { Actor } from '../services/checkout.ts';
import type { Services } from '../services/index.ts';
import { logError } from '../log.ts';
import type { ToolName } from './schemas.ts';

/** Everything a tool may use: the services, and whose account it works on. */
export interface ToolContext {
  services: Services;
  userId: string;
  actor: Actor;
  canOrder: boolean;
}
interface ToolSpec {
  title: string;
  description: string;
  scope: Scope;
  hints: ToolAnnotations;
  /** Adds the bill that is waiting for a yes, if there is one, for assistants that have forgotten it. */
  remindsOfBill?: boolean;
  /** Apps that can show it get an interactive card next to the text answer. */
  card?: boolean;
  run(args: any, context: ToolContext): Promise<object>;
}

const read: ToolAnnotations = { readOnlyHint: true };
const change: ToolAnnotations = { readOnlyHint: false, destructiveHint: false };

/** Without this, a model asked "does it have nuts?" cannot tell a dish without nuts from one nobody checked. */
const labels = `Kitchens label ${ALLERGENS.join(', ')}. If one of these is missing in a dish's allergens, the kitchen lists none in it. They label nothing else.`;

/**
 * The tools, in the order a model reads them. No business rules here: every tool calls the same services as the web
 * app. Many apps show a model only these descriptions, so each one says when to use the tool and what to do next.
 */
export const tools: Record<ToolName, ToolSpec> = {
  search_restaurants: {
    title: 'Search restaurants and dishes',
    description:
      'Find dishes this user can order right now, grouped by restaurant. Results already respect the saved diet and allergies and prefer what fits the usual budget. If nothing fits, the reply says why and lists safe alternatives: offer those, and do not add one without asking.',
    scope: 'read',
    hints: read,
    remindsOfBill: true,
    async run(args, { services: s, userId }) {
      const [profile, taste] = await Promise.all([s.auth.profile(userId), s.preferences.taste(userId)]);
      return s.catalogue.search(profile, args, { useSavedBudget: true, taste });
    },
  },
  get_menu: {
    title: 'Get a menu',
    description: `All dishes of one restaurant, for example to find its best rated or most expensive one. can_order is false, with the reasons, for dishes this user cannot have. ${labels}`,
    scope: 'read',
    hints: read,
    remindsOfBill: true,
    run: async (args, { services: s, userId }) =>
      s.catalogue.menu(await s.auth.profile(userId), args.restaurant_id, args),
  },
  plan_group_meal: {
    title: 'Plan a meal for several people',
    description:
      'Choose dishes from one restaurant for two or more people, including people with their own diet or allergies, and keep the total within a limit. Use it for "dinner for four", "two of us are Jain" or "feed six for ₹1,500". The server does the arithmetic and checks every dish. For several portions of one dish the user named, use search_restaurants instead.',
    scope: 'read',
    hints: change,
    async run({ add_best_to_cart, replace_cart, ...input }, { services: s, userId, canOrder }) {
      const profile = await s.auth.profile(userId);
      if (input.restaurant_id) input.restaurant_id = (await s.catalogue.restaurant(input.restaurant_id)).id;
      const plan = s.planner(await s.catalogue.entries(profile), profile, input);
      const [best] = plan.plans;
      if (!add_best_to_cart || !best) return { ...plan, cart: null };
      if (!canOrder) throw new AppError('FORBIDDEN', 'This connection may look at menus but not change the cart.');
      const { view } = await s.carts.addAll(userId, best.items, {
        replace_cart,
        exclude_allergens: input.exclude_allergens,
        party: input.guests,
      });
      return { ...plan, cart: view };
    },
  },
  add_to_cart: {
    title: 'Add a dish to the cart',
    description:
      "Put a dish in the cart. The server refuses dishes with one of the user's allergens or against their diet, closed restaurants and other cities. The user cannot waive this in the chat, only in their Twiggy profile. One restaurant per cart.",
    scope: 'order',
    hints: change,
    async run(args, { services: s, userId }) {
      const { view, dish, quantity, now_in_cart } = await s.carts.add(userId, { ...args, guest: undefined });
      return {
        added: { dish_id: dish.id, name: dish.name, quantity, now_in_cart },
        note:
          now_in_cart > quantity
            ? `${now_in_cart - quantity} of this dish were already in the cart, so there are ${now_in_cart} now. If the user did not ask for more, set it back to ${now_in_cart - quantity} with update_cart_item. If they had just said yes to the bill, then call preview_order: the same cart gives the same confirmation_id back, ready for place_order.`
            : null,
        cart: view,
      };
    },
  },
  update_cart_item: {
    title: 'Change a quantity or remove a dish',
    description:
      'Set the exact quantity of a dish that is already in the cart, for example for "make it two". 0 removes it. To swap a dish, add the new one first and then set the old one to 0.',
    scope: 'order',
    hints: { ...change, idempotentHint: true },
    run: async (args, { services: s, userId }) => ({
      cart: await s.carts.setQuantity(userId, args.dish_id, args.quantity),
    }),
  },
  view_cart: {
    title: 'View the cart',
    description: `The cart with its total, delivery estimate and anything that stands in the way of ordering. ${labels}`,
    scope: 'read',
    hints: read,
    remindsOfBill: true,
    run: async (_args, { services: s, userId }) => ({ cart: await s.carts.view(userId) }),
  },
  preview_order: {
    title: 'Preview the order',
    description:
      'Get the final bill for the cart and the confirmation_id that place_order needs. Nothing is ordered. Show the bill to the user and ask for a yes. Previewing an unchanged cart again returns the same id; any change to the cart voids it.',
    scope: 'order',
    hints: { ...change, idempotentHint: true },
    card: true,
    run: (args, { services: s, userId }) => s.checkout.preview(userId, args),
  },
  place_order: {
    title: 'Place the order',
    description:
      'Order the previewed cart. Call it as soon as the user has said yes to the preview, without previewing or asking again. Above ₹2,000 the user has to agree twice: the first call is refused and returns a second_confirmation_id. Then stop, ask the user once more, and call with both ids after their second yes.',
    scope: 'order',
    hints: { readOnlyHint: false, destructiveHint: true },
    card: true,
    run: async (args, { services: s, userId, actor }) => ({ order: await s.checkout.place(userId, args, actor) }),
  },
  track_order: {
    title: 'Track an order',
    description:
      'Status and timeline of an order: placed, accepted, preparing, out for delivery, delivered or cancelled.',
    scope: 'read',
    hints: read,
    card: true,
    run: async (args, { services: s, userId }) => ({ order: await s.orders.get(userId, args.order_id) }),
  },
  cancel_order: {
    title: 'Cancel an order',
    description:
      'Cancel an order that has not left the restaurant yet. It cannot be undone, so only when the user tells you to. If they ask whether they still can, look at cancellable in track_order, answer, and ask them.',
    scope: 'order',
    hints: { readOnlyHint: false, destructiveHint: true },
    run: async (args, { services: s, userId }) => ({ order: await s.orders.cancel(userId, args.order_id) }),
  },
  get_profile: {
    title: 'Get the user profile',
    description:
      'Diet, allergies, usual budget, address, taste and usual orders. Not needed before searching: the server applies all of it by itself. Read-only: only the user can change it, in the Twiggy app.',
    scope: 'read',
    hints: read,
    async run(_args, { services: s, userId }) {
      const [profile, usuals, taste, [user]] = await Promise.all([
        s.auth.profile(userId),
        s.preferences.usuals(userId),
        s.preferences.summary(userId),
        s.db.query('select name from users where id = $1', [userId]),
      ]);
      return {
        name: user!.name,
        diet: profile.diet,
        allergens: profile.allergens,
        usual_budget: profile.budget,
        budget_note:
          'What this user usually spends on an order. A guide, not a limit: if a request costs more, go ahead and tell them the total.',
        city: profile.city,
        address: `${streetAddress(profile)}, ${profile.city}`,
        taste,
        usuals,
      };
    },
  },
};

/** An answer the model can read and act on. Anything unexpected is logged here and kept vague there. */
export function describeError(name: string, error: unknown) {
  if (error instanceof AppError) return error.toJSON();
  logError(`mcp ${name}`, error);
  return { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' };
}
