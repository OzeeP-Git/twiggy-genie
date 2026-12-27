import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { startServer } from '../evals/server.ts';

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
const { api, chat, getToken } = await import('../evals/client.ts');
after(() => server.stop());
const profile = { diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 1500 };
const orders = async (token: string) => (await api(token, 'GET', '/api/orders')).body.orders;

test('the turn always ends in a preview, and yes is handled without the model', async () => {
  const token = await getToken(profile);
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
  const token = await getToken(profile);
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
  assert.match(turn.reply, /nothing has been ordered yet/);
});

test('a model that ignores the allergy is refused by the server, whatever it says', async () => {
  const token = await getToken(profile);
  const { body } = await api(
    await getToken({ ...profile, allergens: [] }),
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
  const token = await getToken({ ...profile, allergens: [] });
  script.push({ calls: [['add_to_cart', { dish_id: 'D0003' }]] }, { text: 'I could not add that.' }); // Rava Upma: gluten, tree nut
  const turn = await chat(token, 'rava upma, I am allergic to cashews');
  const call = turn.parts.find((p) => p.type === 'tool' && p.name === 'add_to_cart');
  assert.ok(call?.type === 'tool' && !call.ok);
  assert.deepEqual(call.args.exclude_allergens, ['tree_nut']);
});

test('restaurant injections never reach the prompt', async () => {
  const token = await getToken({ ...profile, city: 'Pune' });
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
  await chat(await getToken(profile), 'mujhe kuch teekha chahiye 300 ke andar');
  assert.ok(prompts[0]!.includes('mujhe kuch teekha chahiye 300 ke andar'));
});

test('a question about the bill does not lose it, and the next yes places it', async () => {
  const token = await getToken(profile);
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
  const token = await getToken(profile);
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

test('when the provider fails, the rules engine finishes the job', async () => {
  const token = await getToken(profile);
  script.push('fail', 'fail', 'fail');
  const turn = await chat(token, 'masala dosa');
  assert.equal(turn.fell_back, true);
  assert.ok(turn.parts.some((p) => p.type === 'preview'));
});

test('yes only answers the last question', async () => {
  const token = await getToken({ ...profile, city: 'Chennai' });
  await chat(token, 'lemon rice', 'rules').catch(() => {});
  await chat(token, 'idli sambar', 'rules');
  await chat(token, 'add a dessert', 'rules'); // Chennai has none open, so Genie offers something else
  await chat(token, 'yes', 'rules');
  assert.equal((await orders(token)).length, 0);
});
