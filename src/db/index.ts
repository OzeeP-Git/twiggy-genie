import { logError } from '../log.ts';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.ts';
import { acquire, giveBack } from './acquire.ts';
import { SCHEMA_VERSION, schema, TABLES } from './schema.ts';
import { supabaseCa } from './supabase-ca.ts';

export type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  /** Runs fn in one transaction. Throwing rolls everything back. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

async function connectPostgres(url: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const target = new URL(url);
  const supabase = /\.supabase\.(com|co)$/.test(target.hostname);
  // pg would let sslmode in the URL override the ssl option, so the certificate check is set here only.
  if (supabase) for (const key of ['sslmode', 'supa']) target.searchParams.delete(key);
  const pool = new pg.Pool({
    connectionString: target.toString(),
    ...(supabase ? { ssl: { ca: supabaseCa } } : {}),
    // Serverless instances come and go: keep few connections and let them close quickly.
    max: config.serverless ? 4 : 10,
    idleTimeoutMillis: config.serverless ? 5_000 : 30_000,
    connectionTimeoutMillis: 3_000,
    keepAlive: true, // see acquire() for the retries
  });
  pool.on('error', (error) => logError('postgres pool', error));
  const use = async <T>(work: (client: import('pg').PoolClient) => Promise<T>): Promise<T> => {
    const client = await acquire<import('pg').PoolClient>(pool, { dropStale: config.serverless });
    try {
      const result = await work(client);
      giveBack(client);
      return result;
    } catch (error) {
      giveBack(client, error);
      throw error;
    }
  };
  const on = (client: import('pg').PoolClient): Queryable => ({
    query: async <T extends Row>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[],
  });
  return {
    query: (sql, params) => use((client) => on(client).query(sql, params)),
    tx: (fn) =>
      use(async (client) => {
        try {
          await client.query('begin');
          const result = await fn(on(client));
          await client.query('commit');
          return result;
        } catch (error) {
          await client.query('rollback').catch(() => {});
          throw error;
        }
      }),
    close: () => pool.end(),
  };
}

async function connectEmbedded(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (!dir.startsWith('memory://')) mkdirSync(dir, { recursive: true });
  const lite = await PGlite.create(dir);
  return {
    query: async <T extends Row>(sql: string, params: unknown[] = []) => (await lite.query<T>(sql, params)).rows,
    tx: (fn) =>
      lite.transaction((t) =>
        fn({
          query: async <T extends Row>(sql: string, params: unknown[] = []) => (await t.query<T>(sql, params)).rows,
        }),
      ) as Promise<any>,
    close: () => lite.close(),
  };
}

async function setUp(db: Db) {
  const version = async (q: Queryable) => {
    const [table] = await q.query("select to_regclass('schema_version')::text as name");
    return table?.name
      ? ((await q.query<{ version: number }>('select version from schema_version'))[0]?.version ?? 0)
      : 0;
  };
  if ((await version(db)) >= SCHEMA_VERSION) return;
  const statements = schema
    .replace(/--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  await db.tx(async (q) => {
    await q.query('select pg_advisory_xact_lock(72391)'); // several instances may start at once
    if ((await version(q)) >= SCHEMA_VERSION) return;
    for (const statement of statements) await q.query(statement);
    await seed(q);
    await q.query('create table if not exists schema_version (version integer not null)');
    for (const table of TABLES) await q.query(`alter table ${table} enable row level security`);
    await q.query('delete from schema_version');
    await q.query('insert into schema_version (version) values ($1)', [SCHEMA_VERSION]);
  });
}

/** Loads the supplied dataset. Upserts, so ids stay stable and a re-run is harmless. */
async function seed(q: Queryable) {
  const read = async (file: string) => readFile(path.resolve('data', file), 'utf8');
  await q.query(
    `insert into restaurants select * from jsonb_to_recordset($1::jsonb)
         as r(id text, name text, city text, cuisine text, description text, lat float8, lng float8, rating float8, open_hours text, is_open bool, price_band int)
       on conflict (id) do nothing`,
    [await read('restaurants.json')],
  );
  await q.query(
    `insert into dishes select id, restaurant_id, name, veg_type, jain_friendly, spice_level,
              array(select jsonb_array_elements_text(d.allergens)), price, prep_minutes, rating
         from jsonb_to_recordset($1::jsonb)
         as d(id text, restaurant_id text, name text, veg_type text, jain_friendly bool, spice_level int, allergens jsonb, price int, prep_minutes int, rating float8)
       on conflict (id) do nothing`,
    [await read('dishes.json')],
  );
}

export async function openDb(options: { url?: string; dir?: string } = {}): Promise<Db> {
  const url = options.url ?? (options.dir ? '' : config.databaseUrl);
  if (!url && config.serverless)
    throw new Error(
      'Set DATABASE_URL or connect a Supabase project: a serverless function has no disk for the embedded database.',
    );
  const db = url ? await connectPostgres(url) : await connectEmbedded(options.dir ?? config.dataDir);
  await setUp(db);
  return db;
}
