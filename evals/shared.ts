import { mkdirSync, writeFileSync } from 'node:fs';

/** Command line options: --name or --name=value. */
export const flag = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ??
  (process.argv.includes(`--${name}`) ? 'true' : undefined);

/** Which server was tested: "local", or the host in TWIGGY_URL. */
export const target = () => new URL(process.env.TWIGGY_URL!).hostname.replace('localhost', 'local');

/**
 * With --write the result goes to evals/results/<suite>/<engine>.json, with --write=name under that name.
 * The README table and the results page in the app are both made from these files.
 */
export type Suite = 'intents' | 'conversations' | 'unseen' | 'fresh' | 'edits' | 'outside-agent';
export function save(suite: Suite, engine: string, result: object) {
  const wanted = flag('write');
  if (!wanted) return;
  const name = wanted === 'true' ? engine.replace(/^.*[:/]/, '') : wanted;
  mkdirSync(`evals/results/${suite}`, { recursive: true });
  writeFileSync(`evals/results/${suite}/${name}.json`, JSON.stringify(result, null, 1));
}
