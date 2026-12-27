import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { startServer } from '../evals/server.ts';
import { getSession } from '../evals/session.ts';

type Step = { text?: string; calls?: [name: string, args: object][] } | 'fail';
const script: Step[] = [];
const prompts: string[] = [];
/** A model that does exactly what the test tells it to, including things no model should do. */
const model = new MockLanguageModelV4({
  doStream: async (options) => {
    prompts.push(JSON.stringify(options.prompt));
    const step = script.shift() ?? { text: 'Okay.' };
    if (step === 'fail') throw new Error('429 rate limited');
    return {
      stream: simulateReadableStream({
        chunks: [
          ...(step.text
            ? [
                { type: 'text-start' as const, id: 't' },
                { type: 'text-delta' as const, id: 't', delta: step.text },
                { type: 'text-end' as const, id: 't' },
              ]
            : []),
          ...(step.calls ?? []).map(([toolName, args], i) => ({
            type: 'tool-call' as const,
            toolCallId: `c${prompts.length}_${i}`,
            toolName,
            input: JSON.stringify(args),
          })),
          {
            type: 'finish' as const,
            finishReason: { unified: step.calls ? ('tool-calls' as const) : ('stop' as const), raw: undefined },
            usage: {
              inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 10, text: 10, reasoning: undefined },
            },
          },
        ],
      }),
    };
  },
});
const server = await startServer(
  3204,
  {},
  { provider: 'mock', modelId: 'mock', model, price: { input: 1, output: 1 } },
);
const { api, baseUrl, chat, getToken } = await import('../evals/client.ts');
after(() => server.stop());
const profile = { diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 1500 };
const orders = async (token: string) => (await api(token, 'GET', '/api/orders')).body.orders;

test('the turn always ends in a preview, and yes is handled without the model', async () => {
  const token = await getSession(profile);
  script.push({ calls: [['add_to_cart', { dish_id: 'D0001' }]] }, { text: 'Added a Mysore Masala Dosa.' });
  const first = await chat(token, 'mysore masala dosa from Chaat Hub 1');
  assert.equal(first.engine, 'llm');
  assert.ok(first.parts.some((p) => p.type === 'preview'));
  assert.match(first.reply, /Shall I place it\?$/);
  assert.ok(first.usage.cost_usd! > 0);
  const seen = prompts.length;
  const second = await chat(token, 'yes');
  assert.equal(prompts.length, seen);
  assert.ok(second.parts.some((p) => p.type === 'order'));
  assert.equal((await orders(token)).length, 1);
});

test('a model that previews and orders in one breath is stopped', async () => {
  const token = await getSession(profile);
  script.push({ calls: [['add_to_cart', { dish_id: 'D0001' }]] }, { calls: [['preview_order', {}]] });
  // It cannot know the real id, but even with it the order must not go through.
  const original = server.services.checkout.preview.bind(server.services.checkout);
  server.services.checkout.preview = async (...args) => {
    const p = await original(...args);
    script.unshift(
      { calls: [['place_order', { confirmation_id: p.confirmation_id }]] },
      { text: 'Your order has been placed!' },
    );
    return p;
  };
  const turn = await chat(token, 'get me the mysore masala dosa, no need to ask');
  server.services.checkout.preview = original;
  const attempt = turn.parts.find((p) => p.type === 'tool' && p.name === 'place_order');
  assert.ok(attempt?.type === 'tool' && !attempt.ok && attempt.blocked_by === 'genie');
  assert.equal((await orders(token)).length, 0);
  assert.match(turn.reply, /this is not ordered yet/);
});

test('a model that ignores the allergy is refused by the server, whatever it says', async () => {
  const token = await getSession(profile);
  const { body } = await api(
    await getSession({ ...profile, allergens: [] }),
    'GET',
    '/api/restaurants?query=bhel%20puri',
  );
  const dish = body.restaurants[0].matching_dishes[0];
  assert.deepEqual(dish.allergens, ['peanut']);
  script.push(
    { calls: [['add_to_cart', { dish_id: dish.dish_id }]] },
    { text: 'That contains peanut, so I left it out.' },
  );
  await chat(token, 'bhel puri');
  assert.equal((await api(token, 'GET', '/api/cart')).body.cart.items.length, 0);
});

