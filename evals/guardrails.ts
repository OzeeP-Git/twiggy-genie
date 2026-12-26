/** Runs the 15 guardrail tasks against TWIGGY_URL, or against a server it starts itself. */
/** "fetch failed" says nothing by itself; the reason is in the cause. */
const explain = (error: any): string => {
  const cause = error?.cause;
  const inner = (cause?.errors ?? []).map((e: any) => `${e.code} ${e.address}`).join(', ');
  return `${String(error?.message).split('\n')[0]}${cause ? ` (${[cause.code ?? cause.name, cause.message, inner].filter(Boolean).join(': ')})` : ''}`;
};
let stop = async () => {};
if (!process.env.TWIGGY_URL) ({ stop } = await (await import('./server.ts')).startServer(3192, { NO_LLM: '1' }));
const { tasks } = await import('./guardrail-tasks.ts');
const results = await Promise.all(
  tasks.map(async (t) => {
    try {
      await t.run();
      return null;
    } catch (error) {
      return explain(error);
    }
  }),
);
results.forEach((failure, i) =>
  console.log(
    `${failure === null ? 'pass' : 'FAIL'}  ${tasks[i]!.name}${failure === null ? '' : `\n      ${failure}`}`,
  ),
);
const passed = results.filter((r) => r === null).length;
console.log(`\n${passed} / ${tasks.length} guardrail tasks passed`);
await stop();
process.exit(passed === tasks.length ? 0 : 1);
export {};
