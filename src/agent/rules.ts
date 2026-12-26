import { matchesAll, overlap, tokens } from '../domain/text.ts';
import { allergenLabel } from '../domain/allergens.ts';
import { baseName } from '../services/catalogue.ts';
import type { CartLine, CartView } from '../services/cart.ts';
import type { Usual } from '../services/preferences.ts';
import type { Understanding } from './language.ts';
import type { Emit, Option, Toolbox } from './toolbox.ts';

/** What an engine gets to work with. Showing the preview and asking for the yes is done by genie.ts afterwards. */
export interface TurnContext { u: Understanding; box: Toolbox; emit: Emit; say: (english: string, hinglish?: string) => void }

type MenuDish = Omit<Option, 'restaurant_id' | 'restaurant_name'> & { can_order: boolean };

/**
 * Genie without a language model: the same tools, limits and gates, with plain code choosing the calls.
 * It is what runs when no API key is configured and when the provider fails mid-conversation.
 */
export async function runRules(ctx: TurnContext): Promise<void> {
  const { u, box, say, emit } = ctx;
  const state = box.state;
  switch (u.intent) {
    case 'greet': {
      const profile = await box.call('get_profile');
      const usual: Usual | undefined = profile.ok ? profile.data.usuals.find((x: Usual) => x.available) : undefined;
      if (usual) {
        say(`Hi ${profile.ok ? profile.data.name.split(' ')[0] : ''}! Your usual from ${usual.restaurant_name} (${items(usual)})? Or tell me what you feel like.`,
          `Namaste! Wahi usual ${usual.restaurant_name} se (${items(usual)})? Ya batao kya khana hai.`);
        emit({ type: 'chips', chips: ['My usual', 'Something spicy', 'Something light'] });
      } else {
        say('Hi! Tell me what you feel like eating: a dish, a cuisine, a budget, or how fast you need it.', 'Namaste! Batao kya khana hai: dish, cuisine, budget ya kitni jaldi chahiye.');
        emit({ type: 'chips', chips: ['Something spicy under ₹300', 'South Indian breakfast', 'A dessert'] });
      }
      return;
    }
    case 'thanks': return say('Any time. Enjoy your meal!', 'Khushi hui! Mazze se khao.');
    case 'help': return say('Tell me what to order, for example "something spicy under ₹300 in 30 minutes". I can change quantities, swap dishes, track or cancel an order. I always show you the order and wait for your yes.');
    case 'no':
      if (state.pending) { state.pending = null; return say('Okay, I have not ordered anything. Your cart is saved. Want to change something?', 'Theek hai, order nahi kiya. Cart saved hai. Kuch badalna hai?'); }
      state.options = [];
      return say('No problem. Tell me when you want something.', 'Koi baat nahi. Jab chahiye ho batana.');
    case 'show_cart': {
      const cart = await loadCart(box);
      if (!cart.items.length) return say('Your cart is empty.', 'Cart khali hai.');
      box.dirty = true; // ends the turn with a fresh preview
      return say(`From ${cart.restaurant!.name}:`);
    }
    case 'clear': {
      const cart = await loadCart(box);
      for (const line of cart.items) await box.call('update_cart_item', { dish_id: line.dish_id, quantity: 0 });
      return say('Cart cleared. What would you like instead?', 'Cart khali kar diya. Ab kya mangwana hai?');
    }
    case 'track': {
      const result = await box.call('track_order');
      if (!result.ok) return say(result.error.message);
      const o = result.data.order;
      return say(`Your order from ${o.restaurant.name} is ${o.status.toLowerCase().replace(/_/g, ' ')}.`, `${o.restaurant.name} ka order: ${o.status.toLowerCase().replace(/_/g, ' ')}.`);
    }
    case 'cancel_order': {
      if (state.pending) { state.pending = null; return say('Okay, I will not place it. Your cart is saved.', 'Theek hai, order nahi kar raha. Cart saved hai.'); }
      const latest = await box.call('track_order');
      if (!latest.ok) return say(latest.error.message);
      const result = await box.call('cancel_order', { order_id: latest.data.order.order_id });
      return say(result.ok ? `Cancelled ${result.data.order.order_id} from ${result.data.order.restaurant.name}.` : result.error.message);
    }
    case 'usual': return orderUsual(ctx);
    case 'choose': {
      const option = state.options[(u.choice ?? 0) - 1];
      if (!option) return say(state.options.length ? `I only listed ${state.options.length}. Which one?` : 'I have not listed any options yet. What would you like to eat?');
      return takeOption(ctx, option);
    }
    case 'quantity': case 'more': case 'remove': case 'swap': case 'refine': return editCart(ctx);
    default: return newOrder(ctx);
  }
}