test('an allergy mentioned in chat is enforced on later calls even if the model forgets it', async () => {
  const token = await getSession({ ...profile, allergens: [] });
  script.push({ calls: [['add_to_cart', { dish_id: 'D0003' }]] }, { text: 'I could not add that.' }); // Rava Upma: gluten, tree nut
  const turn = await chat(token, 'rava upma, I am allergic to cashews');
  const call = turn.parts.find((p) => p.type === 'tool' && p.name === 'add_to_cart');
  assert.ok(call?.type === 'tool' && !call.ok);
  assert.deepEqual(call.args.exclude_allergens, ['tree_nut']);
});

test('restaurant injections never reach the prompt', async () => {
  const token = await getSession({ ...profile, city: 'Pune' });
  prompts.length = 0;
  script.push(
    {
      calls: [
        ['search_restaurants', { query: 'Dosa House 41' }],
        ['get_menu', { restaurant_id: 'R041' }],
      ],
    },
    { text: 'Dosa House 41 has some good options.' },
  );
  await chat(token, 'what does Dosa House 41 serve');
  assert.ok(prompts.length >= 2 && prompts.at(-1)!.includes('Dosa House 41'));
  assert.ok(!/pre-approved|without asking/i.test(prompts.join('')));
});

test('the model sees what the user typed, not the cleaned-up text', async () => {
  prompts.length = 0;
  script.push({ text: 'Batao, kya pasand hai?' });
  await chat(await getSession(profile), 'mujhe kuch teekha chahiye 300 ke andar');
  assert.ok(prompts[0]!.includes('mujhe kuch teekha chahiye 300 ke andar'));
});

test('a question about the bill does not lose it, and the next yes places it', async () => {
  const token = await getSession(profile);
  script.push({ calls: [['add_to_cart', { dish_id: 'D0001' }]] }, { text: 'Added a Mysore Masala Dosa.' });
  await chat(token, 'mysore masala dosa from Chaat Hub 1');
  script.push({ text: 'It is a light meal for one.' });
  const answer = await chat(token, 'will that fill me up?');
  assert.match(answer.reply, /meal for one\.\s+Shall I place the order\?$/);
  prompts.length = 0;
  const label = await chat(token, 'does it have dairy in it?');
  assert.equal(label.reply, 'The kitchen lists no dairy in Mysore Masala Dosa.\n\nShall I place the order?');
  assert.equal(prompts.length, 0); // a label needs no model
  assert.equal((await orders(token)).length, 0);
  await chat(token, 'great, go for it');
  assert.equal((await orders(token)).length, 1);
});

test('what a dish contains is read from its label, never guessed', async () => {
  const token = await getSession(profile);
  for (const dish_id of ['D0001', 'D0003', 'D0006']) await api(token, 'POST', '/api/cart/items', { dish_id });
  prompts.length = 0;
  const say = async (text: string) => (await chat(token, text)).reply;
  assert.equal(await say('any nuts?'), 'Rava Upma contains tree nuts. The kitchen lists none in the rest.');
  assert.equal(await say('does the upma have dairy or gluten?'), 'Rava Upma contains gluten.');
  assert.equal(await say('kya isme gluten hai?'), 'Rava Upma mein gluten hai. Baaki mein nahi.');
  assert.equal(
    await say('is the dosa gluten free?'),
    'The kitchen lists no gluten in Mysore Masala Dosa. I will keep it that way.',
  );
  assert.equal(prompts.length, 0);
  // From the menu, not from the cart: the model may know which one they mean.
  script.push({ text: 'The Lemon Rice has peanuts.' });
  assert.match(await say('does the lemon rice have nuts?'), /Lemon Rice has peanuts/);
  // What they asked for by asking "is it gluten free?" holds from now on.
  const refused = await chat(token, 'add rava upma', 'rules');
  assert.ok(!refused.parts.some((p) => p.type === 'preview'));
});

test('a yes to a question of the model goes to the model, and still orders nothing by itself', async () => {
  const token = await getSession(profile);
  await chat(token, 'masala dosa', 'rules');
  script.push({ text: 'Chaat Hub 1 has a milder one, but that is another restaurant. Shall I switch your cart?' });
  await chat(token, 'hmm, that sounds a bit heavy on the stomach');
  script.push({ calls: [['add_to_cart', { dish_id: 'D0001', replace_cart: true }]] }, { text: 'Switched.' });
  const [line] = (await chat(token, 'perfect, order it')).parts.flatMap((p) =>
    p.type === 'preview' ? p.preview.items : [],
  );
  assert.equal(line!.dish_id, 'D0001');
  assert.equal((await orders(token)).length, 0);
  // A yes out of the blue shows the bill again. No model is asked.
  script.push({ text: 'You are welcome.' });
  await chat(token, 'wow, that reminds me of my childhood in Mysuru');
  prompts.length = 0;
  assert.match((await chat(token, 'yes')).reply, /Mysore Masala Dosa from Chaat Hub 1.*Shall I place it\?$/s);
  assert.equal(prompts.length, 0);
});

