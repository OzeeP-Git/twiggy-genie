/** One complete order over MCP against TWIGGY_URL (default http://localhost:3000). A quick check after a deploy. */
import { connectAs } from '../evals/mcp.ts';

const { call } = await connectAs({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1000 });
const show = (name: string, r: { ok: boolean; text: string }) => {
  console.log(`${r.ok ? 'ok     ' : 'refused'} ${name.padEnd(20)} ${r.text.slice(0, 110)}`);
};
const found = await call('search_restaurants', { query: 'masala dosa', limit: 3 });
show('search_restaurants', found);
const place = found.data.restaurants[0];
show('get_menu', await call('get_menu', { restaurant_id: place.restaurant_id }));
show('add_to_cart', await call('add_to_cart', { dish_id: place.matching_dishes[0].dish_id }));
show('view_cart', await call('view_cart'));
show('place_order (no id)', await call('place_order', { confirmation_id: 'please' }));
const preview = await call('preview_order');
show('preview_order', preview);
const order = await call('place_order', { confirmation_id: preview.data.confirmation_id });
show('place_order', order);
show('track_order', await call('track_order'));
show('cancel_order', await call('cancel_order', { order_id: order.data.order.order_id }));
process.exit(0);