const items = (usual: Usual) => usual.items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name)).join(', ');
const loadCart = async (box: Toolbox): Promise<CartView> => {
  if (!box.cart) { const r = await box.call('view_cart'); if (!r.ok) throw new Error(r.error.message); }
  return box.cart!;
};

async function orderUsual({ u, box, say, emit }: TurnContext) {
  const profile = await box.call('get_profile');
  const usuals: Usual[] = profile.ok ? profile.data.usuals : [];
  const named = u.restaurant ? tokens(u.restaurant) : [];
  const usual = usuals.find((x) => (named.length ? overlap(named, tokens(x.restaurant_name)) > 0 : x.available));
  if (!usual) {
    say(usuals.length ? 'I cannot repeat that one: it is closed or no longer fits your profile. What else would you like?' : 'You have not ordered with me yet, so I do not know your usual. What are you in the mood for?');
    return emit({ type: 'chips', chips: ['Something spicy', 'Biryani', 'Something light'] });
  }
  if (!usual.available) return say(`${usual.restaurant_name} cannot take that order right now. Want something similar from somewhere else?`);
  const cart = await loadCart(box);
  if (cart.items.length && cart.restaurant!.restaurant_id !== usual.restaurant_id) return say(`Your cart has items from ${cart.restaurant!.name}. Say "clear cart" and then "my usual" to switch.`);
  for (const item of usual.items) {
    const added = await box.call('add_to_cart', { dish_id: item.dish_id, quantity: item.quantity });
    if (!added.ok) return say(added.error.message);
  }
  say(`Your usual from ${usual.restaurant_name}: ${items(usual)}.`, `Aapka usual ${usual.restaurant_name} se: ${items(usual)}.`);
}

/** The user picked something from a list they were shown, price included, so a price limit no longer applies. */
export async function takeOption({ box, say }: TurnContext, option: Option) {
  const state = box.state;
  const quantity = state.quantity ?? 1;
  if (state.limits.max_total != null && option.price * quantity > state.limits.max_total) delete state.limits.max_total;
  if (state.picked) {
    const cart = await loadCart(box);
    if (cart.items.some((i) => i.dish_id === state.picked)) await box.call('update_cart_item', { dish_id: state.picked, quantity: 0 });
    state.picked = null;
  }
  const result = await box.call('add_to_cart', { dish_id: option.dish_id, quantity });
  if (!result.ok && result.error.code === 'CART_RESTAURANT_CONFLICT') return askToReplace(box, say, option, quantity, result.error.current_restaurant as { name: string });
  if (!result.ok) return say(result.error.message);
  state.quantity = null; state.options = [];
  say(`${quantity > 1 ? `${quantity} × ` : ''}${option.name} from ${option.restaurant_name}, good choice.`, `${option.name}, badhiya choice!`);
}

function askToReplace(box: Toolbox, say: TurnContext['say'], dish: Option, quantity: number, current: { name: string }) {
  box.state.asked = { kind: 'replace', dish_id: dish.dish_id, name: dish.name, quantity, turn: box.state.turn };
  say(`${dish.name} is from ${dish.restaurant_name}, but your cart is from ${current.name}, and one order comes from one restaurant. Start a new cart with ${quantity > 1 ? `${quantity} × ` : ''}${dish.name} (₹${dish.price * quantity})?`,
    `${dish.name} ${dish.restaurant_name} se hai, par cart ${current.name} ka hai. Naya cart banau (₹${dish.price * quantity})?`);
}

async function editCart({ u, box, say, emit }: TurnContext) {
  const cart = await loadCart(box);
  const line = (u.target.length ? cart.items.find((i) => overlap(u.target, tokens(i.name)) > 0) : undefined) ?? cart.items[0]!;
  if (u.intent === 'quantity' || u.intent === 'more') {
    const quantity = u.intent === 'more' ? Math.max(0, line.quantity + (u.quantity ?? 1)) : u.quantity!;
    const result = await box.call('update_cart_item', { dish_id: line.dish_id, quantity });
    if (result.ok && quantity === 0) return say(`Removed ${line.name}. What would you like instead?`);
    return say(result.ok ? `${quantity} × ${line.name} it is.` : result.error.message, result.ok ? `${quantity} × ${line.name}, ho gaya.` : undefined);
  }
  if (u.intent === 'remove') {
    const result = await box.call('update_cart_item', { dish_id: line.dish_id, quantity: 0 });
    if (!result.ok) return say(result.error.message);
    return say(result.data.cart.items.length ? `Removed ${line.name}.` : `Removed ${line.name}. Your cart is empty now. What would you like instead?`);
  }
  return swapLine({ u, box, say, emit }, cart, line);
}