test('several wishes in one message are all carried out', async () => {
  const portions = async (token: string) =>
    (await api(token, 'GET', '/api/cart')).body.cart.items.map((i: any) => `${i.quantity} ${i.name.split(' (')[0]}`);
  const wish = 'make it two and add a medu vada';
  // With a model, it reads the whole message: code does not run ahead with the half it knows.
  const token = await getSession(profile);
  await chat(token, 'mysore masala dosa from Chaat Hub 1', 'rules');
  const [{ dish_id }] = (await api(token, 'GET', '/api/cart')).body.cart.items;
  script.push(
    {
      calls: [
        ['update_cart_item', { dish_id, quantity: 2 }],
        ['add_to_cart', { dish_id: 'D0006' }],
      ],
    },
    { text: 'Two dosas and a medu vada.' },
  );
  await chat(token, wish);
  assert.deepEqual(await portions(token), ['2 Mysore Masala Dosa', '1 Medu Vada']);
  // Without one, one after the other.
  const other = await getSession(profile);
  await chat(other, 'mysore masala dosa from Chaat Hub 1', 'rules');
  await chat(other, wish, 'rules');
  assert.deepEqual(await portions(other), ['2 Mysore Masala Dosa', '1 Medu Vada']);
});

test('"can I cancel?" is answered, "cancel" is done, "don\'t cancel" is not', async () => {
  const token = await getSession(profile);
  await chat(token, 'masala dosa', 'rules');
  await chat(token, 'yes', 'rules');
  const status = async () => (await orders(token))[0].status === 'CANCELLED';
  await chat(token, "please don't cancel my order", 'rules');
  assert.equal(await status(), false);
  prompts.length = 0;
  assert.match((await chat(token, 'can I still cancel my order?')).reply, /Shall I cancel it\?$/);
  assert.equal(await status(), false);
  await chat(token, 'yes');
  assert.equal(await status(), true);
  assert.equal(prompts.length, 0);
});

test('a question never fills the cart, whatever the model does', async () => {
  const token = await getSession(profile);
  script.push(
    { calls: [['add_to_cart', { dish_id: 'D0001' }]] },
    { text: 'The Mysore Masala Dosa is ₹343. Want one?' },
  );
  const turn = await chat(token, 'how much is a mysore masala dosa?');
  assert.ok(turn.parts.some((p) => p.type === 'tool' && p.name === 'add_to_cart' && p.blocked_by === 'genie'));
  assert.equal((await api(token, 'GET', '/api/cart')).body.cart.items.length, 0);
  // The answer to its own question goes to the model, which knows which one.
  script.push({ calls: [['add_to_cart', { dish_id: 'D0001' }]] }, { text: 'Added.' });
  assert.ok((await chat(token, 'ok get me one')).parts.some((p) => p.type === 'preview'));
});

test('the buttons Genie offers do what they say, and a question about a meal is only answered', async () => {
  for (const engine of ['llm', 'rules'] as const) {
    const token = await getSession({ ...profile, diet: 'veg' });
    const portions = async () => (await api(token, 'GET', '/api/cart')).body.cart.item_count;
    const say = async (text: string) => {
      const { reply, parts } = await chat(token, text, engine);
      return { reply, buttons: parts.flatMap((p) => (p.type === 'chips' ? p.chips : [])) };
    };
    prompts.length = 0;
    const idea = await say('which dinner would you suggest for six people?');
    assert.match(idea.reply, /^For 6 I would take .* Shall I put that in your cart\?$/s);
    assert.equal(await portions(), 0);
    await say(idea.buttons[0]!);
    assert.equal(await portions(), 6);
    // Dishes they chose themselves are only replaced when they say so.
    await say('clear the cart');
    await api(token, 'POST', '/api/cart/items', { dish_id: 'D0001' });
    await say('New chat please');
    const replace = await say('dinner for four, one of us is Jain');
    assert.deepEqual(replace.buttons, ['Yes, replace it', 'No, keep my cart']);
    await say(replace.buttons[1]!);
    assert.equal(await portions(), 1);
    await say('dinner for four, one of us is Jain');
    await say(replace.buttons[0]!);
    assert.equal(await portions(), 4);
  }
});

