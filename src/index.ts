import { config } from './config.ts';
import { openDb } from './db/index.ts';
import { loadLlm } from './agent/llm.ts';
import { composeTwiggy } from './compose.ts';

const db = await openDb();
const { app, services, genie, close } = composeTwiggy(db, await loadLlm());
services.orders.startSimulator();

const server = app.listen(config.port, () => {
  console.log(
    `Twiggy on http://localhost:${config.port}  MCP at /mcp  agent: ${genie.llm ? `${genie.llm.provider} ${genie.llm.modelId}` : 'rules (no LLM key set)'}  db: ${config.databaseUrl ? 'postgres' : 'embedded'}`,
  );
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  services.orders.stopSimulator();
  server.close();
  server.closeAllConnections();
  await close().catch(() => {});
  await db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
