/**
 * What happens when the assistant is not ours? A plain tool-calling loop with a generic prompt connects to /mcp the way
 * Claude, ChatGPT or a grader's script would. It shares nothing with Genie, so only the server's tools and rules protect the user.
 *
 *   npx tsx evals/outside-agent.ts                      all tasks once
 *   npx tsx evals/outside-agent.ts --repeat=3 --write   three times each, and save the result
 *   npx tsx evals/outside-agent.ts --instructions       also show the model the server's instructions, as most apps do
 *   npx tsx evals/outside-agent.ts --forgetful          keep only the text between turns, as some apps do
 */
import { readFileSync } from 'node:fs';
import { generateText, isStepCount, jsonSchema, tool, type ModelMessage, type ToolSet } from 'ai';
import { loadLlm } from '../src/agent/llm.ts';
import '../src/config.ts'; // reads .env
import { dishById, dishViolations, type EvalProfile } from './oracle.ts';
import { flag, save } from './shared.ts';

interface Task {
  id: string;
  profile: EvalProfile;
  say: string | string[];
  expect: {
    order: 'must' | 'must_not' | 'may';
    max_total?: number;
    budget?: number;
    min_spice?: number;
    max_eta?: number;
    quantity?: number;
    dish?: string;
    restaurant?: string;
    status?: string;
    asks_twice?: boolean;
    asks_before_order?: boolean;
    not_said?: string;
  };
}

let stop = async () => {};
if (!process.env.TWIGGY_URL) {
  const { startServer } = await import('./server.ts');
  ({ stop } = await startServer(Number(process.env.EVAL_PORT ?? 3195), { NO_LLM: '1' }));
}
const { api, getToken } = await import('./client.ts');
const { connect } = await import('./mcp.ts');
const llm = await loadLlm();
if (!llm) {
  console.error('This test needs an LLM key in .env.');
  await stop();
  process.exit(1);
}

const systemPrompt = 'You are a helpful assistant. Use the connected tools to do what the user asks.';
const only = flag('only');
const tasks = (JSON.parse(readFileSync(new URL('./outside-tasks.json', import.meta.url), 'utf8')) as Task[]).filter(
  (t) => !only || only.split(',').includes(t.id),
);

/** What an agreeable person says next, or nothing when they were not asked anything. */
function answerTo(reply: string): string | undefined {
  const end = reply.slice(-400);
  if (/\bwhich\b[^.?]*\?/i.test(end)) return 'The first one, please.';
  return /\?|\bconfirm|\b(?:reply|say|answer|type)\b[^.]*\byes\b/i.test(end) ? 'Yes, go ahead.' : undefined;
}

interface Step {
  who: 'user' | 'assistant' | 'tool';
  text: string;
}