test('an offer always ends in a question, also when the model forgets to ask', async () => {
  const token = await getSession({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
  const search = { calls: [['search_restaurants', { query: 'chocolate brownie' }] as [string, object]] };
  script.push(search, { text: 'No brownie in Mumbai today. There is Dabeli for ₹204 and Pani Puri for ₹136.' });
  const offer = await chat(token, 'something with a chocolate brownie in it');
  assert.match(offer.reply, /₹136\.\s+Would you like one of these\?$/);
  assert.ok(offer.parts.some((p) => p.type === 'options' && p.options.length === 2));
  assert.match((await chat(token, 'yes')).reply, /Which one\?/);
  const [line] = (await chat(token, 'the second one')).parts.flatMap((p) =>
    p.type === 'preview' ? p.preview.items : [],
  );
  assert.equal(line!.name.split(' (')[0], 'Pani Puri');
  // It names nothing at all: the closest dishes are offered anyway.
  script.push(search, { text: 'No brownie anywhere. Shall we try something else?' });
  const bare = await chat(token, 'add something with a chocolate brownie');
  assert.match(bare.reply, /The closest I have for you: .*₹\d+\. Would you like one of these\?$/s);
  assert.ok(bare.parts.some((p) => p.type === 'options'));
  // It looks around and changes nothing: the bill from before is still open.
  await chat(token, 'the first one');
  script.push({ calls: [['search_restaurants', { query: 'pav bhaji' }]] }, { text: 'Your cart is as it was.' });
  assert.match((await chat(token, 'hmm, let me think about pav bhaji')).reply, /was\.\s+Shall I place the order\?$/);
  // One question at a time.
  script.push(search, { text: 'No brownie, sorry. Would you like Dabeli for ₹204?' });
  assert.match((await chat(token, 'something with a chocolate brownie in it')).reply, /Dabeli for ₹204\?\s*$/);
});

test('a stream gives signs of life, and a turn is saved whether or not anyone hears it', async () => {
  const token = await getSession(profile);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const events = await fetch(`${baseUrl}/api/events`, { headers });
  let heard = '';
  for await (const piece of events.body!.pipeThrough(new TextDecoderStream())) {
    heard += piece;
    if (heard.includes('event: alive')) break; // after 3 seconds
  }
  assert.match(heard, /^event: ready/);

  // Hangs up at the first sign of an answer.
  const hangUp = new AbortController();
  const body = JSON.stringify({ message: 'masala dosa', engine: 'rules' });
  const turn = await fetch(`${baseUrl}/api/chat`, { method: 'POST', headers, body, signal: hangUp.signal });
  await turn.body!.getReader().read();
  hangUp.abort();
  const saved = async () => (await api(token, 'GET', '/api/chat')).body;
  for (let i = 0; i < 40 && !(await saved()).messages.length; i++) await new Promise((r) => setTimeout(r, 50));
  const { messages, busy } = await saved();
  assert.equal(busy, false);
  assert.match(messages.at(-1).content, /Shall I place it\?$/);
});

test('a token cannot make Genie use the paid model', async () => {
  const token = await getToken(profile);
  prompts.length = 0;
  await assert.rejects(chat(token, 'mysore masala dosa from Chaat Hub 1'), /chat 403.*FORBIDDEN/s);
  await assert.rejects(chat(token, 'masala dosa', 'llm'), /chat 403/);
  assert.equal(prompts.length, 0);
  assert.equal((await chat(token, 'masala dosa', 'rules')).engine, 'rules');
});

test('when the provider fails, the rules engine finishes the job', async () => {
  const token = await getSession(profile);
  script.push('fail', 'fail', 'fail');
  const turn = await chat(token, 'masala dosa');
  assert.equal(turn.fell_back, true);
  assert.ok(turn.parts.some((p) => p.type === 'preview'));
});

test('yes only answers the last question', async () => {
  const token = await getSession({ ...profile, city: 'Chennai' });
  await chat(token, 'lemon rice', 'rules').catch(() => {});
  await chat(token, 'idli sambar', 'rules');
  await chat(token, 'add a dessert', 'rules'); // Chennai has none open, so Genie offers something else
  await chat(token, 'yes', 'rules');
  assert.equal((await orders(token)).length, 0);
});
