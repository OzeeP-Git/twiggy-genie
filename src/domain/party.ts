import { allergenHits, allergenPlural, normalizeAllergens } from './allergens.ts';
import { dietAllows, dietLabel, parseDiet, type Diet, type VegType } from './diet.ts';
import { AppError } from './errors.ts';

/** People who eat by the same rules. Leave everything out for someone without special needs. */
export interface Guests {
  count?: number;
  diet?: string;
  allergens?: string[];
  max_spice?: number;
}
/** One person at the table. */
export interface Seat {
  label: string;
  diet: Diet;
  allergens: string[];
  max_spice: number;
}
interface Portion {
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: readonly string[];
  spice_level: number;
}

const MAX_PEOPLE = 30;
const ANYONE = 'anyone';

export function seatsFor(guests: Guests[]): Seat[] {
  const seats: Seat[] = [];
  for (const { count = 1, max_spice = 5, ...needs } of guests) {
    const diet = needs.diet ? parseDiet(needs.diet) : 'nonveg';
    const allergens = normalizeAllergens(needs.allergens ?? []);
    const words = [
      ...(diet === 'nonveg' ? [] : [dietLabel[diet]]),
      ...allergens.map((a) => `no ${allergenPlural(a)}`),
      ...(max_spice < 3 ? ['mild'] : []),
    ];
    const seat = { label: words.join(', ') || ANYONE, diet, allergens, max_spice };
    for (let i = 0; i < count && seats.length <= MAX_PEOPLE; i++) seats.push(seat);
  }
  if (!seats.length || seats.length > MAX_PEOPLE) {
    throw new AppError('INVALID_INPUT', `Say how many people are eating, from 1 to ${MAX_PEOPLE}.`);
  }
  return seats;
}

export const suitsSeat = (seat: Seat, dish: Portion) =>
  dish.spice_level <= seat.max_spice && dietAllows(seat.diet, dish) && allergenHits(seat.allergens, dish).length === 0;

/** Who is left without a dish of their own? Every portion feeds one person, so this is a matching problem. */
export function withoutDish(seats: Seat[], items: (Portion & { quantity: number })[]): Seat[] {
  const portions = items.flatMap((item) => Array.from({ length: Math.min(item.quantity, seats.length) }, () => item));
  const eaterOf = portions.map(() => -1);
  /** Finds a portion for this person, asking someone else to take another one if that helps. */
  const serve = (person: number, asked: Set<number>): boolean => {
    for (const [i, portion] of portions.entries()) {
      if (asked.has(i) || !suitsSeat(seats[person]!, portion)) continue;
      asked.add(i);
      if (eaterOf[i]! < 0 || serve(eaterOf[i]!, asked)) {
        eaterOf[i] = person;
        return true;
      }
    }
    return false;
  };
  // The hardest to please choose first, so that they are the last to be left out.
  const order = seats.map((_, i) => i).sort((a, b) => choices(seats[a]!, items) - choices(seats[b]!, items));
  return order.filter((person) => !serve(person, new Set())).map((person) => seats[person]!);
}
const choices = (seat: Seat, items: Portion[]) => items.filter((item) => suitsSeat(seat, item)).length;

/** The special needs around the table, each once: ["Jain", "no dairy"]. */
export const needsOf = (seats: Seat[]) => [...new Set(seats.map((s) => s.label).filter((label) => label !== ANYONE))];
