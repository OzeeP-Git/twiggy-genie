import * as z from 'zod';
import type { Request } from 'express';
import type { Services } from '../../services/index.ts';
import { endpoint } from '../endpoint.ts';
import { allergenList, quantity } from '../fields.ts';

const friends = { max: 120, seconds: 60, by: 'address' as const, message: 'Too many requests. Wait a minute.' };
const guestToken = (req: Request) => String(req.headers['x-guest-token'] ?? '');

/** Group orders: the host opens one, friends add dishes from a link without an account. */
export const groupEndpoints = (s: Services) => [
  endpoint({
    method: 'post',
    path: '/api/group',
    tag: 'Group orders',
    summary: 'Open the cart to friends',
    access: 'user',
    body: z.object({ restaurant_id: z.string().max(20).optional() }),
    status: 201,
    run: ({ me, body }) => s.groups.open(me.id, body.restaurant_id),
  }),
  endpoint({
    method: 'delete',
    path: '/api/group',
    tag: 'Group orders',
    summary: 'Close it to friends',
    access: 'user',
    run: ({ me }) => s.groups.close(me.id),
  }),
  endpoint({
    method: 'get',
    path: '/api/group/:code',
    tag: 'Group orders',
    summary: 'What a friend with the link sees',
    access: 'public',
    limit: friends,
    run: ({ params }) => s.groups.view(params.code!),
  }),
  endpoint({
    method: 'post',
    path: '/api/group/:code/join',
    tag: 'Group orders',
    summary: 'Join with a name and allergies; returns the token for X-Guest-Token',
    access: 'public',
    limit: friends,
    body: z.object({ name: z.string().trim().min(1).max(40), allergens: allergenList.default([]) }),
    status: 201,
    run: ({ params, body }) => s.groups.join(params.code!, body.name, body.allergens),
  }),
  endpoint({
    method: 'post',
    path: '/api/group/:code/items',
    tag: 'Group orders',
    summary: 'Add a dish as a friend',
    access: 'public',
    limit: friends,
    body: z.object({ dish_id: z.string().max(20), quantity: quantity.default(1) }),
    run: ({ req, params, body }) => s.groups.addItem(params.code!, guestToken(req), body.dish_id, body.quantity),
  }),
  endpoint({
    method: 'delete',
    path: '/api/group/:code/items/:dishId',
    tag: 'Group orders',
    summary: 'Take back a dish as a friend',
    access: 'public',
    limit: friends,
    run: ({ req, params }) => s.groups.removeItem(params.code!, guestToken(req), params.dishId!),
  }),
];
