import path from 'node:path';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : fallback;
};

/** DATABASE_URL first, then POSTGRES_URL, which the Supabase integration on Vercel sets. A value that is not a Postgres address is skipped, not trusted. */
export function pickDatabaseUrl(env: Record<string, string | undefined>): string {
  for (const name of ['DATABASE_URL', 'POSTGRES_URL']) {
    const value = env[name]?.trim();
    if (!value) continue;
    if (/^postgres(ql)?:\/\/[^/]+/.test(value)) return value;
    console.warn(`${name} is not a postgres:// address and is ignored.`);
  }
  return '';
}

export const config = {
  port: num('PORT', 3000),
  /** Postgres URL. Empty means an embedded Postgres (PGlite) stored in DATA_DIR. */
  databaseUrl: pickDatabaseUrl(process.env),
  dataDir: process.env.DATA_DIR ?? path.resolve('.data/pg'),
  publicUrl: (process.env.PUBLIC_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, ''),
  production: process.env.NODE_ENV === 'production',
  evalTokenEnabled: process.env.EVAL_TOKEN_ENABLED !== 'false',
  /** One simulator step. ACCEPTED at 1 step, PREPARING at 2, OUT_FOR_DELIVERY at 4, DELIVERED at 6. */
  simStepSeconds: num('SIM_STEP_SECONDS', 30),
  confirmationTtlSeconds: num('CONFIRMATION_TTL_SECONDS', 600),
  /** Chat turns per day that may use the paid model, for everyone together. After that Genie runs on its rules engine. */
  llmDailyTurns: num('LLM_DAILY_TURNS', 500),
  serverless: Boolean(process.env.VERCEL),
  weatherEnabled: process.env.WEATHER_ENABLED !== 'false',
};

/** Business rules that must hold no matter which client is talking to us. */
export const rules = {
  highValueRupees: 2000,
  maxQuantityPerDish: 50,
} as const;
