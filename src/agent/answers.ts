import { allergenLabel } from '../domain/allergens.ts';
import { overlap, tokens } from '../domain/text.ts';
import { baseName } from '../services/search.ts';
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

/** "Is the paneer spicy?", "does it have nuts?": answered from what the kitchen has labelled. */
export async function describeCart({ u, box, say }: TurnContext) {
  const cart = await loadCart(box);
  if (!cart.items.length) return say('Your cart is empty. Which dish do you mean?', 'Cart khali hai. Kaunsi dish?');
  if (/\b(?:calories?|ingredients?)\b/.test(u.text)) {
    return say('Kitchens tell us about allergens, spice, diet and price, but not about calories or ingredients.');
  }
  const meant = cart.items.filter((i) => overlap(u.food, tokens(i.name)) > 0);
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
