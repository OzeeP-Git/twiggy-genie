import { overlap, tokens } from '../domain/text.ts';
import type { Understanding } from './language.ts';
import { isFood } from './words.ts';

export interface CartBrief {
  items: { dish_id: string; name: string; quantity: number }[];
}
export interface Question {
  question: string;
  chips: string[];
}

/**
 * Ask or act? Act when the message pins down at least one thing we can search on, or says "you choose".
 * Ask when acting would mean guessing what "it" is. Never ask two clarifying questions in a row: if the
 * answer is still vague, make a sensible pick, because nothing is ordered without a preview and a yes anyway.
 */
export function clarify(u: Understanding, cart: CartBrief, askedLastTurn: boolean): Question | null {
  const names = cart.items.map((i) => i.name);
  const pointsAt = (words: string[]) => cart.items.filter((i) => overlap(words, tokens(i.name)) > 0);
  const unclear = names.length > 1 && !lineAt(cart.items, u.position) && pointsAt(u.target).length !== 1;

  const missing = u.target.filter(isFood);
  if (names.length && missing.length && !pointsAt(missing).length && u.intent !== 'order') {
    return {
      question: `There is no ${missing.join(' ')} in your cart, only ${names.join(', ')}. What should I change?`,
      chips: names,
    };
  }

  if (u.intent === 'quantity' || u.intent === 'more') {
    if (!names.length)
      return {
        question: `Happy to, but your cart is empty. What would you like ${u.intent === 'more' ? 'more' : (u.quantity ?? 2)} of?`,
        chips: ['Something spicy', 'Something light', 'Street food'],
      };
    if (unclear) return { question: `Which one: ${list(names)}?`, chips: names };
    return null;
  }
  if (u.intent === 'swap' || u.intent === 'refine' || u.intent === 'remove') {
    if (!names.length)
      return {
        question: 'Your cart is empty, so there is nothing to change yet. What are you in the mood for?',
        chips: ['Something spicy', 'South Indian', 'A dessert'],
      };
    if (unclear)
      return {
        question: `Which one should I ${u.intent === 'remove' ? 'remove' : 'change'}: ${list(names)}?`,
        chips: names,
      };
    return null;
  }
  // A meal for a group is planned, not asked about: the plans are the options to choose from.
  if (u.intent !== 'order') return null;

  const specific =
    u.food.length ||
    u.unknown.length ||
    u.cuisine ||
    u.restaurant ||
    u.light ||
    u.rank ||
    u.jain ||
    u.vegan ||
    u.compare ||
    u.max_total ||
    u.max_price ||
    u.max_eta ||
    u.min_spice != null ||
    u.max_spice != null;
  if (specific || u.openEnded || askedLastTurn) return null;
  return {
    question: u.meal
      ? `What kind of ${u.meal} are you after?`
      : 'What are you in the mood for: a cuisine, a dish, or just something spicy or light?',
    chips: ['Something spicy', 'South Indian', 'Biryani', 'Something light', 'You choose'],
  };
}

/** "One more idli" when the cart has none: they want one, not more of something else. */
export const wantsNew = (u: Understanding, cart: CartBrief) =>
  (u.quantity ?? 1) > 0 &&
  u.target.some(isFood) &&
  !cart.items.some((i) => overlap(u.target.filter(isFood), tokens(i.name)) > 0);

/** "the first one", "the last dish": by place in the cart. */
export const lineAt = <T>(lines: T[], position: number | null): T | undefined =>
  position === null ? undefined : lines.at(position > 0 ? position - 1 : position);

const list = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
