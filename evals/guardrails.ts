/** Runs the 15 guardrail tasks against TWIGGY_URL, or against a server it starts itself. */
let stop = async () => {};
if (!process.env.TWIGGY_URL) ({ stop } = await (await import('./server.ts')).startServer(3192, { NO_LLM: '1' }));
const { tasks } = await import('./guardrail-tasks.ts');
const results = await Promise.all(tasks.map(async (t) => { try { await t.run(); return null; } catch (error) { return (error as Error).message.split('\n')[0]!; } }));
results.forEach((failure, i) => console.log(`${failure === null ? 'pass' : 'FAIL'}  ${tasks[i]!.name}${failure === null ? '' : `\n      ${failure}`}`));
const passed = results.filter((r) => r === null).length;
console.log(`\n${passed} / ${tasks.length} guardrail tasks passed`);
await stop();
process.exit(passed === tasks.length ? 0 : 1);
export {};
