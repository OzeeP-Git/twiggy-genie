import { AppError } from '../domain/errors.ts';

/** The part of a pg pool this needs, so it can be tested without a database. */
export interface PoolLike<C extends ClientLike> {
  connect(): Promise<C>;
}
export interface ClientLike {
  release(destroy?: boolean): void;
}

const ATTEMPTS = 5;
/** A serverless instance can be paused with open connections that the pooler has since closed. */
const STALE_MS = 4_000;
const lastUsed = new WeakMap<object, number>();

/**
 * Opens a connection, trying again when that fails, so a brief network or pooler hiccup does not become an error page.
 * This is safe to repeat because no query has been sent yet.
 * Queries themselves are never retried: one that failed halfway may already have changed something.
 */
export async function acquire<C extends ClientLike>(
  pool: PoolLike<C>,
  options: { dropStale: boolean; pauseMs?: number },
): Promise<C> {
  for (let attempt = 1; ;) {
    try {
      const client = await pool.connect();
      const used = lastUsed.get(client);
      if (options.dropStale && used !== undefined && Date.now() - used > STALE_MS) {
        client.release(true);
        continue;
      }
      return client;
    } catch (error) {
      if (attempt >= ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, (options.pauseMs ?? 150) * attempt));
      attempt++;
    }
  }
}

/** Gives a connection back. One that failed at the network level is thrown away instead of being handed to the next caller. */
export function giveBack(client: ClientLike, error?: unknown) {
  // SQL errors carry a five-character state and our own refusals are AppErrors. Both leave the connection healthy.
  const { code = '', message = '' } = (error ?? {}) as { code?: string; message?: string };
  const broken =
    !(error instanceof AppError) &&
    !/^[0-9A-Z]{5}$/.test(code) &&
    /connection|socket|terminated|timeout|ECONN|EPIPE/i.test(`${code} ${message}`);
  lastUsed.set(client, Date.now());
  client.release(broken);
}
