/** Starts everything the browser tests need: Twiggy with an empty in-memory database, and a page that acts as another chat app. */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { startServer } from '../../evals/server.ts';

const port = Number(process.env.BROWSER_PORT ?? 3460);
await startServer(port, { NO_LLM: '1', SIM_STEP_SECONDS: process.env.SIM_STEP_SECONDS ?? '1' });
const host = await build({
  entryPoints: ['tests/browser/host.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
});
createServer((req, res) => {
  const script = req.url === '/host.js';
  res.setHeader('Content-Type', script ? 'text/javascript' : 'text/html');
  res.end(script ? host.outputFiles[0]!.contents : readFileSync('tests/browser/host.html'));
}).listen(port + 1, () => console.log(`Twiggy on ${port}, another chat app on ${port + 1}`));
