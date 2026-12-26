/**
 * Runs .vercel/output locally the way Vercel does: static files, the routes in config.json, and the bundled function copied away
 * from node_modules. INSTANCES=2 (default) alternates between two copies with separate memory, which exposes any reliance on in-process state.
 */
import { cpSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const out = path.resolve('.vercel/output'),
  port = Number(process.env.PORT ?? 3000);
const { routes } = JSON.parse(readFileSync(`${out}/config.json`, 'utf8'));
const dir = mkdtempSync(path.join(tmpdir(), 'twiggy-fn-'));
cpSync(`${out}/functions/server.func`, dir, { recursive: true });
process.env.VERCEL = '1';
process.env.NODE_ENV ??= 'production';
process.chdir(dir);
const handlers = await Promise.all(
  Array.from(
    { length: Number(process.env.INSTANCES ?? 2) },
    async (_, i) => (await import(`${pathToFileURL(`${dir}/index.mjs`)}?instance=${i}`)).default,
  ),
);
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

let turn = 0;
createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  let file;
  for (const route of routes) {
    if (route.handle === 'filesystem') {
      const f = path.join(out, 'static', pathname);
      if (path.extname(pathname) && f.startsWith(out) && existsSync(f)) {
        file = f;
        break;
      }
      continue;
    }
    if (!new RegExp(route.src).test(pathname)) continue;
    for (const [k, v] of Object.entries(route.headers ?? {})) res.setHeader(k, v);
    if (route.continue) continue;
    if (route.dest === '/server') return void handlers[turn++ % handlers.length](req, res);
    file = path.join(out, 'static', route.dest);
    break;
  }
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
  res.end(readFileSync(file));
}).listen(port, () => console.log(`Vercel output on http://localhost:${port}, ${handlers.length} instances`));
