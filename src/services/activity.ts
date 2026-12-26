import type { Db } from '../db/index.ts';

export interface Activity {
  assistant: string;
  tool: string;
  ok: boolean;
  detail: string;
  at: string;
}

/** What other assistants did on someone's account, for that person to see. Genie is not listed: its steps are in the chat. */
export class ActivityService {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async record(userId: string, entry: Omit<Activity, 'at'>) {
    await this.db.query(
      'insert into assistant_activity (user_id, assistant, tool, ok, detail) values ($1, $2, $3, $4, $5)',
      [userId, entry.assistant, entry.tool, entry.ok, entry.detail.slice(0, 300)],
    );
  }

  async list(userId: string, limit = 30): Promise<Activity[]> {
    const rows = await this.db.query(
      'select assistant, tool, ok, detail, at from assistant_activity where user_id = $1 order by id desc limit $2',
      [userId, limit],
    );
    return rows.map((r) => ({ ...r, at: (r.at as Date).toISOString() })) as Activity[];
  }
}
