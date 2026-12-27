import type { LlmConfig } from '../src/agent/llm.ts';
import { useLocalSessions } from './session.ts';

/** Starts a complete Twiggy (API, MCP, Genie) in this process on an in-memory database. Used by evals and tests. */
export async function startServer(port: number, env: Record<string, string> = {}, llm?: LlmConfig) {
  Object.assign(process.env, {
    PORT: String(port),
    WEATHER_ENABLED: 'false',
    SHOW_MODEL_DETAILS: 'true',
    // Everybody here comes from one address. The dollar ceiling stays: it guards our own credit.
    LLM_DAILY_TURNS: '100000',
    LLM_DAILY_TURNS_PER_PERSON: '100000',
    LLM_DAILY_TURNS_PER_ADDRESS: '100000',
    LLM_DAILY_TURNS_GUESTS: '100000',
    TWIGGY_URL: `http://localhost:${port}`,
    ...env,
  });
  const { openDb } = await import('../src/db/index.ts');
  const { loadLlm } = await import('../src/agent/llm.ts');
  const { composeTwiggy } = await import('../src/compose.ts');
  const db = await openDb({ dir: 'memory://' });
  const { app, services, genie, close } = composeTwiggy(db, llm ?? (env.NO_LLM ? null : await loadLlm()));
  useLocalSessions(services.auth);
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
