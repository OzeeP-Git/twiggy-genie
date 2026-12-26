import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db, Queryable } from '../db/index.ts';
import { normalizeAllergens } from '../domain/allergens.ts';
import { parseDiet, type Diet } from '../domain/diet.ts';
import { AppError } from '../domain/errors.ts';
import { deliveryPoint, parseArea, parseCity } from '../domain/geo.ts';

type Scrypt = (password: string, salt: Buffer, length: number, options: object) => Promise<Buffer>;
const scrypt = promisify(scryptCb) as Scrypt;
const cost = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/**
 * How orders by assistants other than Genie are agreed to: in their chat, or by the person's own tap in Twiggy
 * for big orders or for all of them.
 */
export const APPROVALS = ['chat', 'big', 'always'] as const;
type Approval = (typeof APPROVALS)[number];

export interface Profile {
  user_id: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  address_line: string;
  area: string | null;
  city: string;
  lat: number;
  lng: number;
  approval: Approval;
}
export interface ProfileInput {
  diet?: unknown;
  allergens?: string[];
  budget?: number | null;
  city?: unknown;
  area?: string | null;
  address_line?: string;
  lat?: number;
  lng?: number;
  approval?: Approval;
}
export interface User {
  id: string;
  email: string | null;
  name: string;
  /** A guest has no password: made by the demo button or for an automated test. */
  kind: 'member' | 'eval';
}

/** read: menus, profile, cart, orders. order: also change the cart and place or cancel orders. */
export const SCOPES = ['read', 'order'] as const;
export type Scope = (typeof SCOPES)[number];
/** session: Twiggy's own web app. mcp: a token the person created. oauth: a connected app such as Claude. */
type TokenKind = 'session' | 'mcp' | 'oauth';
export interface Caller {
  user: User;
  kind: TokenKind;
  /** The connected app, or the name the person gave the token. */
  name: string;
  scopes: Scope[];
  expiresAt: Date;
}

const NO_ADDRESS = 'City centre';
/** "Flat 4, Indiranagar" without the city. */
export const streetAddress = ({ address_line, area }: Pick<Profile, 'address_line' | 'area'>) =>
  [address_line === NO_ADDRESS && area ? '' : address_line, area].filter(Boolean).join(', ');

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
const cleanEmail = (email: string) => email.trim().toLowerCase();

interface NewUser {
  email: string | null;
  passwordHash: string | null;
  name: string;
  kind: User['kind'];
}

export class AuthService {
  private readonly db: Db;
  private readonly decoy = hashPassword(randomBytes(12).toString('hex'));
  constructor(db: Db) {
    this.db = db;
  }

  async signUp(input: { email: string; password: string; name: string } & ProfileInput) {
    const email = cleanEmail(input.email);
    const passwordHash = await hashPassword(input.password);
    const user = await this.db.tx(async (q) => {
      await assertEmailFree(email, q);
      return this.createUser(q, { email, passwordHash, name: input.name.trim(), kind: 'member' }, input);
    });
    return { user, token: await this.issueToken(user.id, 'session', 'Web session', 30) };
  }

  async logIn(emailRaw: string, password: string) {
    const [row] = await this.db.query('select * from users where email = $1', [cleanEmail(emailRaw)]);
    // Hash either way so a wrong email takes as long as a wrong password.
    const ok = await verifyPassword(password, row?.password_hash ?? (await this.decoy));
    if (!row || !ok) throw new AppError('UNAUTHENTICATED', 'That email and password do not match.');
    return { user: toUser(row), token: await this.issueToken(row.id, 'session', 'Web session', 30) };
  }

  /** A fresh, isolated user without a password: for automated tests (MCP token) and the demo button (web session). */
  async createGuest(profile: ProfileInput, kind: 'mcp' | 'session' = 'mcp') {
    const guest: NewUser = { email: null, passwordHash: null, name: 'Guest', kind: 'eval' };
    const user = await this.db.tx((q) => this.createUser(q, guest, profile));
    return { user, token: await this.issueToken(user.id, kind, kind === 'mcp' ? 'Test token' : 'Demo session', 7) };
  }

  /** Turns a guest into a member, keeping their profile, cart and orders. */
  async keepGuest(userId: string, input: { email: string; password: string; name: string }): Promise<User> {
    const email = cleanEmail(input.email);
    const passwordHash = await hashPassword(input.password);
    return this.db.tx(async (q) => {
      await assertEmailFree(email, q);
      const [row] = await q.query(
        `update users set email = $2, password_hash = $3, name = $4, kind = 'member'
          where id = $1 and kind = 'eval' returning *`,
        [userId, email, passwordHash, input.name.trim()],
      );
      if (!row) throw new AppError('INVALID_INPUT', 'This account already has an email and password.');
      await q.query(`update access_tokens set expires_at = now() + interval '30 days' where user_id = $1`, [userId]);
      return toUser(row);
    });
  }

