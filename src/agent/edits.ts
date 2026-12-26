import { matchesAll, overlap, tokens } from '../domain/text.ts';
import type { CartLine, CartView } from '../services/cart.ts';
import { baseName } from '../services/search.ts';
import { lineAt } from './policy.ts';
import { distinct, loadCart, type MenuDish, type TurnContext } from './turn.ts';

/** "make it two", "one less", "remove the rice", "something milder": changes to what is in the cart. */
export async function editCart(ctx: TurnContext) {
  const { u, box, say } = ctx;
  const cart = await loadCart(box);
  const line =
    lineAt(cart.items, u.position) ??
    (u.target.length ? cart.items.find((i) => overlap(u.target, tokens(i.name)) > 0) : undefined) ??
    cart.items[0]!;
  if (u.intent === 'quantity' || u.intent === 'more') {
    const quantity = u.intent === 'more' ? Math.max(0, line.quantity + (u.quantity ?? 1)) : u.quantity!;
    const result = await box.call('update_cart_item', { dish_id: line.dish_id, quantity });
    if (result.ok && quantity === 0) return say(`Removed ${line.name}. What would you like instead?`);
    return say(
      result.ok ? `${quantity} × ${line.name} it is.` : result.error.message,
      result.ok ? `${quantity} × ${line.name}, ho gaya.` : undefined,
    );
  }
  if (u.intent === 'remove') {
    const result = await box.call('update_cart_item', { dish_id: line.dish_id, quantity: 0 });
    if (!result.ok) return say(result.error.message);
    return say(
      result.data.cart.items.length
        ? `Removed ${line.name}.`
        : `Removed ${line.name}. Your cart is empty now. What would you like instead?`,
    );
  }
  return swapLine(ctx, cart, line);
}

/** "swap the paneer for something less spicy": same restaurant first, so the rest of the cart can stay. */
async function swapLine(ctx: TurnContext, cart: CartView, line: CartLine) {
  const { u, box, say, emit } = ctx;
  const wanted = tokens(u.replacement ?? '').filter(
    (w) =>
      !/^(less|more|spicy|spicier|mild|milder|cheaper|faster|else|different|other|another|one|veg|less|not|too|lighter|light)$/.test(
        w,
      ),
  );
  const menu = await box.call('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
  if (!menu.ok) return say(menu.error.message);
  const inCart = new Set(cart.items.map((i) => i.dish_id));
  const others = cart.total - line.line_total;
  const limit = box.state.limits.max_total ?? Infinity;
  const travel = menu.data.restaurant.travel_minutes as number;
  const fits = (menu.data.dishes as MenuDish[]).filter(
    (d) =>
      d.can_order &&
      !inCart.has(d.dish_id) &&
      baseName(d.name) !== baseName(line.name) &&
      (!wanted.length || matchesAll(wanted, tokens(d.name))) &&
      others + d.price * line.quantity <= limit &&
      (u.compare !== 'less_spicy' || d.spice_level < line.spice_level) &&
      (u.compare !== 'more_spicy' || d.spice_level > line.spice_level) &&
      (u.compare !== 'cheaper' || d.price < line.price) &&
      (u.compare !== 'faster' || d.eta_minutes < line.prep_minutes + travel) &&
      (u.max_spice == null || d.spice_level <= u.max_spice) &&
      (u.min_spice == null || d.spice_level >= u.min_spice) &&
      (box.state.limits.max_eta == null || d.eta_minutes <= box.state.limits.max_eta),
  );
  const best = fits.sort(
    (a, b) => (u.compare === 'faster' ? a.eta_minutes - b.eta_minutes : 0) || b.rating - a.rating || a.price - b.price,
  )[0];
  if (!best) {
    const what =
      u.compare === 'different'
        ? 'nothing else'
        : u.compare
          ? `nothing ${u.compare.replace('_', ' ')} than ${line.name}`
          : `no ${u.replacement}`;
    const sorry = `${cart.restaurant!.name} has ${what} that fits your diet and limits, so I left your cart as it was.`;
    if (cart.items.length > 1) return say(sorry);
    // The only item can move to another kitchen, so show what is out there. Choosing one replaces it.
    const elsewhere = await box.call(
      'search_restaurants',
      JSON.parse(
        JSON.stringify({
          query: wanted.join(' ') || undefined,
          limit: 20,
          dishes_per_restaurant: 3,
          sort_by: u.compare === 'cheaper' ? 'price' : u.compare === 'faster' ? 'eta' : undefined,
          max_price: u.compare === 'cheaper' ? line.price - 1 : undefined,
          max_spice: u.compare === 'less_spicy' ? Math.max(0, line.spice_level - 1) : undefined,
          min_spice: u.compare === 'more_spicy' ? Math.min(5, line.spice_level + 1) : undefined,
        }),
      ),
    );
    const options = elsewhere.ok
      ? distinct(
          elsewhere.data.restaurants
            .filter((r: { cuisine: string }) => wanted.length || r.cuisine !== 'Desserts')
            .flatMap((r: { restaurant_id: string; name: string; matching_dishes: MenuDish[] }) =>
              r.matching_dishes.map((d) => ({ ...d, restaurant_id: r.restaurant_id, restaurant_name: r.name })),
            ),
          3,
        )
      : [];
    if (!options.length) return say(sorry);
    if (box.state.picked === line.dish_id && u.compare && u.compare !== 'different') {
      // The dish was Genie's own pick, so nobody minds if it comes from another kitchen.
      const [better, ...more] = options;
      const added = await box.call('add_to_cart', {
        dish_id: better!.dish_id,
        quantity: line.quantity,
        replace_cart: true,
      });
      if (!added.ok) return say(added.error.message);
      Object.assign(box.state, { picked: better!.dish_id, options: more });
      say(`${better!.name} from ${better!.restaurant_name} instead, ₹${better!.price}.`);
      if (more.length) emit({ type: 'options', options: more });
      return;
    }
    Object.assign(box.state, {
      options,
      picked: line.dish_id,
      quantity: line.quantity,
      asked: { kind: 'choose', turn: box.state.turn },
    });
    say(`${sorry} Other kitchens do. Want one of these instead?`);
    return emit({ type: 'options', options });
  }
  // Add first: if it is refused, the cart is unchanged.
  const added = await box.call('add_to_cart', { dish_id: best.dish_id, quantity: line.quantity });
  if (!added.ok) return say(added.error.message);
  await box.call('update_cart_item', { dish_id: line.dish_id, quantity: 0 });
  const why =
    u.compare === 'less_spicy' || u.compare === 'more_spicy'
      ? ` (spice ${best.spice_level}/5 instead of ${line.spice_level}/5)`
      : u.compare === 'cheaper'
        ? ` (₹${best.price} instead of ₹${line.price})`
        : '';
  say(`Swapped ${line.name} for ${best.name}${why}.`, `${line.name} hata ke ${best.name} daal diya${why}.`);
}
