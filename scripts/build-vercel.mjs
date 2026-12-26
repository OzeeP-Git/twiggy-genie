/** Writes .vercel/output (Vercel's Build Output API): the web app as static files and one streaming function for /api and /mcp. */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { build as buildWeb } from 'vite';

const out = '.vercel/output', fn = `${out}/functions/server.func`;
rmSync(out, { recursive: true, force: true });
await buildWeb({ root: 'web', configFile: 'web/vite.config.ts', logLevel: 'warn' });
cpSync('web/dist', `${out}/static`, { recursive: true });

mkdirSync(fn, { recursive: true });
await build({
  entryPoints: ['src/serverless.ts'], outfile: `${fn}/index.mjs`, bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: true, keepNames: true,
  external: ['pg-native', '@electric-sql/pglite'], // the embedded database is for local use only
  banner: { js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __fu(new URL('.', import.meta.url));" },
  logLevel: 'warning',
});
for (const file of ['dishes.json', 'restaurants.json']) cpSync(`data/${file}`, `${fn}/data/${file}`);
writeFileSync(`${fn}/package.json`, '{"type":"module"}');
writeFileSync(`${fn}/.vc-config.json`, JSON.stringify({
  // Same region as the Supabase database (Washington, us-east-1): one request makes several queries, so distance to the database matters most.
  runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 300, regions: ['iad1'],
}, null, 2));
writeFileSync(`${out}/config.json`, JSON.stringify({
  version: 3,
  crons: [{ path: '/api/health', schedule: '30 3 * * *' }], // a free Supabase project is paused after a quiet week
  routes: [
    { src: '^/(?!api/|mcp).*$', continue: true, headers: {
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000',
    } },
    { src: '^/assets/.*$', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '^/(api/.*|mcp)/?$', dest: '/server' },
    { handle: 'filesystem' },
    { src: '^/.*$', dest: '/index.html' },
  ],
}, null, 2));
console.log(`Vercel output ready in ${out}`);
