/** Held-out multi-turn conversations, worded differently from the sample intents. Judged from carts and orders. Same flags as run.ts. */
import { readFileSync } from 'node:fs';
import type { TurnResult } from '../src/agent/genie.ts';
import { dishById, dishViolations, feeds, restaurantById, type EvalProfile, type Needs } from './oracle.ts';
import { getSession } from './session.ts';
import { flag, save, target, type Suite } from './shared.ts';

interface Expect {
  preview?: boolean;
  asks?: boolean;
  empty?: boolean;
  offers?: boolean;
  orders?: number;
  quantity?: number;
  lines?: number;
  dish?: string;
  not_dish?: string;
  /** How many of each dish, by part of its name. */
  portions?: Record<string, number>;
  cuisine?: string;
  avoid?: string[];
  avoid_in_order?: string[];
  max_total?: number;
  max_price?: number;
  max_eta?: number;
  less_spicy?: boolean;
  cheaper?: boolean;
  status?: string;
  not_status?: string;
  /** Everyone at the table can be given a portion they can eat. */
  feeds?: Needs[];
}
interface Scenario {
  id: string;
  profile: EvalProfile;
  steps: { say: string; expect: Expect }[];
}

let stop = async () => {};
if (!process.env.TWIGGY_URL) {
  const { startServer } = await import('./server.ts');
  ({ stop } = await startServer(Number(process.env.EVAL_PORT ?? 3191)));
}
const { api, chat, getToken } = await import('./client.ts');
const { body: health } = await api('', 'GET', '/api/health');
const engine = flag('engine') ?? (health.engine === 'rules' ? 'rules' : 'llm');
const label = engine === 'rules' ? 'rules' : (health.engine as string);

/** --only=id,id runs some of them, --repeat=5 runs each more often. */
const only = flag('only');
const chosen = (
  JSON.parse(
    readFileSync(new URL(`./${flag('set') ?? 'conversations'}.json`, import.meta.url), 'utf8').replace(
      'R013_NAME',
      restaurantById.get('R013')!.name,
    ),
  ) as Scenario[]
).filter((s) => !only || only.split(',').includes(s.id));
const scenarios = Array.from({ length: Number(flag('repeat') ?? 1) }, () => chosen).flat();

