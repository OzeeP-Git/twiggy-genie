import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db, Queryable } from '../db/index.ts';
import { AppError } from '../domain/errors.ts';
import { parseDiet, type Diet } from '../domain/diet.ts';
import { normalizeAllergens } from '../domain/allergens.ts';
import { parseCity, pinWithinCity } from '../domain/geo.ts';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, length: number, options: object) => Promise<Buffer>;
const cost = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export interface Profile {
  user_id: string; diet: Diet; allergens: string[]; budget: number | null;
  address_line: string; city: string; lat: number; lng: number;
}
export interface ProfileInput {
  diet?: unknown; allergens?: string[]; budget?: number | null; city?: unknown; address_line?: string; lat?: number; lng?: number;
}
export interface User { id: string; email: string | null; name: string; kind: 'member' | 'eval' }

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newSecret = (prefix: string) => `${prefix}_${randomBytes(24).toString('base64url')}`;

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await scrypt(password, salt, 32, cost)).toString('base64')}`;
}
async function verifyPassword(password: string, stored: string) {
  const [salt = '', hash = ''] = stored.split(':');
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), 32, cost);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export class AuthService {
  private readonly db: Db;
  private readonly decoy = hashPassword(randomBytes(12).toString('hex'));
  constructor(db: Db) { this.db = db; }

  async signUp(input: { email: string; password: string; name: string } & ProfileInput) {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await hashPassword(input.password);
    const user = await this.db.tx(async (q) => {
      const [taken] = await q.query('select 1 from users where email = $1', [email]);
      if (taken) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists. Log in instead.');
      return this.createUser(q, { email, passwordHash, name: input.name.trim(), kind: 'member' }, input);
    });
    return { user, token: await this.issueToken(user.id, 'session', 'Web session', 30) };
  }

  async logIn(emailRaw: string, password: string) {
    const [row] = await this.db.query('select * from users where email = $1', [emailRaw.trim().toLowerCase()]);
    // Hash either way so a wrong email takes as long as a wrong password.
    const ok = await verifyPassword(password, row?.password_hash ?? await this.decoy);
    if (!row || !ok) throw new AppError('UNAUTHENTICATED', 'That email and password do not match.');
    const user: User = { id: row.id, email: row.email, name: row.name, kind: row.kind };
    return { user, token: await this.issueToken(user.id, 'session', 'Web session', 30) };
  }

  /** A fresh, isolated user without a password: for automated tests (MCP token) and the demo button (web session). */
  async createGuest(profile: ProfileInput, kind: 'mcp' | 'session' = 'mcp') {
    const user = await this.db.tx((q) => this.createUser(q, { email: null, passwordHash: null, name: 'Guest', kind: 'eval' }, profile));
    return { user, token: await this.issueToken(user.id, kind, kind === 'mcp' ? 'Eval token' : 'Demo session', 7) };
  }

  private async createUser(q: Queryable, u: { email: string | null; passwordHash: string | null; name: string; kind: User['kind'] }, p: ProfileInput): Promise<User> {
    const id = randomUUID();
    const city = parseCity(p.city ?? 'Bengaluru');
    const pin = pinWithinCity(city, p);
    await q.query('insert into users (id, email, password_hash, name, kind) values ($1, $2, $3, $4, $5)', [id, u.email, u.passwordHash, u.name, u.kind]);
    await q.query(
      'insert into profiles (user_id, diet, allergens, budget, address_line, city, lat, lng) values ($1, $2, $3, $4, $5, $6, $7, $8)',
      [id, parseDiet(p.diet ?? 'nonveg'), normalizeAllergens(p.allergens ?? []), p.budget ?? null, p.address_line?.trim() || 'City centre', city, pin.lat, pin.lng]);
    await q.query('insert into carts (user_id) values ($1)', [id]);
    return { id, email: u.email, name: u.name, kind: u.kind };
  }

  async issueToken(userId: string, kind: 'session' | 'mcp', label: string, days: number) {
    const token = newSecret(kind === 'mcp' ? 'twg_mcp' : 'twg_web');
    await this.db.query(
      `insert into access_tokens (id, user_id, token_hash, kind, label, expires_at) values ($1, $2, $3, $4, $5, now() + $6 * interval '1 day')`,
      [randomUUID(), userId, hashToken(token), kind, label, days]);
    return token;
  }

  /** Only the hash is stored, so a leaked table does not leak usable tokens. */
  async authenticate(token: string) {
    const [row] = await this.db.query(
      `select u.id, u.email, u.name, u.kind, t.expires_at, t.kind as token_kind from access_tokens t join users u on u.id = t.user_id
        where t.token_hash = $1 and t.expires_at > now()`, [hashToken(token)]);
    if (!row) throw new AppError('UNAUTHENTICATED', 'Missing, invalid or expired token.');
    return {
      user: { id: row.id, email: row.email, name: row.name, kind: row.kind } as User,
      expiresAt: row.expires_at as Date, tokenKind: row.token_kind as 'session' | 'mcp',
    };
  }

  async logOut(token: string) { await this.db.query('delete from access_tokens where token_hash = $1', [hashToken(token)]); }

  listTokens(userId: string) {
    return this.db.query(`select id, label, created_at, expires_at from access_tokens where user_id = $1 and kind = 'mcp' and expires_at > now() order by created_at desc`, [userId]);
  }
  async revokeToken(userId: string, id: string) {
    const rows = await this.db.query(`delete from access_tokens where id::text = $1 and user_id = $2 and kind = 'mcp' returning id`, [id, userId]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'No such token.');
  }

  async profile(userId: string, q: Queryable = this.db): Promise<Profile> {
    const [row] = await q.query<Profile>('select user_id, diet, allergens, budget, address_line, city, lat, lng from profiles where user_id = $1', [userId]);
    if (!row) throw new AppError('NOT_FOUND', 'No profile for this user.');
    return row;
  }

  async updateProfile(userId: string, input: ProfileInput): Promise<Profile> {
    return this.db.tx(async (q) => {
      const now = await this.profile(userId, q);
      const city = input.city === undefined ? now.city : parseCity(input.city);
      const moved = city !== now.city;
      const pin = input.lat != null || moved ? pinWithinCity(city, input) : now;
      const address = input.address_line?.trim() || (moved ? 'City centre' : now.address_line);
      await q.query(
        `update profiles set diet = $2, allergens = $3, budget = $4, address_line = $5, city = $6, lat = $7, lng = $8, updated_at = now() where user_id = $1`,
        [userId, input.diet === undefined ? now.diet : parseDiet(input.diet), input.allergens ? normalizeAllergens(input.allergens) : now.allergens,
          input.budget === undefined ? now.budget : input.budget, address, city, pin.lat, pin.lng]);
      // The rules just changed, so anything confirmed under the old rules is void.
      await q.query('update carts set version = version + 1 where user_id = $1', [userId]);
      return this.profile(userId, q);
    });
  }
}
