import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadLlm } from './agent/llm.ts';
import { composeTwiggy } from './compose.ts';
import { openDb } from './db/index.ts';

/** Vercel entry. One warm instance serves many requests; a failed start is retried by the next one. No timer runs here: orders catch up when read. */
const start = async () => composeTwiggy(await openDb(), await loadLlm()).app;
let app: ReturnType<typeof start> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    app ??= start();
    (await app)(req, res);
  } catch (error) {
    app = undefined;
    console.error('start failed:', (error as Error).message);
    res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'Twiggy is starting or its database is unreachable. Try again in a moment.' } }));
  }
}
