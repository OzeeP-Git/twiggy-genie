import { allergenLabel, allergenPlural, normalizeAllergens } from '../domain/allergens.ts';
import { overlap, tokens } from '../domain/text.ts';
import type { CartView } from '../services/cart.ts';
import { baseName } from '../services/search.ts';
import type { Understanding } from './language.ts';
import { distinct, loadCart, type MenuDish, type TurnContext } from './turn.ts';

/** "What else do they have?": the best of the same menu. */
export async function moreFromHere({ box, say, emit }: TurnContext) {
  const { restaurant, items: chosen } = await loadCart(box);
  if (!restaurant) return say('Which restaurant do you mean? Tell me its name.', 'Kaunsa restaurant?');
  const menu = await box.call('get_menu', { restaurant_id: restaurant.restaurant_id });
  if (!menu.ok) return say(menu.error.message);
  const have = new Set(chosen.map((i) => baseName(i.name)));
  const good = (menu.data.dishes as MenuDish[])
    .filter((d) => d.can_order && !have.has(baseName(d.name)))
    .sort((a, b) => b.rating - a.rating)
    .map((d) => ({ ...d, restaurant_id: restaurant.restaurant_id, restaurant_name: restaurant.name }));
  box.state.options = distinct(good, 4);
  box.state.picked = null;
  if (!good.length) return say(`${restaurant.name} has nothing else that fits your diet and allergies.`);
  say(`The best of what else ${restaurant.name} has for you:`, `${restaurant.name} mein ye bhi achha hai:`);
  emit({ type: 'options', options: box.state.options });
}

/** The lines of the cart a question is about: the dish it names, or all of them. */
export function meantBy(u: Understanding, lines: CartView['items']) {
  const named = u.food.filter((word) => !normalizeAllergens([word]).some((a) => u.asks_allergens.includes(a)));
  return named.length ? lines.filter((i) => overlap(named, tokens(i.name)) > 0) : lines;
}

const list = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** Kitchens label a fixed set of allergens, so a missing label is an answer too. */
function readLabels({ u, box, say }: TurnContext, dishes: CartView['items']) {
  const asked = u.asks_allergens;
  const found = asked
    .map((a) => ({ what: allergenPlural(a), dishes: dishes.filter((d) => d.allergens.includes(a)).map((d) => d.name) }))
    .filter((f) => f.dishes.length);
  if (found.length) {
    const others = dishes.length > new Set(found.flatMap((f) => f.dishes)).size;
    return say(
      found.map((f) => `${list(f.dishes)} contain${f.dishes.length > 1 ? '' : 's'} ${f.what}.`).join(' ') +
        (others ? ' The kitchen lists none in the rest.' : ''),
      found.map((f) => `${f.dishes.join(' aur ')} mein ${f.what} hai.`).join(' ') + (others ? ' Baaki mein nahi.' : ''),
    );
  }
  // Whoever asks "is it nut free?" and hears yes would not want nuts in the next dish either.
  const keep = u.exclude_allergens.length > 0;
  if (keep) box.state.exclude_allergens = [...new Set([...box.state.exclude_allergens, ...asked])];
  const all = asked.map(allergenPlural);
  say(
    `The kitchen lists no ${all.join(' or ')} in ${dishes.length > 1 ? 'any of these dishes' : dishes[0]!.name}.${keep ? ' I will keep it that way.' : ''}`,
    `Kitchen ke label ke hisaab se ${dishes.length > 1 ? 'inme' : `${dishes[0]!.name} mein`} ${all.join(' ya ')} nahi hai.${keep ? ' Aage bhi dhyan rakhunga.' : ''}`,
  );
}

/** "Is the paneer spicy?", "does it have nuts?": answered from what the kitchen has labelled. */
export async function describeCart(ctx: TurnContext) {
  const { u, box, say } = ctx;
  const cart = await loadCart(box);
  if (!cart.items.length) return say('Your cart is empty. Which dish do you mean?', 'Cart khali hai. Kaunsi dish?');
  const meant = meantBy(u, cart.items);
  if (u.asks_allergens.length && meant.length) return readLabels(ctx, meant);
  if (/\b(?:calories?|ingredients?)\b/.test(u.text)) {
    return say('Kitchens tell us about allergens, spice, diet and price, but not about calories or ingredients.');
  }
  for (const i of meant.length ? meant : cart.items) {
    const allergens = i.allergens.map(allergenLabel).join(' and ');
    const kind = {
      veg: i.jain_friendly ? 'vegetarian and Jain-friendly' : 'vegetarian',
      egg: 'made with egg',
      nonveg: 'not vegetarian',
    };
    say(
      `${i.name}: spice ${i.spice_level} of 5, ${allergens ? `contains ${allergens}` : 'no labelled allergens'}, ${kind[i.veg_type]}.`,
    );
  }
}
