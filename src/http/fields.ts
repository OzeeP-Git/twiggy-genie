import * as z from 'zod';
import { APPROVALS } from '../services/auth.ts';

/** Pieces of request bodies that several endpoints share. */
export const profileFields = {
  diet: z.string().max(20).optional().describe('veg, jain, eggetarian or nonveg'),
  allergens: z.array(z.string().max(40)).max(20).optional().describe('For example ["peanut", "dairy"]'),
  budget: z.coerce
    .number()
    .positive()
    .max(100_000)
    .transform(Math.round)
    .nullish()
    .describe('What the person usually spends on an order, in rupees'),
  city: z.string().max(40).optional().describe('Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune'),
  area: z.string().max(40).nullish().describe('Part of town, for example Indiranagar'),
  address_line: z.string().max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
};
export const approval = z
  .enum(APPROVALS)
  .optional()
  .describe('When other assistants need the person’s own tap in Twiggy: chat (never), big (above ₹2,000), always');

export const accountFields = {
  email: z.email().max(200),
  password: z.string().min(8, 'use at least 8 characters').max(200),
  name: z.string().trim().min(1).max(80),
};

export const quantity = z.number().int();
export const allergenList = z.array(z.string().max(40)).max(20);
