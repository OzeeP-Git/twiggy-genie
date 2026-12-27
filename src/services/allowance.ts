import { config } from '../config.ts';
import type { Usage } from '../agent/llm.ts';
import type { Db } from '../db/index.ts';
import type { LimitService } from './limits.ts';

/** Set aside for a turn before it starts, in dollars: several times what a usual one costs. */
const RESERVE_USD = 0.01;
/** Prices are for plain input. Text that is written to the provider's cache costs a quarter more. */
const CACHE_WRITES = 1.25;
const DAY = 86_400;

export interface Asker {
  userId: string;
  address: string;
  /** Anyone can become a guest at once and as often as they like, so guests cannot use up everything. */
  guest: boolean;
}
export interface Claim {
  /** Replaces what was set aside by what the turn cost. An unknown cost, or a turn never settled, keeps its reserve. */
  settle(costUsd: number | null, tokens?: Omit<Usage, 'cost_usd'>): Promise<void>;
}

/** Who may use the paid model, how often, and for how much money a day. Counted in the database, across instances. */
export class AllowanceService {
  private readonly db: Db;
  private readonly limits: LimitService;
  constructor(db: Db, limits: LimitService) {
    this.db = db;
    this.limits = limits;
  }

  /** Null means: answer without the model. Whoever is over their own share takes nothing from everybody's. */
  async claim({ userId, address, guest }: Asker): Promise<Claim | null> {
    const { turns, perPerson, perAddress, guests, usd } = config.llmDaily;
    if (Math.min(turns, perPerson, perAddress, guest ? guests : 1) < 1 || usd < RESERVE_USD) return null;
    if (!(await this.limits.allows('model turns by person', userId, perPerson, DAY))) return null;
    if (!(await this.limits.allows('model turns by address', address, perAddress, DAY))) return null;
    // One statement, so turns that start at the same moment cannot slip past the last free place together.
    const [row] = await this.db.query<{ day: string }>(
      `insert into llm_usage as used (day, turns, guest_turns, cost_usd)
       values ((now() at time zone 'Asia/Kolkata')::date, 1, $1::int, $2::float8)
       on conflict (day) do update set
         turns = used.turns + 1,
         guest_turns = used.guest_turns + $1::int,
         cost_usd = used.cost_usd + $2::float8
       where used.turns < $3::int
         and used.guest_turns + $1::int <= $4::int
         and used.cost_usd + $2::float8 <= $5::float8
       returning day::text as day`,
      [guest ? 1 : 0, RESERVE_USD, turns, guest ? guests : turns, usd],
    );
    if (!row) return null;
    return {
      settle: async (costUsd, tokens) => {
        const difference = costUsd === null ? 0 : costUsd * CACHE_WRITES - RESERVE_USD;
        await this.db.query(
          `update llm_usage set
             cost_usd = greatest(0, cost_usd + $2::float8),
             input_tokens = input_tokens + $3::bigint,
             cached_tokens = cached_tokens + $4::bigint,
             output_tokens = output_tokens + $5::bigint
           where day = $1::date`,
          [row.day, difference, tokens?.input_tokens ?? 0, tokens?.cached_tokens ?? 0, tokens?.output_tokens ?? 0],
        );
      },
    };
  }
}
