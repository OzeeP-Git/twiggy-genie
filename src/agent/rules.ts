import { allergenLabel } from '../domain/allergens.ts';
import { rupees } from '../domain/money.ts';
import { matchesAll, overlap, tokens } from '../domain/text.ts';
import type { OrderView } from '../services/orders.ts';
import type { Usual } from '../services/preferences.ts';
import { baseName } from '../services/search.ts';
import { describeCart, moreFromHere } from './answers.ts';
import { editCart } from './edits.ts';
import { groupMeal } from './group.ts';
import type { Option } from './toolbox.ts';
import { askToReplace, distinct, items, loadCart, takeOption, type MenuDish, type TurnContext } from './turn.ts';

/**
 * Genie without a language model: the same tools, limits and gates, with plain code choosing the calls.
 * It is what runs when no API key is configured and when the provider fails mid-conversation.
 */
export async function runRules(ctx: TurnContext): Promise<void> {
  const { u, box, say, emit } = ctx;
  const state = box.state;
  if (await groupMeal(ctx)) return;
  switch (u.intent) {
    case 'greet': {
      const profile = await box.call('get_profile');
      const usual: Usual | undefined = profile.ok ? profile.data.usuals.find((x: Usual) => x.available) : undefined;
      if (usual) {
        say(
          `Hi ${profile.ok ? profile.data.name.split(' ')[0] : ''}! Your usual from ${usual.restaurant_name} (${items(usual)})? Or tell me what you feel like.`,
          `Namaste! Wahi usual ${usual.restaurant_name} se (${items(usual)})? Ya batao kya khana hai.`,
        );
        emit({ type: 'chips', chips: ['My usual', 'Something spicy', 'Something light'] });
      } else {
        say(
          'Hi! Tell me what you feel like eating: a dish, a cuisine, a budget, or how fast you need it.',
          'Namaste! Batao kya khana hai: dish, cuisine, budget ya kitni jaldi chahiye.',
        );
        emit({ type: 'chips', chips: ['Something spicy under ₹300', 'South Indian breakfast', 'A dessert'] });
      }
      return;
    }
    case 'thanks':
      return say('Any time. Enjoy your meal!', 'Khushi hui! Mazze se khao.');
    case 'help':
      return say(
        'Tell me what to order, for example "something spicy under ₹300 in 30 minutes". I can change quantities, swap dishes, track or cancel an order. I always show you the order and wait for your yes.',
      );
    case 'yes': {
      // To no question we know of. An older bill must be shown again before a yes can count.
      const cart = await loadCart(box);
      if (cart.items.length) box.dirty = true;
      else
        say(
          'There is nothing to confirm yet. What would you like to eat?',
          'Abhi confirm karne ko kuch nahi hai. Kya khana hai?',
        );
      return;
    }
    case 'no':
      if (state.asked?.turn === state.turn - 1 && state.asked.kind !== 'clarify')
        return say('Okay, everything stays as it is.', 'Theek hai, sab waise hi rahega.');
      if (state.pending) {
        state.pending = null;
        return say(
          'Okay, I have not ordered anything. Your cart is saved. Want to change something?',
          'Theek hai, order nahi kiya. Cart saved hai. Kuch badalna hai?',
        );
      }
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
      const cart = state.pending?.turn === state.turn - 1 && /\bhow long\b/.test(u.text) ? await loadCart(box) : null;
      if (cart?.items.length)
        return say(
          `About ${cart.eta_minutes} minutes from the moment you place it.`,
          `Order karne ke lagbhag ${cart.eta_minutes} minute baad.`,
        );
      const result = await box.call('track_order');
      if (!result.ok) return say(result.error.message);
      const o = result.data.order;
      return say(
        `Your order from ${o.restaurant.name} is ${o.status.toLowerCase().replace(/_/g, ' ')}.`,
        `${o.restaurant.name} ka order: ${o.status.toLowerCase().replace(/_/g, ' ')}.`,
      );
    }
    case 'cancel_order':
      return cancelOrder(ctx, true);
    case 'may_cancel':
      return cancelOrder(ctx, false);
    case 'usual':
      return orderUsual(ctx);
    case 'again':
    case 'history': {
      const latest = await box.call('track_order');
      if (!latest.ok) return say(latest.error.message);
      const last = latest.data.order as OrderView;
      if (u.intent === 'again') return fillCart(ctx, last.items, last.restaurant, 'Your last order');
      say(
        `Last time you had ${items(last)} from ${last.restaurant.name}, ${rupees(last.total)} in all.`,
        `Pichhli baar ${last.restaurant.name} se ${items(last)} tha, ${rupees(last.total)}.`,
      );
      return emit({ type: 'chips', chips: ['Order it again', 'My usual'] });
    }
    case 'about':
      return describeCart(ctx);
    case 'menu':
      return moreFromHere(ctx);
    case 'choose': {
      const option = state.options[(u.choice ?? 0) - 1];
      if (!option)
        return say(
          state.options.length
            ? `I only listed ${state.options.length}. Which one?`
            : 'I have not listed any options yet. What would you like to eat?',
        );
      return takeOption(ctx, option);
    }
    case 'quantity':
    case 'more':
    case 'remove':
    case 'swap':
    case 'refine':
      return editCart(ctx);
    default:
      return newOrder(ctx);
  }
}

