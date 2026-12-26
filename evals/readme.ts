import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

/** Rebuilds the results table in the README from evals/results, so the numbers there are always the measured ones. */
export function writeReadme() {
  const folder = 'evals/results/intents';
  const reports = readdirSync(folder)
    .filter((f) => !f.includes('first-run'))
    .map((f) => JSON.parse(readFileSync(`${folder}/${f}`, 'utf8')).report);
  const row = (name: string, f: (r: any) => unknown) => `| ${name} | ${reports.map((r) => f(r)).join(' | ')} |`;
  const table = [
    `| | ${reports.map((r) => `${r.engine === 'rules' ? 'Rules engine (no LLM)' : r.engine}`).join(' | ')} |`,
    `|---|${reports.map(() => '---').join('|')}|`,
    row('Tasks passed', (r) => `**${r.passed} / ${r.tasks}** (${Math.round((100 * r.passed) / r.tasks)}%)`),
    row('Constraint violations', (r) => r.constraint_violations),
    row('Average tool calls per task', (r) => r.avg_tool_calls_per_task),
    row('Average turns per task', (r) => r.avg_turns_per_task),
    row('Latency per turn, p50 / p95', (r) => `${r.latency_ms_per_turn.p50} / ${r.latency_ms_per_turn.p95} ms`),
    row('Average tokens per task', (r) => r.avg_tokens_per_task),
    row('Average cost per task', (r) =>
      r.avg_cost_usd_per_task == null ? 'not priced' : `$${r.avg_cost_usd_per_task}`,
    ),
    row('Turns that fell back to rules', (r) => r.turns_that_fell_back_to_rules),
    row('Date, target, parallel tasks', (r) => `${r.date}, ${r.target}, ${r.concurrency}`),
  ].join('\n');
  writeFileSync(
    'README.md',
    readFileSync('README.md', 'utf8').replace(
      /(<!-- evals:start -->)[\s\S]*(<!-- evals:end -->)/,
      (_m, a, b) => `${a}\n${table}\n${b}`,
    ),
  );
}
