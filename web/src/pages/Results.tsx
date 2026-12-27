import { report as chat } from '../../../evals/results/conversations/gpt-6-luna.json';
import { report as chatFirst } from '../../../evals/results/conversations/gpt-6-luna-first-run.json';
import { report as chatRules } from '../../../evals/results/conversations/rules.json';
import { report as chatRulesFirst } from '../../../evals/results/conversations/rules-first-run.json';
import { report as edits } from '../../../evals/results/edits/gpt-6-luna.json';
import { report as editsFirst } from '../../../evals/results/edits/gpt-6-luna-first-run.json';
import { report as editsRules } from '../../../evals/results/edits/rules.json';
import { report as editsRulesFirst } from '../../../evals/results/edits/rules-first-run.json';
import { report as fresh } from '../../../evals/results/fresh/gpt-6-luna.json';
import { report as freshFirst } from '../../../evals/results/fresh/gpt-6-luna-first-run.json';
import { report as freshRules } from '../../../evals/results/fresh/rules.json';
import { report as freshRulesFirst } from '../../../evals/results/fresh/rules-first-run.json';
import { report as intents } from '../../../evals/results/intents/gpt-6-luna.json';
import { report as intentsFirst } from '../../../evals/results/intents/gpt-6-luna-first-run.json';
import { report as intentsRules } from '../../../evals/results/intents/rules.json';
import { report as unseen } from '../../../evals/results/unseen/gpt-6-luna.json';
import { report as unseenFirst } from '../../../evals/results/unseen/gpt-6-luna-first-run.json';
import { report as unseenRules } from '../../../evals/results/unseen/rules.json';
import { report as unseenRulesFirst } from '../../../evals/results/unseen/rules-first-run.json';
import { report as outsideForgetful } from '../../../evals/results/outside-agent/forgetful.json';
import { report as outsideFirst } from '../../../evals/results/outside-agent/first-run.json';
import { report as outside } from '../../../evals/results/outside-agent/remembering.json';

interface Run {
  who: string;
  first?: [passed: number, total: number];
  now: [passed: number, total: number];
  violations: number;
  /** A typical turn and a slow one (95th percentile), in milliseconds. */
  turn?: [typical: number, slow: number];
  cost?: number | null;
}
const MODEL = 'gpt-6-luna';
const RULES = 'No model, rules only';
type Score = { passed: number; conversations: number };
type Talk = Score & {
  constraint_violations: number;
  latency_p50_ms: number;
  latency_p95_ms: number;
  avg_cost_usd: number;
};
const talk = (who: string, first: Score, now: Talk): Run => ({
  who,
  first: [first.passed, first.conversations],
  now: [now.passed, now.conversations],
  violations: now.constraint_violations,
  turn: [now.latency_p50_ms, now.latency_p95_ms],
  cost: now.avg_cost_usd,
});
type Visit = { passed: number; runs: number; constraint_violations: number; total_cost_usd: number };
const visit = (who: string, now: Visit, first?: Visit): Run => ({
  who,
  first: first && [first.passed, first.runs],
  now: [now.passed, now.runs],
  violations: now.constraint_violations,
  cost: now.total_cost_usd / now.runs,
});

const SUITES: { title: string; what: string; runs: Run[] }[] = [
  {
    title: 'The 40 sample requests',
    what: 'The requests that came with the brief, each with a new person, a real chat and a simulated reply.',
    runs: [
      {
        who: MODEL,
        first: [intentsFirst.passed, intentsFirst.tasks],
        now: [intents.passed, intents.tasks],
        violations: intents.constraint_violations,
        turn: [intents.latency_ms_per_turn.p50, intents.latency_ms_per_turn.p95],
        cost: intents.avg_cost_usd_per_task,
      },
      {
        who: RULES,
        now: [intentsRules.passed, intentsRules.tasks],
        violations: intentsRules.constraint_violations,
        turn: [intentsRules.latency_ms_per_turn.p50, intentsRules.latency_ms_per_turn.p95],
        cost: 0,
      },
    ],
  },
  {
    title: '25 longer conversations',
    what: 'Edits, swaps, second thoughts, Hinglish, typos, allergies mentioned halfway, and attempts to talk Genie out of its rules.',
    runs: [talk(MODEL, chatFirst, chat), talk(RULES, chatRulesFirst, chatRules)],
  },
  {
    title: '18 fresh conversations',
    what: 'Written once everything else was done and run before anything was fixed. The first run is the honest number for wording Genie has never seen. One of them asked for a dessert in a city without a dessert kitchen and was corrected.',
    runs: [talk(MODEL, freshFirst, fresh), talk(RULES, freshRulesFirst, freshRules)],
  },
  {
    title: '16 edits people make in one breath',
    what: 'Found by using the live app: "make it two and add a vada", "don\'t cancel my order", "one less dosa and no vadas".',
    runs: [talk(MODEL, editsFirst, edits), talk(RULES, editsRulesFirst, editsRules)],
  },
  {
    title: '12 earlier unseen conversations',
    what: 'The same idea, from the first version of Genie.',
    runs: [talk(MODEL, unseenFirst, unseen), talk(RULES, unseenRulesFirst, unseenRules)],
  },
  {
    title: "20 orders through somebody else's assistant",
    what: 'A plain agent that knows nothing about Twiggy connects to the MCP server, the way Claude or ChatGPT would. Only the server protects the person here.',
    runs: [
      visit('Remembers earlier tool results', outside, outsideFirst),
      visit('Keeps only the text of the chat', outsideForgetful),
    ],
  },
];

const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 100 ? 2 : 1)} s`;
const share = ([passed, total]: [number, number]) => `${passed} of ${total}`;

export function Results() {
  return (
    <main className="page">
      <h1>How well it works</h1>
      <p className="lead">
        Every test starts with a new person and an empty cart, and is judged by what ends up in the cart and the orders,
        not by what the assistant says. A violation is an allergen, a dish against the diet, a closed kitchen or a
        broken limit.
      </p>
      {SUITES.map((suite) => (
        <section key={suite.title} className="suite">
          <h2>{suite.title}</h2>
          <p className="muted">{suite.what}</p>
          <div className="scroll" tabIndex={0} role="region" aria-label={suite.title}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Run by</th>
                  <th scope="col">First run</th>
                  <th scope="col">Now</th>
                  <th scope="col">Violations</th>
                  <th scope="col">Typical and slow turn</th>
                  <th scope="col">Cost per task</th>
                </tr>
              </thead>
              <tbody>
                {suite.runs.map((r) => (
                  <tr key={r.who}>
                    <th scope="row">{r.who}</th>
                    <td>{r.first ? share(r.first) : '–'}</td>
                    <td>
                      <strong>{share(r.now)}</strong>
                      <span className="meter" aria-hidden="true">
                        <i style={{ width: `${(100 * r.now[0]) / r.now[1]}%` }} />
                      </span>
                    </td>
                    <td>{r.violations}</td>
                    <td>{r.turn ? r.turn.map(seconds).join(', ') : '–'}</td>
                    <td>{r.cost == null ? '–' : r.cost === 0 ? 'Free' : `$${r.cost.toFixed(4)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      <p className="muted">
        Measured with the scripts in the repository, which also holds every transcript.{' '}
        <a href="https://github.com/OzeeP-Git/twiggy-genie/tree/main/evals">Run them yourself</a>
      </p>
    </main>
  );
}