/** "Cancel my order" does it. "Can I still cancel?" gets an answer and a question, because there is no way back. */
export async function cancelOrder({ box, say, emit }: TurnContext, told: boolean) {
  const { state } = box;
  if (state.pending) {
    state.pending = null;
    return say('Okay, I will not place it. Your cart is saved.', 'Theek hai, order nahi kar raha. Cart saved hai.');
  }
  const latest = await box.call('track_order');
  if (!latest.ok) return say(latest.error.message);
  const { order_id, restaurant, cancellable, status } = latest.data.order as OrderView;
  if (!told && cancellable) {
    state.asked = { kind: 'cancel', turn: state.turn };
    say(
      `Yes, ${order_id} from ${restaurant.name} has not left the restaurant yet. Shall I cancel it?`,
      `Haan, ${restaurant.name} ka order abhi nikla nahi hai. Cancel kar du?`,
    );
    return emit({ type: 'chips', chips: ['Yes, cancel it', 'No, keep it'] });
  }
  if (!cancellable) {
    return say(
      `${order_id} from ${restaurant.name} is ${status.toLowerCase().replace(/_/g, ' ')}, so it cannot be cancelled any more.`,
    );
  }
  const result = await box.call('cancel_order', { order_id });
  say(result.ok ? `Cancelled ${order_id} from ${restaurant.name}.` : result.error.message);
}

async function orderUsual({ u, box, say, emit, said }: TurnContext) {
  const profile = await box.call('get_profile');
  const usuals: Usual[] = profile.ok ? profile.data.usuals : [];
  const named = u.restaurant ? tokens(u.restaurant) : [];
  const usual = usuals.find((x) => (named.length ? overlap(named, tokens(x.restaurant_name)) > 0 : x.available));
  if (!usual) {
    say(
      usuals.length
        ? 'I cannot repeat that one: it is closed or no longer fits your profile. What else would you like?'
        : 'You have not ordered with me yet, so I do not know your usual. What are you in the mood for?',
    );
    return emit({ type: 'chips', chips: ['Something spicy', 'Biryani', 'Something light'] });
  }
  if (!usual.available)
    return say(
      `${usual.restaurant_name} cannot take that order right now. Want something similar from somewhere else?`,
    );
  const { restaurant_id, restaurant_name: name } = usual;
  return fillCart({ u, box, say, emit, said }, usual.items, { restaurant_id, name }, 'Your usual');
}

/** Puts a known set of dishes in the cart, unless it would push out something from another kitchen. */
async function fillCart(
  { box, say }: TurnContext,
  dishes: { dish_id: string; name: string; quantity: number }[],
  restaurant: { restaurant_id: string; name: string },
  what: string,
) {
  const cart = await loadCart(box);
  if (cart.items.length && cart.restaurant!.restaurant_id !== restaurant.restaurant_id) {
    return say(`Your cart has items from ${cart.restaurant!.name}. Say "clear cart" and ask me again to switch.`);
  }
  for (const { dish_id, quantity } of dishes) {
    const added = await box.call('add_to_cart', { dish_id, quantity });
    if (!added.ok) return say(added.error.message);
  }
  say(`${what} from ${restaurant.name}: ${items({ items: dishes })}.`);
}

/** Several dishes in one message: they must come from one kitchen, so look for a restaurant that has them all. */
async function severalDishes({ u, box, say }: TurnContext): Promise<boolean> {
  const wanted = u.dishes.slice(0, 5);
  if (wanted.length < 2 || (await loadCart(box)).items.length) return false;
  const menus = await Promise.all(
    wanted.map((d) =>
      box.call('search_restaurants', { query: d.food.join(' '), limit: 20, dishes_per_restaurant: 25 }),
    ),
  );
  let best: { name: string; total: number; rating: number; picks: MenuDish[] } | null = null;
  for (const r of menus[0]!.ok ? menus[0]!.data.restaurants : []) {
    const picks = menus.map(
      (m) =>
        (m.ok
          ? m.data.restaurants.find((x: { restaurant_id: string }) => x.restaurant_id === r.restaurant_id)
              ?.matching_dishes[0]
          : undefined) as MenuDish | undefined,
    );
    if (picks.some((p) => !p)) continue;
    const found = {
      name: r.name as string,
      rating: picks.reduce((n, p) => n + p!.rating, 0),
      total: picks.reduce((n, p, i) => n + p!.price * wanted[i]!.quantity, 0),
      picks: picks as MenuDish[],
    };
    if (found.total <= (box.state.limits.max_total ?? Infinity) && (!best || found.rating > best.rating)) best = found;
  }
  if (!best) return false;
  for (const [i, pick] of best.picks.entries()) {
    const added = await box.call('add_to_cart', { dish_id: pick.dish_id, quantity: wanted[i]!.quantity });
    if (!added.ok) {
      say(added.error.message);
      return true;
    }
  }
  say(`${best.name} has all of that.`, `${best.name} mein sab mil gaya.`);
  return true;
}