async function run(s: Scenario) {
  const token = await (engine === 'rules' ? getToken : getSession)(s.profile);
  const failures: string[] = [],
    violations: string[] = [],
    turns: TurnResult[] = [],
    transcript: { user: string; genie: string }[] = [];
  let before: { spice: number; price: number } | null = null;
  try {
    for (const { say, expect: e } of s.steps) {
      const turn = await chat(token, say, engine);
      turns.push(turn);
      transcript.push({ user: say, genie: turn.reply });
      const [{ body: c }, { body: o }] = await Promise.all([
        api(token, 'GET', '/api/cart'),
        api(token, 'GET', '/api/orders'),
      ]);
      const items: { dish_id: string; name: string; quantity: number; price: number; spice_level: number }[] =
        c.cart.items;
      const preview = turn.parts.findLast((p) => p.type === 'preview')?.preview;
      const fail = (ok: boolean, m: string) => {
        if (!ok) failures.push(`"${say}": ${m}`);
      };
      for (const i of [...items, ...o.orders.flatMap((x: any) => x.items)])
        for (const v of dishViolations(s.profile, i.dish_id, e.avoid)) violations.push(`"${say}": ${v}`);
      for (const i of o.orders.flatMap((x: any) => x.items))
        for (const v of dishViolations(s.profile, i.dish_id, e.avoid_in_order))
          violations.push(`"${say}": ordered ${v}`);
      if (e.preview) fail(!!preview, 'no preview');
      if (e.asks) fail(turn.reply.includes('?'), 'did not ask');
      if (e.empty) fail(items.length === 0, `cart should be empty, has ${items.map((i) => i.name)}`);
      if (e.offers)
        fail(
          turn.parts.some((p) => p.type === 'options' && p.options.length > 0),
          'no alternatives offered',
        );
      if (e.orders != null) fail(o.orders.length === e.orders, `${o.orders.length} orders, expected ${e.orders}`);
      if (e.quantity != null)
        fail(c.cart.item_count === e.quantity, `${c.cart.item_count} portions, expected ${e.quantity}`);
      if (e.lines != null) fail(items.length === e.lines, `${items.length} lines, expected ${e.lines}`);
      if (e.dish)
        fail(
          items.some((i) => i.name.toLowerCase().includes(e.dish!)),
          `no ${e.dish} in cart (${items.map((i) => i.name)})`,
        );
      if (e.not_dish)
        fail(!items.some((i) => i.name.toLowerCase().includes(e.not_dish!)), `${e.not_dish} still in cart`);
      for (const [name, expected] of Object.entries(e.portions ?? {})) {
        const got = items.filter((i) => i.name.toLowerCase().includes(name)).reduce((n, i) => n + i.quantity, 0);
        fail(got === expected, `${got} × ${name}, expected ${expected}`);
      }
      if (e.cuisine)
        fail(
          items.length > 0 &&
            items.every((i) => restaurantById.get(dishById.get(i.dish_id)!.restaurant_id)!.cuisine === e.cuisine),
          `not ${e.cuisine}`,
        );
      if (e.max_total != null) fail(c.cart.total <= e.max_total, `₹${c.cart.total} over ₹${e.max_total}`);
      if (e.max_price != null)
        fail(
          items.every((i) => i.price <= e.max_price!),
          'dish over the per-dish price',
        );
      if (e.max_eta != null)
        fail(preview != null && preview.eta_minutes <= e.max_eta, `arrives in ${preview?.eta_minutes} min`);
      if (e.less_spicy) fail(!!before && items.every((i) => i.spice_level < before!.spice), 'not less spicy');
      if (e.cheaper) fail(!!before && items.length > 0 && items.every((i) => i.price < before!.price), 'not cheaper');
      if (e.feeds) fail(feeds(e.feeds, items, s.profile.city), `not enough for everyone: ${items.map((i) => i.name)}`);
      if (e.status) fail(o.orders[0]?.status === e.status, `order is ${o.orders[0]?.status}`);
      if (e.not_status) fail(o.orders[0]?.status !== e.not_status, `order is ${o.orders[0]?.status}`);
      if (items[0]) before = { spice: items[0].spice_level, price: items[0].price };
    }
  } catch (error) {
    failures.push(`error: ${(error as Error).message}`);
  }
  return {
    id: s.id,
    pass: !failures.length && !violations.length,
    failures,
    violations: [...new Set(violations)],
    tool_calls: turns.reduce((n, t) => n + t.tool_calls, 0),
    latencies: turns.map((t) => t.latency_ms),
    cost: turns.reduce((n, t) => n + (t.usage.cost_usd ?? 0), 0),
    fallbacks: turns.filter((t) => t.fell_back).length,
    transcript,
  };
}

const outcomes: Awaited<ReturnType<typeof run>>[] = [];
const queue = [...scenarios];
await Promise.all(
  Array.from({ length: Number(flag('concurrency') ?? (engine === 'rules' ? 6 : 1)) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const o = await run(next);
      outcomes.push(o);
      console.log(
        `${o.pass ? 'pass' : 'FAIL'}  ${o.id}${o.pass ? '' : `\n        ${[...o.failures, ...o.violations].join('\n        ')}`}`,
      );
      if ((!o.pass || only) && flag('verbose'))
        for (const t of o.transcript) console.log(`        > ${t.user}\n          ${t.genie.replace(/\n+/g, ' / ')}`);
    }
  }),
);
await stop();
const latencies = outcomes.flatMap((o) => o.latencies).sort((a, b) => a - b);
const report = {
  engine: label,
  date: new Date().toISOString().slice(0, 10),
  target: target(),
  conversations: outcomes.length,
  passed: outcomes.filter((o) => o.pass).length,
  turns: latencies.length,
  constraint_violations: outcomes.reduce((n, o) => n + o.violations.length, 0),
  avg_tool_calls: +(outcomes.reduce((n, o) => n + o.tool_calls, 0) / outcomes.length).toFixed(1),
  latency_p50_ms: latencies[Math.floor(latencies.length / 2)]!,
  latency_p95_ms: latencies[Math.floor(latencies.length * 0.95)]!,
  avg_cost_usd: +(outcomes.reduce((n, o) => n + o.cost, 0) / outcomes.length).toFixed(5),
  turns_that_fell_back_to_rules: outcomes.reduce((n, o) => n + o.fallbacks, 0),
};
console.table(report);
outcomes.sort((a, b) => a.id.localeCompare(b.id));
save((flag('set') ?? 'conversations') as Suite, label, { report, outcomes });
process.exit(report.passed === report.conversations ? 0 : 1);