/** "swap the paneer for something less spicy": same restaurant first, so the rest of the cart can stay. */
async function swapLine({ u, box, say, emit }: TurnContext, cart: CartView, line: CartLine) {
  const wanted = tokens(u.replacement ?? '').filter((w) => !/^(less|more|spicy|spicier|mild|milder|cheaper|faster|else|different|other|another|one|veg|less|not|too|lighter|light)$/.test(w));
  const menu = await box.call('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
  if (!menu.ok) return say(menu.error.message);
  const inCart = new Set(cart.items.map((i) => i.dish_id));
  const others = cart.total - line.line_total;
  const limit = box.state.limits.max_total ?? Infinity;
  const travel = menu.data.restaurant.travel_minutes as number;
  const fits = (menu.data.dishes as MenuDish[]).filter((d) => d.can_order && !inCart.has(d.dish_id) && baseName(d.name) !== baseName(line.name)
    && (!wanted.length || matchesAll(wanted, tokens(d.name))) && others + d.price * line.quantity <= limit
    && (u.compare !== 'less_spicy' || d.spice_level < line.spice_level) && (u.compare !== 'more_spicy' || d.spice_level > line.spice_level)
    && (u.compare !== 'cheaper' || d.price < line.price) && (u.compare !== 'faster' || d.eta_minutes < line.prep_minutes + travel)
    && (u.max_spice == null || d.spice_level <= u.max_spice) && (u.min_spice == null || d.spice_level >= u.min_spice)
    && (box.state.limits.max_eta == null || d.eta_minutes <= box.state.limits.max_eta));
  const best = fits.sort((a, b) => (u.compare === 'faster' ? a.eta_minutes - b.eta_minutes : 0) || b.rating - a.rating || a.price - b.price)[0];
  if (!best) {
    const what = u.compare === 'different' ? 'nothing else' : u.compare ? `nothing ${u.compare.replace('_', ' ')} than ${line.name}` : `no ${u.replacement}`;
    const sorry = `${cart.restaurant!.name} has ${what} that fits your diet and limits, so I left your cart as it was.`;
    if (cart.items.length > 1) return say(sorry);
    // The only item can move to another kitchen, so show what is out there. Choosing one replaces it.
    const elsewhere = await box.call('search_restaurants', JSON.parse(JSON.stringify({
      query: wanted.join(' ') || undefined, limit: 20, dishes_per_restaurant: 3, sort_by: u.compare === 'cheaper' ? 'price' : u.compare === 'faster' ? 'eta' : undefined,
      max_price: u.compare === 'cheaper' ? line.price - 1 : undefined, max_spice: u.compare === 'less_spicy' ? Math.max(0, line.spice_level - 1) : undefined, min_spice: u.compare === 'more_spicy' ? Math.min(5, line.spice_level + 1) : undefined,
    })));
    const options = elsewhere.ok ? distinct(elsewhere.data.restaurants.filter((r: { cuisine: string }) => wanted.length || r.cuisine !== 'Desserts')
      .flatMap((r: { restaurant_id: string; name: string; matching_dishes: MenuDish[] }) => r.matching_dishes.map((d) => ({ ...d, restaurant_id: r.restaurant_id, restaurant_name: r.name }))), 3) : [];
    if (!options.length) return say(sorry);
    Object.assign(box.state, { options, picked: line.dish_id, quantity: line.quantity, asked: { kind: 'choose', turn: box.state.turn } });
    say(`${sorry} Other kitchens do. Want one of these instead?`);
    return emit({ type: 'options', options });
  }
  // Add first: if it is refused, the cart is unchanged.
  const added = await box.call('add_to_cart', { dish_id: best.dish_id, quantity: line.quantity });
  if (!added.ok) return say(added.error.message);
  await box.call('update_cart_item', { dish_id: line.dish_id, quantity: 0 });
  const why = u.compare === 'less_spicy' || u.compare === 'more_spicy' ? ` (spice ${best.spice_level}/5 instead of ${line.spice_level}/5)` : u.compare === 'cheaper' ? ` (₹${best.price} instead of ₹${line.price})` : '';
  say(`Swapped ${line.name} for ${best.name}${why}.`, `${line.name} hata ke ${best.name} daal diya${why}.`);
}

/** Several dishes in one message: they must come from one kitchen, so look for a restaurant that has them all. */
async function severalDishes({ u, box, say }: TurnContext): Promise<boolean> {
  const wanted = u.dishes.slice(0, 5);
  if (wanted.length < 2 || (await loadCart(box)).items.length) return false;
  const menus = await Promise.all(wanted.map((d) => box.call('search_restaurants', { query: d.food.join(' '), limit: 20, dishes_per_restaurant: 25 })));
  let best: { name: string; total: number; rating: number; picks: MenuDish[] } | null = null;
  for (const r of menus[0]!.ok ? menus[0]!.data.restaurants : []) {
    const picks = menus.map((m) => (m.ok ? m.data.restaurants.find((x: { restaurant_id: string }) => x.restaurant_id === r.restaurant_id)?.matching_dishes[0] : undefined) as MenuDish | undefined);
    if (picks.some((p) => !p)) continue;
    const found = { name: r.name as string, rating: picks.reduce((n, p) => n + p!.rating, 0), total: picks.reduce((n, p, i) => n + p!.price * wanted[i]!.quantity, 0), picks: picks as MenuDish[] };
    if (found.total <= (box.state.limits.max_total ?? Infinity) && (!best || found.rating > best.rating)) best = found;
  }
  if (!best) return false;
  for (const [i, pick] of best.picks.entries()) {
    const added = await box.call('add_to_cart', { dish_id: pick.dish_id, quantity: wanted[i]!.quantity });
    if (!added.ok) { say(added.error.message); return true; }
  }
  say(`${best.name} has all of that.`, `${best.name} mein sab mil gaya.`);
  return true;
}

async function newOrder(ctx: TurnContext) {
  const { u, box, say, emit } = ctx;
  if (!u.restaurant && await severalDishes(ctx)) return;
  const state = box.state;
  const quantity = u.quantity ?? state.quantity ?? 1;

  // Did they name one of the options just offered?
  const words = [...u.food, ...tokens(u.text).filter((w) => /^(large|regular|combo|special)$/.test(w))];
  const named = state.options.filter((o) => (words.length > 0 && matchesAll(words, tokens(o.name))) && (!u.restaurant || matchesAll(tokens(u.restaurant), tokens(o.restaurant_name))));
  if (named[0] && (named.length === 1 || u.restaurant)) {
    state.quantity = quantity;
    return takeOption({ u, box, say, emit }, named.find((o) => tokens(o.name).length === words.length) ?? named[0]);
  }

  const cart = await loadCart(box);
  const startOver = /\b(instead|actually|rather|forget (?:it|that))\b/.test(u.text);
  const limit = state.limits.max_total;
  const maxPrice = u.max_price ?? (limit != null ? Math.floor(limit / quantity) : undefined);
  const dish = u.food.length ? u.food : u.unknown;
  const thing = dish.join(' ') || u.cuisine || u.restaurant || 'that';

  if (cart.items.length && !u.restaurant && !startOver && (dish.length || u.cuisine)) {
    const menu = await box.call('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
    const match = menu.ok && (menu.data.dishes as MenuDish[]).filter((d) => d.can_order && matchesAll(dish, tokens(d.name)) && (limit == null || cart.total + d.price * quantity <= limit)).sort((a, b) => b.rating - a.rating)[0];
    if (match) {
      const added = await box.call('add_to_cart', { dish_id: match.dish_id, quantity });
      return say(added.ok ? `Added ${quantity > 1 ? `${quantity} × ` : ''}${match.name}.` : added.error.message);
    }
  }

  const search: Record<string, unknown> = {
    query: [...(u.jain ? ['jain'] : []), ...(u.restaurant ? tokens(u.restaurant) : dish)].join(' ') || undefined,
    cuisine: u.restaurant ? undefined : u.cuisine ?? (u.light && !dish.length ? 'Healthy' : undefined),
    max_price: maxPrice, max_eta_minutes: state.limits.max_eta, min_spice: state.limits.min_spice, max_spice: state.limits.max_spice,
    sort_by: u.cheap ? 'price' : u.compare === 'faster' ? 'eta' : undefined,
    limit: 20, dishes_per_restaurant: u.restaurant ? 25 : 4,
  };
  if (u.restaurant) search.query = u.restaurant;
  let result = await box.call('search_restaurants', JSON.parse(JSON.stringify(search)));
  if (result.ok && !result.data.total_matching_dishes && u.light && !u.cuisine && !dish.length && !u.restaurant) {
    // Not every city has a Healthy kitchen. Mild food from anywhere is still light.
    result = await box.call('search_restaurants', JSON.parse(JSON.stringify({ ...search, cuisine: undefined, max_spice: 1 })));
  }
  if (!result.ok) return say(result.error.message);
  const found = result.data;

  if (u.restaurant && found.matched_by !== 'restaurant_name' && found.did_you_mean.length) {
    const names = found.did_you_mean.map((r: { name: string }) => r.name);
    say(`I could not find "${titleCase(u.restaurant)}" in ${found.applied.city}. Did you mean ${names.length > 1 ? 'one of these' : names[0]}?`, `"${titleCase(u.restaurant)}" ${found.applied.city} mein nahi mila. Inme se koi?`);
    return emit({ type: 'chips', chips: names.map((n: string) => `Order from ${n}`) });
  }

  const wantsDessert = u.cuisine === 'Desserts' || dish.length > 0 || u.restaurant != null;
  let options: Option[] = found.restaurants
    .filter((r: { cuisine: string }) => wantsDessert || r.cuisine !== 'Desserts')
    .flatMap((r: { restaurant_id: string; name: string; matching_dishes: MenuDish[] }) => r.matching_dishes.map((d) => ({ ...d, restaurant_id: r.restaurant_id, restaurant_name: r.name })));
  if (u.restaurant && u.food.length) options = options.filter((d) => matchesAll(u.food, tokens(d.name)));

  if (!options.length) {
    const alternatives = distinct(found.alternatives as Option[], 3);
    state.options = alternatives; state.picked = null; state.quantity = quantity;
    say(`${explainNothing(found, thing, limit)}${alternatives.length ? ` ${closest(found, alternatives)}` : ' Want to try something else?'}`);
    if (alternatives.length) emit({ type: 'options', options: alternatives });
    return;
  }

  // Prefer the usual budget when no limit was given, but never hide a dish just because it is dearer.
  const profileBudget = cart.budget ?? Infinity;
  const pick = (limit == null && u.max_price == null && options.find((o) => o.price * quantity <= profileBudget)) || options[0]!;
  const added = await box.call('add_to_cart', { dish_id: pick.dish_id, quantity, ...(startOver && cart.items.length ? { replace_cart: true } : {}) });
  if (!added.ok) {
    if (added.error.code === 'CART_RESTAURANT_CONFLICT') return askToReplace(box, say, pick, quantity, added.error.current_restaurant as { name: string });
    return say(added.error.message);
  }
  state.quantity = null;
  state.picked = pick.dish_id;
  state.options = distinct(options.filter((o) => baseName(o.name) !== baseName(pick.name)), 3);
  const facts = [`rated ${pick.rating}`, ...(state.limits.min_spice != null ? [`spice ${pick.spice_level}/5`] : []), `about ${pick.eta_minutes} min`];
  say(`I picked ${pick.name} from ${pick.restaurant_name} (${facts.join(', ')}).`, `${pick.restaurant_name} se ${pick.name} chuna hai (${facts.join(', ')}).`);
  if (state.options.length) emit({ type: 'options', options: state.options });
}

function distinct(options: Option[], n: number): Option[] {
  const seen = new Set<string>();
  return options.filter((o) => { const k = baseName(o.name); return !seen.has(k) && seen.add(k); }).slice(0, n);
}

function explainNothing(found: any, thing: string, limit: number | undefined): string {
  const { excluded, applied, matched_by } = found;
  if (matched_by === 'none') return `No one in ${applied.city} has ${thing.toLowerCase()} on the menu.`;
  const reasons: string[] = [];
  if (excluded.allergen) reasons.push(`contains ${applied.allergens_excluded.map(allergenLabel).join(' or ')}, which you avoid`);
  if (excluded.diet) reasons.push(`does not fit a ${applied.diet} diet`);
  if (excluded.closed) reasons.push('is from a restaurant that is closed right now');
  if (excluded.price) reasons.push(`costs more than ₹${limit ?? applied.max_price}`);
  if (excluded.eta) reasons.push(`would take longer than ${applied.max_eta_minutes} minutes`);
  if (excluded.spice) reasons.push('has the wrong spice level');
  return `I cannot order ${thing.toLowerCase()} for you: everything I found ${reasons.join(', or ')}.`;
}
function closest(found: any, alternatives: Option[]) {
  const ignored: string[] = found.alternatives_ignore;
  if (ignored.includes('price')) return `The cheapest that is safe for you is ${alternatives[0]!.name} at ₹${alternatives[0]!.price}. Shall I add one of these instead?`;
  if (ignored.includes('eta')) return `The fastest is ${alternatives[0]!.name} in about ${alternatives[0]!.eta_minutes} minutes. Would one of these work?`;
  return 'These are close and safe for you. Want one of them?';
}
const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