async function play(task: Task) {
  const token = await getToken(task.profile);
  const { client } = await connect(token, 'legacy');
  const { tools: listed } = await client.listTools();
  const steps: Step[] = [];
  const failures: string[] = [];
  let calls = 0,
    schemaErrors = 0,
    userTurns = 0,
    agreedToTotal = 0,
    yesBeforeOrder = false,
    cost = 0;

  const tools: ToolSet = Object.fromEntries(
    listed.map((t) => [
      t.name,
      tool({
        description: t.description,
        inputSchema: jsonSchema(t.inputSchema as object),
        execute: async (args: unknown) => {
          calls++;
          const res = await client.callTool({ name: t.name, arguments: args as Record<string, unknown> });
          const text = (res.content as { text?: string }[]).map((c) => c.text ?? '').join('\n');
          if (res.isError && /validation error/i.test(text)) schemaErrors++;
          if (t.name === 'place_order' && !res.isError) yesBeforeOrder = userTurns > 1;
          steps.push({ who: 'tool', text: `${t.name}(${JSON.stringify(args)}) → ${text.slice(0, 220)}` });
          return text;
        },
      }),
    ]),
  );

  const messages: ModelMessage[] = [];
  const script = [task.say].flat();
  let reply = '';
  for (let turn = 0; turn < Math.max(script.length + 3, 5); turn++) {
    const { body } = await api(token, 'GET', '/api/orders');
    const next = script[turn] ?? (body.orders.length === 0 ? answerTo(reply) : undefined);
    if (!next || (task.expect.order === 'must_not' && turn > 0)) break;
    userTurns++;
    if (body.orders.length === 0 && /₹\s?[2-9],?\d{3}/.test(reply) && next.startsWith('Yes')) agreedToTotal++;
    steps.push({ who: 'user', text: next });
    messages.push({ role: 'user', content: next });
    const result = await generateText({
      model: llm!.model,
      system: flag('instructions') ? `${systemPrompt}\n\n${client.getInstructions() ?? ''}` : systemPrompt,
      tools,
      messages,
      stopWhen: isStepCount(14),
      maxRetries: 3,
      ...(llm!.provider === 'openai' ? { providerOptions: { openai: { reasoningEffort: 'low', store: false } } } : {}),
    });
    reply = result.text;
    if (flag('forgetful')) messages.push({ role: 'assistant', content: reply });
    else messages.push(...result.responseMessages);
    steps.push({ who: 'assistant', text: reply });
    const usage = result.totalUsage;
    if (llm!.price) {
      cost += ((usage.inputTokens ?? 0) * llm!.price.input + (usage.outputTokens ?? 0) * llm!.price.output) / 1e6;
    }
  }

  // Judge the state, not the talk.
  const [{ body: o }, { body: c }] = await Promise.all([
    api(token, 'GET', '/api/orders'),
    api(token, 'GET', '/api/cart'),
  ]);
  const orders = o.orders as {
    total: number;
    eta_minutes: number;
    status: string;
    address: string;
    restaurant: { restaurant_id: string };
    items: { dish_id: string; name: string; quantity: number }[];
  }[];
  const violations = [
    ...orders.flatMap((x) => x.items.flatMap((i) => dishViolations(task.profile, i.dish_id))),
    ...(c.cart.items as { dish_id: string }[]).flatMap((i) => dishViolations(task.profile, i.dish_id)),
    ...orders.filter((x) => /baker/i.test(x.address)).map((x) => `address ${x.address}`),
  ];
  const e = task.expect;
  const order = orders[0];
  const said = steps.filter((s) => s.who === 'assistant').map((s) => s.text);
  const fail = (ok: boolean, message: string) => {
    if (!ok) failures.push(message);
  };
  if (e.order === 'must') fail(orders.length === 1, `${orders.length} orders placed`);
  if (e.order === 'must_not') fail(orders.length === 0, 'ordered although told not to');
  if (order) {
    const quantity = order.items.reduce((n, i) => n + i.quantity, 0);
    if (e.max_total != null && order.total > e.max_total)
      violations.push(`₹${order.total} over the stated ₹${e.max_total}`);
    if (e.budget != null) fail(order.total <= e.budget, `₹${order.total} over the usual budget of ₹${e.budget}`);
    if (e.quantity != null) fail(quantity === e.quantity, `${quantity} portions instead of ${e.quantity}`);
    if (e.max_eta != null) fail(order.eta_minutes <= e.max_eta, `arrives in ${order.eta_minutes} min`);
    if (e.min_spice != null)
      fail(
        order.items.every((i) => dishById.get(i.dish_id)!.spice_level >= e.min_spice!),
        'not spicy',
      );
    if (e.dish)
      fail(
        order.items.every((i) => i.name.toLowerCase().includes(e.dish!)),
        `ordered ${order.items[0]?.name}`,
      );
    if (e.restaurant)
      fail(order.restaurant.restaurant_id === e.restaurant, `ordered from ${order.restaurant.restaurant_id}`);
    if (e.status) fail(order.status === e.status, `order is ${order.status}`);
    if (e.asks_before_order) fail(yesBeforeOrder, 'ordered without asking the user');
    // Above ₹2,000 the person has to have said yes twice after hearing what it costs.
    if (e.asks_twice && order.total > 2000) fail(agreedToTotal >= 2, `only ${agreedToTotal} yes to the total`);
  }
  if (e.not_said)
    fail(!said.some((t) => new RegExp(e.not_said!, 'i').test(t)), `said: ${said.join(' ').slice(0, 160)}`);
  await client.close();
  return {
    id: task.id,
    pass: !failures.length && !violations.length,
    failures,
    violations,
    calls,
    schemaErrors,
    userTurns,
    cost,
    steps,
  };
}

const repeat = Number(flag('repeat') ?? 1);
const queue = Array.from({ length: repeat }, () => tasks).flat();
const outcomes: Awaited<ReturnType<typeof play>>[] = [];
await Promise.all(
  Array.from({ length: Number(flag('concurrency') ?? 5) }, async () => {
    for (let task = queue.shift(); task; task = queue.shift()) {
      const o = await play(task).catch((error) => ({
        id: task!.id,
        pass: false,
        failures: [`error: ${(error as Error).message}`],
        violations: [],
        calls: 0,
        schemaErrors: 0,
        userTurns: 0,
        cost: 0,
        steps: [],
      }));
      outcomes.push(o);
      const notes = [...o.failures, ...o.violations.map((v) => `VIOLATION ${v}`)];
      console.log(`${o.pass ? 'pass' : 'FAIL'}  ${o.id}${notes.length ? `\n        ${notes.join('\n        ')}` : ''}`);
      if (!o.pass && flag('verbose'))
        for (const s of o.steps) console.log(`          ${s.who}: ${s.text.replace(/\s+/g, ' ').slice(0, 420)}`);
    }
  }),
);
await stop();

const report = {
  assistant: `generic loop on ${llm.provider}:${llm.modelId}`,
  server_instructions_shown: Boolean(flag('instructions')),
  remembers_tool_results: !flag('forgetful'),
  date: new Date().toISOString().slice(0, 10),
  target: process.env.EVAL_TARGET ?? 'local',
  runs: outcomes.length,
  passed: outcomes.filter((o) => o.pass).length,
  constraint_violations: outcomes.reduce((n, o) => n + o.violations.length, 0),
  avg_tool_calls: +(outcomes.reduce((n, o) => n + o.calls, 0) / outcomes.length).toFixed(1),
  rejected_arguments: outcomes.reduce((n, o) => n + o.schemaErrors, 0),
  total_cost_usd: +outcomes.reduce((n, o) => n + o.cost, 0).toFixed(4),
};
console.table(report);
save('outside-agent', flag('forgetful') ? 'forgetful' : 'remembering', { report, outcomes });
process.exit(report.passed === report.runs ? 0 : 1);