  private async createUser(q: Queryable, u: NewUser, p: ProfileInput): Promise<User> {
    const id = randomUUID();
    const city = parseCity(p.city ?? 'Bengaluru');
    const area = parseArea(city, p.area);
    const { lat, lng } = deliveryPoint(city, area, p);
    await q.query('insert into users (id, email, password_hash, name, kind) values ($1, $2, $3, $4, $5)', [
      id,
      u.email,
      u.passwordHash,
      u.name,
      u.kind,
    ]);
    await q.query(
      `insert into profiles (user_id, diet, allergens, budget, address_line, area, city, lat, lng, approval)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        parseDiet(p.diet ?? 'nonveg'),
        normalizeAllergens(p.allergens ?? []),
        p.budget ?? null,
        p.address_line?.trim() || NO_ADDRESS,
        area,
        city,
        lat,
        lng,
        p.approval ?? 'chat',
      ],
    );
    await q.query('insert into carts (user_id) values ($1)', [id]);
    return { id, email: u.email, name: u.name, kind: u.kind };
  }

  async changePassword(userId: string, current: string, next: string, keepToken: string) {
    const [row] = await this.db.query('select password_hash from users where id = $1', [userId]);
    if (!row?.password_hash || !(await verifyPassword(current, row.password_hash))) {
      throw new AppError('INVALID_INPUT', 'Your current password is not right.');
    }
    await this.db.query('update users set password_hash = $2 where id = $1', [userId, await hashPassword(next)]);
    await this.signOutElsewhere(userId, keepToken);
  }

  /** Ends every other web session. Connected apps and personal tokens are managed separately. */
  async signOutElsewhere(userId: string, keepToken: string) {
    await this.db.query(`delete from access_tokens where user_id = $1 and kind = 'session' and token_hash <> $2`, [
      userId,
      hashToken(keepToken),
    ]);
  }

  /** Removes the person and everything that belongs to them. */
  async deleteAccount(userId: string) {
    await this.db.query('delete from users where id = $1', [userId]);
  }

  async issueToken(userId: string, kind: 'session' | 'mcp', label: string, days: number) {
    const token = newSecret(kind === 'mcp' ? 'twg_mcp' : 'twg_web');
    await this.db.query(
      `insert into access_tokens (id, user_id, token_hash, kind, label, expires_at)
       values ($1, $2, $3, $4, $5, now() + $6 * interval '1 day')`,
      [randomUUID(), userId, hashToken(token), kind, label, days],
    );
    return token;
  }

  /** Only the hash is stored, so a leaked table does not leak usable tokens. */
  async authenticate(token: string): Promise<Caller> {
    const [row] = await this.db.query(
      `with used as (
         update access_tokens set last_used_at = now()
          where token_hash = $1 and kind <> 'session'
            and (last_used_at is null or last_used_at < now() - interval '1 minute'))
       select u.id, u.email, u.name, u.kind, t.expires_at, t.kind as token_kind, t.label, t.scopes, g.client_name
         from access_tokens t join users u on u.id = t.user_id left join oauth_grants g on g.id = t.grant_id
        where t.token_hash = $1 and t.expires_at > now()`,
      [hashToken(token)],
    );
    if (!row) throw new AppError('UNAUTHENTICATED', 'Missing, invalid or expired token.');
    return {
      user: toUser(row),
      kind: row.token_kind,
      name: row.client_name ?? row.label,
      scopes: row.scopes,
      expiresAt: row.expires_at,
    };
  }

  async logOut(token: string) {
    await this.db.query('delete from access_tokens where token_hash = $1', [hashToken(token)]);
  }

  listTokens(userId: string) {
    return this.db.query(
      `select id, label, created_at, last_used_at, expires_at from access_tokens
        where user_id = $1 and kind = 'mcp' and expires_at > now() order by created_at desc`,
      [userId],
    );
  }
  async revokeToken(userId: string, id: string) {
    const rows = await this.db.query(
      `delete from access_tokens where id::text = $1 and user_id = $2 and kind = 'mcp' returning id`,
      [id, userId],
    );
    if (!rows.length) throw new AppError('NOT_FOUND', 'No such token.');
  }

  async profile(userId: string, q: Queryable = this.db): Promise<Profile> {
    const [row] = await q.query<Profile>(
      `select user_id, diet, allergens, budget, address_line, area, city, lat, lng, approval
         from profiles where user_id = $1`,
      [userId],
    );
    if (!row) throw new AppError('NOT_FOUND', 'No profile for this user.');
    return row;
  }

  async updateProfile(userId: string, input: ProfileInput): Promise<Profile> {
    return this.db.tx(async (q) => {
      const now = await this.profile(userId, q);
      const city = input.city === undefined ? now.city : parseCity(input.city);
      const moved = city !== now.city;
      const area = input.area === undefined ? (moved ? null : now.area) : parseArea(city, input.area);
      const point = moved || area !== now.area || input.lat != null ? deliveryPoint(city, area, input) : now;
      await q.query(
        `update profiles set diet = $2, allergens = $3, budget = $4, address_line = $5, area = $6, city = $7,
                lat = $8, lng = $9, approval = $10, updated_at = now() where user_id = $1`,
        [
          userId,
          input.diet === undefined ? now.diet : parseDiet(input.diet),
          input.allergens ? normalizeAllergens(input.allergens) : now.allergens,
          input.budget === undefined ? now.budget : input.budget,
          input.address_line?.trim() || (moved || input.address_line !== undefined ? NO_ADDRESS : now.address_line),
          area,
          city,
          point.lat,
          point.lng,
          input.approval ?? now.approval,
        ],
      );
      // The rules just changed, so anything confirmed under the old rules is void.
      await q.query('update carts set version = version + 1 where user_id = $1', [userId]);
      return this.profile(userId, q);
    });
  }
}

const toUser = (row: Record<string, any>): User => ({ id: row.id, email: row.email, name: row.name, kind: row.kind });

async function assertEmailFree(email: string, q: Queryable) {
  const [taken] = await q.query('select 1 from users where email = $1', [email]);
  if (taken) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists. Log in instead.');
}