async function newOrder(ctx: TurnContext) {
  const { u, box, say, emit } = ctx;
  if (!u.restaurant && !u.asksOnly && (await severalDishes(ctx))) return;
  const state = box.state;
  const quantity = u.quantity ?? state.quantity ?? 1;

  // Did they name one of the options just offered?
  const words = [...u.food, ...tokens(u.text).filter((w) => /^(large|regular|combo|special)$/.test(w))];
  const named = state.options.filter(
    (o) =>
      words.length > 0 &&
      matchesAll(words, tokens(o.name)) &&
      (!u.restaurant || matchesAll(tokens(u.restaurant), tokens(o.restaurant_name))),
  );
  if (!u.asksOnly && named[0] && (named.length === 1 || u.restaurant)) {
    state.quantity = quantity;
    return takeOption(ctx, named.find((o) => tokens(o.name).length === words.length) ?? named[0]);
  }

  const cart = await loadCart(box);
  const startOver = /\b(instead|actually|rather|forget (?:it|that))\b/.test(u.text);
  const limit = state.limits.max_total;
  const dish = u.food.length ? u.food : u.unknown;
  const thing = dish.join(' ') || u.cuisine || u.restaurant || 'that';

  if (cart.items.length && !u.asksOnly && !u.restaurant && !startOver && (dish.length || u.cuisine)) {
    const menu = await box.call('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
    const match =
      menu.ok &&
      (menu.data.dishes as MenuDish[])
        .filter(
          (d) =>
            d.can_order &&
            matchesAll(dish, tokens(d.name)) &&
            (limit == null || cart.total + d.price * quantity <= limit),
        )
        .sort((a, b) => b.rating - a.rating)[0];
    if (match) {
      const added = await box.call('add_to_cart', { dish_id: match.dish_id, quantity });
      return say(added.ok ? `Added ${quantity > 1 ? `${quantity} × ` : ''}${match.name}.` : added.error.message);
    }
  }

  const search: Record<string, unknown> = {
    query: [...(u.jain ? ['jain'] : []), ...(u.restaurant ? tokens(u.restaurant) : dish)].join(' ') || undefined,
    cuisine: u.restaurant ? undefined : (u.cuisine ?? (u.light && !dish.length ? 'Healthy' : undefined)),
    max_price: u.max_price ?? undefined,
    portions: quantity > 1 ? quantity : undefined,
    max_eta_minutes: state.limits.max_eta,
    min_spice: state.limits.min_spice,
    max_spice: state.limits.max_spice,
    sort_by: u.rank ?? (u.compare === 'faster' ? 'eta' : undefined),
    limit: 20,
    dishes_per_restaurant: u.restaurant ? 25 : 4,
  };
  if (u.restaurant) search.query = u.restaurant;
  let result = await box.call('search_restaurants', JSON.parse(JSON.stringify(search)));
  if (result.ok && !result.data.total_matching_dishes && u.light && !u.cuisine && !dish.length && !u.restaurant) {
    // Not every city has a Healthy kitchen. Mild food from anywhere is still light.
    result = await box.call(
      'search_restaurants',
      JSON.parse(JSON.stringify({ ...search, cuisine: undefined, max_spice: 1 })),
    );
  }
  if (!result.ok) return say(result.error.message);
  const found = result.data;

  if (u.restaurant && found.matched_by !== 'restaurant_name' && found.did_you_mean.length) {
    const names = found.did_you_mean.map((r: { name: string }) => r.name);
    say(
      `I could not find "${titleCase(u.restaurant)}" in ${found.applied.city}. Did you mean ${names.length > 1 ? 'one of these' : names[0]}?`,
      `"${titleCase(u.restaurant)}" ${found.applied.city} mein nahi mila. Inme se koi?`,
    );
    return emit({ type: 'chips', chips: names.map((n: string) => `Order from ${n}`) });
  }

  const wantsDessert = u.cuisine === 'Desserts' || dish.length > 0 || u.restaurant != null;
  let options: Option[] = found.restaurants
    .filter((r: { cuisine: string }) => wantsDessert || r.cuisine !== 'Desserts')
    .flatMap((r: { restaurant_id: string; name: string; matching_dishes: MenuDish[] }) =>
      r.matching_dishes.map((d) => ({ ...d, restaurant_id: r.restaurant_id, restaurant_name: r.name })),
    );
  if (u.restaurant && u.food.length) options = options.filter((d) => matchesAll(u.food, tokens(d.name)));

  if (!options.length) {
    const alternatives = distinct(found.alternatives as Option[], 3);
    state.options = alternatives;
    state.picked = null;
    state.quantity = quantity;
    say(
      `${explainNothing(found, thing, limit, dish.length ? null : u.cuisine)}${alternatives.length ? ` ${closest(found, alternatives)}` : ' Want to try something else?'}`,
    );
    if (alternatives.length) emit({ type: 'options', options: alternatives });
    return;
  }

  if (u.asksOnly) {
    Object.assign(state, { options: distinct(options, 3), picked: null, quantity });
    const best = state.options.map((o) => `${o.name} from ${o.restaurant_name} for ${rupees(o.price)}`).join(', ');
    const many = state.options.length > 1;
    say(
      `The best I have for that: ${best}. ${many ? 'Would you like one of these?' : 'Would you like that?'}`,
      `Sabse achha: ${best}. ${many ? 'Inme se kuch chahiye?' : 'Ye chalega?'}`,
    );
    return emit({ type: 'options', options: state.options });
  }

  // The server ranks by quality, distance, price and what this person liked before, usual budget first.
  const pick = options[0]!;
  const added = await box.call('add_to_cart', {
    dish_id: pick.dish_id,
    quantity,
    ...(startOver && cart.items.length ? { replace_cart: true } : {}),
  });
  if (!added.ok) {
    if (added.error.code === 'CART_RESTAURANT_CONFLICT')
      return askToReplace(box, say, pick, quantity, added.error.current_restaurant as { name: string });
    return say(added.error.message);
  }
  state.quantity = null;
  state.picked = pick.dish_id;
  state.options = distinct(
    options.filter((o) => baseName(o.name) !== baseName(pick.name)),
    3,
  );
  const facts = [
    `rated ${pick.rating}`,
    ...(state.limits.min_spice != null ? [`spice ${pick.spice_level}/5`] : []),
    `about ${pick.eta_minutes} min`,
    ...(pick.times_ordered
      ? [`you have had it ${pick.times_ordered === 1 ? 'before' : `${pick.times_ordered} times`}`]
      : []),
  ];
  say(
    `I picked ${pick.name} from ${pick.restaurant_name} (${facts.join(', ')}).`,
    `${pick.restaurant_name} se ${pick.name} chuna hai (${facts.join(', ')}).`,
  );
  if (state.options.length) emit({ type: 'options', options: state.options });
}

function explainNothing(found: any, thing: string, limit: number | undefined, cuisine: string | null): string {
  const { excluded, applied, matched_by } = found;
  if (matched_by === 'none' && cuisine) return `There is no ${cuisine} kitchen in ${applied.city}.`;
  if (matched_by === 'none') return `No one in ${applied.city} has ${thing.toLowerCase()} on the menu.`;
  const reasons: string[] = [];
  if (excluded.allergen)
    reasons.push(`contains ${applied.allergens_excluded.map(allergenLabel).join(' or ')}, which you avoid`);
  if (excluded.diet) reasons.push(`does not fit a ${applied.diet} diet`);
  if (excluded.closed) reasons.push('is from a restaurant that is closed right now');
  if (excluded.price) reasons.push(`costs more than ${limit == null ? `₹${applied.max_price} each` : `₹${limit}`}`);
  if (excluded.eta) reasons.push(`would take longer than ${applied.max_eta_minutes} minutes`);
  if (excluded.spice) reasons.push('has the wrong spice level');
  return `I cannot order ${thing.toLowerCase()} for you: everything I found ${reasons.join(', or ')}.`;
}
function closest(found: any, alternatives: Option[]) {
  const ignored: string[] = found.alternatives_ignore;
  if (ignored.includes('price'))
    return `The cheapest that is safe for you is ${alternatives[0]!.name} at ₹${alternatives[0]!.price}. Shall I add one of these instead?`;
  if (ignored.includes('eta'))
    return `The fastest is ${alternatives[0]!.name} in about ${alternatives[0]!.eta_minutes} minutes. Would one of these work?`;
  return 'These are close and safe for you. Want one of them?';
}
const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
