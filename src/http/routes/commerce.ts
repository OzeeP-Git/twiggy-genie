import * as z from 'zod';
import type { Services } from '../../services/index.ts';
import { SORT_BY } from '../../services/search.ts';
import { suggest } from '../../services/suggestions.ts';
import { endpoint } from '../endpoint.ts';
import { allergenList, quantity } from '../fields.ts';

const flag = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();
const number = z.coerce.number();
const search = z.object({
  query: z.string().max(120).optional().describe('Dish, cuisine or restaurant name'),
  cuisine: z.string().max(40).optional(),
  veg_only: flag,
  max_price: number.positive().optional().describe('For one dish, in rupees'),
  max_total: number.positive().optional().describe('For the whole order, divided by portions'),
  portions: number.int().min(1).max(50).optional(),
  min_rating: number.min(0).max(5).optional().describe('Of the restaurant'),
  max_eta_minutes: number.positive().optional().describe('Preparation plus travel to the person'),
  min_spice: number.int().min(0).max(5).optional(),
  max_spice: number.int().min(0).max(5).optional(),
  exclude_allergens: z
    .string()
    .max(200)
    .transform((list) => list.split(','))
    .optional()
    .describe('Comma-separated, on top of the saved ones'),
  include_closed: flag,
  sort_by: z.enum(SORT_BY).optional(),
  limit: number.int().min(1).max(20).optional(),
  dishes_per_restaurant: number.int().min(1).max(25).optional(),
});

/** Restaurants, menus, the cart and orders. */
export const commerceEndpoints = (s: Services) => [
  endpoint({
    method: 'get',
    path: '/api/restaurants',
    tag: 'Restaurants',
    summary: 'Search restaurants and dishes near the person',
    access: 'user',
    query: search,
    run: async ({ me, query }) => s.catalogue.search(await s.auth.profile(me.id), query),
  }),
  endpoint({
    method: 'get',
    path: '/api/restaurants/:id/menu',
    tag: 'Restaurants',
    summary: 'Full menu, marking what the person cannot have',
    access: 'user',
    run: async ({ me, params }) => s.catalogue.menu(await s.auth.profile(me.id), params.id!),
  }),
  endpoint({
    method: 'get',
    path: '/api/suggestions',
    tag: 'Restaurants',
    summary: 'An idea for right now, from the time, the weather and past orders',
    access: 'user',
    async run({ me }) {
      const profile = await s.auth.profile(me.id);
      const [suggestion, usuals] = await Promise.all([suggest(s.catalogue, profile), s.preferences.usuals(me.id)]);
      return { suggestion, usual: usuals.find((u) => u.available) ?? null };
    },
  }),

  endpoint({
    method: 'get',
    path: '/api/cart',
    tag: 'Cart',
    summary: 'The cart and any open group order',
    access: 'user',
    run: async ({ me }) => ({ cart: await s.carts.view(me.id), group: await s.groups.current(me.id) }),
  }),
  endpoint({
    method: 'post',
    path: '/api/cart/items',
    tag: 'Cart',
    summary: 'Add a dish',
    access: 'user',
    body: z.object({
      dish_id: z.string().max(20),
      quantity: quantity.optional(),
      replace_cart: z.boolean().optional(),
      exclude_allergens: allergenList.optional(),
    }),
    run: async ({ me, body }) => ({ cart: (await s.carts.add(me.id, body)).view }),
  }),
  endpoint({
    method: 'patch',
    path: '/api/cart/items/:dishId',
    tag: 'Cart',
    summary: 'Set the quantity of a dish; 0 removes it',
    access: 'user',
    body: z.object({ quantity, guest_id: z.uuid().optional() }),
    run: async ({ me, params, body }) => ({
      cart: await s.carts.setQuantity(me.id, params.dishId!, body.quantity, body.guest_id),
    }),
  }),
  endpoint({
    method: 'delete',
    path: '/api/cart',
    tag: 'Cart',
    summary: 'Empty the cart',
    access: 'user',
    run: async ({ me }) => ({ cart: await s.carts.clear(me.id) }),
  }),

  endpoint({
    method: 'post',
    path: '/api/orders/preview',
    tag: 'Orders',
    summary: 'Get the bill and a confirmation id for this exact cart',
    access: 'user',
    body: z.object({ max_total: z.number().positive().optional() }),
    run: ({ me, body }) => s.checkout.preview(me.id, body),
  }),
  endpoint({
    method: 'post',
    path: '/api/orders',
    tag: 'Orders',
    summary: 'Order the previewed cart',
    access: 'user',
    body: z.object({
      confirmation_id: z.string().max(100).default(''),
      second_confirmation_id: z.string().max(100).optional(),
      accept_over_budget: z.boolean().optional(),
    }),
    status: 201,
    async run({ me, caller, body }) {
      const actor = caller.kind === 'session' ? undefined : ({ kind: 'assistant', name: caller.name } as const);
      return { order: await s.checkout.place(me.id, body, actor) };
    },
  }),
  endpoint({
    method: 'get',
    path: '/api/orders',
    tag: 'Orders',
    summary: 'The last 20 orders',
    access: 'user',
    run: async ({ me }) => ({ orders: await s.orders.list(me.id) }),
  }),
  endpoint({
    method: 'get',
    path: '/api/orders/:id',
    tag: 'Orders',
    summary: 'One order with its timeline',
    access: 'user',
    run: async ({ me, params }) => ({ order: await s.orders.get(me.id, params.id) }),
  }),
  endpoint({
    method: 'post',
    path: '/api/orders/:id/cancel',
    tag: 'Orders',
    summary: 'Cancel an order that has not left the restaurant',
    access: 'user',
    run: async ({ me, params }) => ({ order: await s.orders.cancel(me.id, params.id) }),
  }),
  endpoint({
    method: 'post',
    path: '/api/orders/:id/again',
    tag: 'Orders',
    summary: 'Put the dishes of a past order in the cart',
    access: 'user',
    body: z.object({ replace_cart: z.boolean().optional() }),
    async run({ me, params, body }) {
      const { items } = await s.orders.get(me.id, params.id);
      const own = items.filter((i) => !i.added_by);
      return { cart: (await s.carts.addAll(me.id, own.length ? own : items, body)).view };
    },
  }),
];
