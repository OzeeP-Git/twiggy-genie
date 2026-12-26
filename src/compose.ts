import type { Db } from './db/index.ts';
import { Genie } from './agent/genie.ts';
import type { LlmConfig } from './agent/llm.ts';
import { createApp } from './http/app.ts';
import { createMcpRoute } from './mcp/server.ts';
import { createServices } from './services/index.ts';

/** Wires the three pieces together. Shared by the long-running server, the Vercel function, the tests and the evals. */
export function composeTwiggy(db: Db, llm: LlmConfig | null) {
  const services = createServices(db);
  const mcp = createMcpRoute(services);
  const genie = new Genie(services, mcp, llm);
  return { services, genie, app: createApp(services, mcp, genie), close: () => mcp.close() };
}
