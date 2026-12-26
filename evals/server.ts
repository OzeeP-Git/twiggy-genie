import type { LlmConfig } from '../src/agent/llm.ts';

/** Starts a complete Twiggy (API, MCP, Genie) in this process on an in-memory database. Used by evals and tests. */
export async function startServer(port: number, env: Record<string, string> = {}, llm?: LlmConfig) {
  Object.assign(process.env, {
    PORT: String(port),
    WEATHER_ENABLED: 'false',
    TWIGGY_URL: `http://localhost:${port}`,
    ...env,
  });
  const { openDb } = await import('../src/db/index.ts');
  const { loadLlm } = await import('../src/agent/llm.ts');
  const { composeTwiggy } = await import('../src/compose.ts');
  const db = await openDb({ dir: 'memory://' });
  const { app, services, genie, close } = composeTwiggy(db, llm ?? (env.NO_LLM ? null : await loadLlm()));
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(port, () => resolve(s));
  });
  return {
    services,
    genie,
    db,
    async stop() {
      server.close();
      server.closeAllConnections();
      await close();
      await db.close();
    },
  };
}
