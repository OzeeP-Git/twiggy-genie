import type { Db } from '../db/index.ts';
import { AppError } from '../domain/errors.ts';
import { hashToken } from './auth.ts';

/** Counts attempts in the database. A counter in memory would start from zero on every new server instance. */
export class LimitService {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** Counts one attempt and refuses once `max` have been made within the window. Keys are stored hashed: they hold addresses. */
  async hit(name: string, who: string, max: number, seconds: number, message: string) {
    const [row] = await this.db.query<{ hits: number; wait: number }>(
      `insert into rate_limits (key, hits, resets_at) values ($1, 1, now() + $2 * interval '1 second')
       on conflict (key) do update set
         hits = case when rate_limits.resets_at <= now() then 1 else rate_limits.hits + 1 end,
         resets_at = case when rate_limits.resets_at <= now() then excluded.resets_at else rate_limits.resets_at end
       returning hits, greatest(1, ceil(extract(epoch from resets_at - now())))::int as wait`,
      [`${name}:${hashToken(who).slice(0, 32)}`, seconds],
    );
    if (row!.hits > max) throw new AppError('RATE_LIMITED', message, { retry_after_seconds: row!.wait });
  }
}
