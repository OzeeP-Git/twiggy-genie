import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { startServer } from '../evals/server.ts';

const server = await startServer(3206, { NO_LLM: '1' });
const { api } = await import('../evals/client.ts');
const { connect, connectAs } = await import('../evals/mcp.ts');
after(() => server.stop());
const base = { diet: 'nonveg', city: 'Bengaluru' };
const error = (text: string) => JSON.parse(text).error;

/** A signed-in person, and an assistant holding a token they made. */
async function pair(profile: object) {
  const person = (await server.services.auth.createGuest({ ...base, ...profile }, 'session')).token;
  const { body } = await api(person, 'POST', '/api/tokens', { label: 'Claude' });
  return { person, assistant: (await connect(body.token)).call };
}

test('previewing an unchanged cart again returns the same id, a changed one gets a new id', async () => {
  const { call } = await connectAs(base);
  await call('add_to_cart', { dish_id: 'D0001' });
  const first = (await call('preview_order')).data;
  const second = (await call('preview_order')).data;
  assert.equal(second.confirmation_id, first.confirmation_id);
  assert.deepEqual([first.already_previewed, second.already_previewed], [false, true]);
  assert.match(second.next_step, /do not ask again\. Call place_order with confirmation_id "cnf_/);
  await call('update_cart_item', { dish_id: 'D0001', quantity: 2 });
  const third = (await call('preview_order')).data;
  assert.notEqual(third.confirmation_id, first.confirmation_id);
  assert.equal((await call('place_order', { confirmation_id: first.confirmation_id })).code, 'CART_CHANGED');
  assert.ok((await call('place_order', { confirmation_id: third.confirmation_id })).ok);
});

test('an assistant that forgot everything but the chat finds its way back to the same bill', async () => {
  const { call } = await connectAs(base);
  assert.equal((await call('search_restaurants', { query: 'masala dosa' })).data.waiting_for_yes, undefined);
  await call('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = (await call('preview_order')).data;
  // The user says yes. The assistant has lost the id and starts by searching again: it is told about the bill.
  const { waiting_for_yes } = (await call('search_restaurants', { query: 'masala dosa' })).data;
  assert.equal(waiting_for_yes.confirmation_id, confirmation_id);
  assert.match(waiting_for_yes.bill, /^1 × Mysore Masala Dosa from Chaat Hub 1, ₹343$/);
  // Or it adds the dish once more, notices, and undoes that: the same cart is the same bill.
  const again = (await call('add_to_cart', { dish_id: 'D0001' })).data;
  assert.match(again.note, /set it back to 1/);
  assert.equal((await call('view_cart')).data.waiting_for_yes, undefined);
  assert.equal((await call('place_order', { confirmation_id })).code, 'CART_CHANGED');
  await call('update_cart_item', { dish_id: 'D0001', quantity: 1 });
  assert.equal((await call('preview_order')).data.confirmation_id, confirmation_id);
  assert.ok((await call('place_order', { confirmation_id })).ok);
  assert.equal((await call('view_cart')).data.waiting_for_yes, undefined);
});

test('changing a dish that is not in the cart says what is', async () => {
  const { call } = await connectAs(base);
  await call('add_to_cart', { dish_id: 'D0005', quantity: 2 });
  const wrong = await call('update_cart_item', { dish_id: 'D0001', quantity: 1 });
  assert.equal(error(wrong.text).message, 'D0001 is not in the cart. It has 2 × Idli Sambar (D0005).');
});

test('a limit equal to the usual budget is still a limit, and the refusal says how to tell them apart', async () => {
  const { call } = await connectAs({ ...base, budget: 300 });
  await call('add_to_cart', { dish_id: 'D0001' }); // ₹343
  const refused = await call('preview_order', { max_total: 300 });
  assert.equal(refused.code, 'BUDGET_EXCEEDED');
  assert.match(error(refused.text).message, /If the user named ₹300.*only the usual budget/);
  const preview = (await call('preview_order')).data;
  assert.equal(preview.over_budget, true);
  assert.match(preview.warnings.join(), /₹43 over the user's usual budget of ₹300/);
  assert.equal(
    (await call('place_order', { confirmation_id: preview.confirmation_id })).code,
    'OVER_BUDGET_CONFIRMATION_REQUIRED',
  );
  assert.ok((await call('place_order', { confirmation_id: preview.confirmation_id, accept_over_budget: true })).ok);
});

test('the preview lists what was checked', async () => {
  const { call } = await connectAs({ ...base, diet: 'veg', allergens: ['peanut'], budget: 900 });
  await call('add_to_cart', { dish_id: 'D0001' });
  const { checks } = (await call('preview_order', { max_total: 500 })).data;
  assert.deepEqual(checks, [
    'No peanuts',
    'Everything is vegetarian',
    'Open now and delivers to Bengaluru',
    'Within your ₹500 limit',
  ]);
});

test('a planned meal stays checked: the preview notices when someone lost their dish', async () => {
  const { call } = await connectAs(base);
  const guests = [{ count: 2 }, { count: 1, diet: 'jain' }];
  const plan = (await call('plan_group_meal', { guests, add_best_to_cart: true })).data;
  assert.equal(plan.cart.item_count, 3);
  const before = (await call('preview_order')).data;
  assert.ok(before.checks.includes('Something for all 3, including Jain'));
  const theirs = plan.plans[0].items.find((i: { for: string[] }) => i.for.includes('Jain'));
  await call('update_cart_item', { dish_id: theirs.dish_id, quantity: 0 });
  const later = (await call('preview_order')).data;
  assert.match(later.warnings.join(), /This meal is for 3/);
});

test('someone can keep the last word: an assistant waits for their tap in Twiggy', async () => {
  const { person, assistant } = await pair({ approval: 'always' });
  await assistant('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = (await assistant('preview_order')).data;
  const waiting = await assistant('place_order', { confirmation_id });
  assert.equal(waiting.code, 'APPROVAL_REQUIRED');
  assert.match(error(waiting.text).approve_url, new RegExp(`/approve/${confirmation_id}$`));

  const { approvals } = (await api(person, 'GET', '/api/approvals')).body;
  assert.deepEqual([approvals.length, approvals[0].assistant, approvals[0].total], [1, 'Claude', 343]);
  const { order } = (await api(person, 'POST', `/api/approvals/${confirmation_id}`, { approve: true })).body;
  assert.equal(order.placed_via, 'Claude');
  // The assistant asks again and learns that it is done. There is still only one order.
  assert.equal((await assistant('place_order', { confirmation_id })).data.order.order_id, order.order_id);
  assert.equal((await api(person, 'GET', '/api/orders')).body.orders.length, 1);
});

test('a declined request stays declined, and only big orders need a tap if that is the choice', async () => {
  const { person, assistant } = await pair({ approval: 'big' });
  await assistant('add_to_cart', { dish_id: 'D0001' });
  const small = (await assistant('preview_order')).data;
  assert.ok((await assistant('place_order', { confirmation_id: small.confirmation_id })).ok);
  await assistant('add_to_cart', { dish_id: 'D0001', quantity: 8 });
  const { confirmation_id } = (await assistant('preview_order')).data;
  const once = await assistant('place_order', { confirmation_id });
  assert.equal(once.code, 'SECOND_CONFIRMATION_REQUIRED');
  const { second_confirmation_id } = error(once.text);
  assert.equal((await assistant('place_order', { confirmation_id, second_confirmation_id })).code, 'APPROVAL_REQUIRED');
  await api(person, 'POST', `/api/approvals/${confirmation_id}`, { approve: false });
  assert.equal((await assistant('place_order', { confirmation_id, second_confirmation_id })).code, 'DECLINED');
  assert.equal((await api(person, 'GET', '/api/approvals')).body.approvals.length, 0);
});

test('Genie and the web app are not asked for a tap: the yes was given right there', async () => {
  const { person } = await pair({ approval: 'always' });
  await api(person, 'POST', '/api/cart/items', { dish_id: 'D0001' });
  const { body } = await api(person, 'POST', '/api/orders/preview');
  const placed = await api(person, 'POST', '/api/orders', { confirmation_id: body.confirmation_id });
  assert.equal(placed.status, 201);
  assert.equal(placed.body.order.placed_via, 'Twiggy');
});
