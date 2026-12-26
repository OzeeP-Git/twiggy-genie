import { allergenHits, allergenLabel, isLabelled } from './allergens.ts';
import { dietAllows, dietLabel, type Diet, type VegType, stricterDiet } from './diet.ts';
import type { ErrorCode } from './errors.ts';

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}
export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}
/** What must hold for a dish to reach this person. Built from the saved profile, only ever made stricter. */
export interface Policy {
  diet: Diet;
  allergens: string[];
  city: string;
}
export interface Blocker {
  code: ErrorCode;
  message: string;
}

export function buildPolicy(
  profile: { diet: Diet; allergens: string[]; city: string },
  extra: { allergens?: string[]; diet?: Diet; vegOnly?: boolean; jainOnly?: boolean } = {},
): Policy {
  let diet = stricterDiet(profile.diet, extra.diet ?? 'nonveg');
  if (extra.vegOnly) diet = stricterDiet(diet, 'veg');
  if (extra.jainOnly) diet = 'jain';
  return { diet, allergens: [...new Set([...profile.allergens, ...(extra.allergens ?? [])])], city: profile.city };
}

/**
 * The single place that decides whether a dish may be ordered. Search, menus, cart edits, previews and
 * order placement all call this, so there is no path (REST, MCP, Genie, group link) around it.
 */
export function blockers(policy: Policy, restaurant: Restaurant, dish: Dish): Blocker[] {
  const out: Blocker[] = [];
  const hits = allergenHits(policy.allergens, dish);
  if (hits.length) {
    out.push({
      code: 'ALLERGEN_BLOCKED',
      message: `${dish.name} contains ${hits.map(allergenLabel).join(' and ')}, which this profile must avoid. It cannot be added.`,
    });
  }
  if (!dietAllows(policy.diet, dish)) {
    const why =
      dish.veg_type === 'nonveg'
        ? 'contains meat or fish'
        : dish.veg_type === 'egg' && policy.diet !== 'nonveg'
          ? 'contains egg'
          : 'is not Jain-friendly';
    out.push({
      code: 'DIET_BLOCKED',
      message: `${dish.name} ${why}, which does not fit a ${dietLabel[policy.diet]} diet. It cannot be added.`,
    });
  }
  if (!restaurant.is_open)
    out.push({ code: 'RESTAURANT_CLOSED', message: `${restaurant.name} is closed and is not taking orders.` });
  if (restaurant.city !== policy.city) {
    out.push({
      code: 'OUT_OF_DELIVERY_AREA',
      message: `${restaurant.name} is in ${restaurant.city} and does not deliver to ${policy.city}.`,
    });
  }
  return out;
}

/** Allergens the dataset has no label for. We match names, but the person should double-check. */
export const unverifiedAllergens = (policy: Pick<Policy, 'allergens'>) =>
  policy.allergens.filter((a) => !isLabelled(a));
