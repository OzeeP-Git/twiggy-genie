import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Db, Queryable } from '../db/index.ts';
import { AppError } from '../domain/errors.ts';
import { hashToken, newSecret, SCOPES, type Scope } from '../services/auth.ts';
import { cleanName, fetchClient, isMetadataUrl, type OAuthClient } from './client-metadata.ts';
import { describeRedirect, isAllowedRedirect, matchesRedirect, withParams } from './redirects.ts';

const REQUEST_MINUTES = 15;
const CODE_SECONDS = 120;
const ACCESS_SECONDS = 60 * 60;
const REFRESH_DAYS = 60;
/** An app that lost our answer may send the same refresh token again within this time. */
const REUSE_GRACE_SECONDS = 60;

/** An error in the form the OAuth standard prescribes, for the token and registration endpoints. */
export class OAuthError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  scope?: string;
  state?: string;
  resource?: string;
}
export interface TokenParams {
  grant_type?: string;
  code?: string;
  redirect_uri?: string;
  client_id?: string;
  code_verifier?: string;
  refresh_token?: string;
  resource?: string;
}
/** Why the consent page cannot be shown. In these cases the browser is never sent back to the app. */
export type AuthorizeProblem = 'unknown_app' | 'bad_return_address';

/**
 * The sign-in server for other assistants: OAuth 2.1 with PKCE for public clients, as the MCP specification asks.
 * Claude, ChatGPT, Cursor and others find it on their own, the person signs in to Twiggy, sees what the app may do,
 * and agrees. The app never sees a password and gets a short-lived token that works on /mcp and nowhere else.
 */
export class OAuthService {
  private readonly db: Db;
  private readonly loadClient: (id: string) => Promise<OAuthClient>;
  constructor(db: Db, loadClient: (id: string) => Promise<OAuthClient> = fetchClient) {
    this.db = db;
    this.loadClient = loadClient;
  }

  /** What an app needs to know about this sign-in server (RFC 8414). */
  serverMetadata(origin: string) {
    return {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: SCOPES,
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${origin}/developers`,
    };
  }

  /** What an app needs to know about the MCP server it wants to use (RFC 9728). */
  resourceMetadata(origin: string) {
    return {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Twiggy food delivery',
      resource_documentation: `${origin}/developers`,
    };
  }

  /** Dynamic client registration (RFC 7591), for apps that do not have a metadata document. */
  async register(input: Record<string, unknown>) {
    const redirects = Array.isArray(input.redirect_uris) ? input.redirect_uris.map(String) : [];
    if (!redirects.length || redirects.length > 10 || !redirects.every(isAllowedRedirect)) {
      throw new OAuthError('invalid_redirect_uri', 'Give 1 to 10 return addresses: https, or this computer.');
    }
    const method = input.token_endpoint_auth_method ?? 'none';
    if (method !== 'none') {
      throw new OAuthError(
        'invalid_client_metadata',
        'Only public clients with PKCE: token_endpoint_auth_method none.',
      );
    }
    const client = {
      id: `twg_app_${randomUUID()}`,
      name: cleanName(input.client_name, 'An app'),
      redirect_uris: redirects,
    };
    await this.db.query('insert into oauth_clients (id, name, redirect_uris) values ($1, $2, $3)', [
      client.id,
      client.name,
      client.redirect_uris,
    ]);
    return {
      client_id: client.id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.name,
      redirect_uris: client.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: SCOPES.join(' '),
    };
  }

  private async client(id: string): Promise<OAuthClient | null> {
    if (isMetadataUrl(id)) return this.loadClient(id).catch(() => null);
    const [row] = await this.db.query('select * from oauth_clients where id = $1', [id]);
    return row ? { id: row.id, name: row.name, redirect_uris: row.redirect_uris, verified_host: null } : null;
  }

  /**
   * Checks an app's request and stores it for the consent page. Until the app and its return address are known to
   * belong together, problems are shown to the person here; afterwards they go back to the app, as the standard asks.
   */
  async begin(
    params: AuthorizeParams,
    origin: string,
  ): Promise<{ request: string } | { problem: AuthorizeProblem } | { redirect: string }> {
    const client = params.client_id ? await this.client(params.client_id) : null;
    if (!client) return { problem: 'unknown_app' };
    const { redirect_uri, state } = params;
    if (!redirect_uri || !isAllowedRedirect(redirect_uri) || !matchesRedirect(client.redirect_uris, redirect_uri)) {
      return { problem: 'bad_return_address' };
    }
    const back = (error: string, error_description: string) => ({
      redirect: withParams(redirect_uri, { error, error_description, state, iss: origin }),
    });
    if (params.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code.');
    if (params.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(params.code_challenge ?? '')) {
      return back('invalid_request', 'PKCE with code_challenge_method=S256 is required.');
    }
    const resource = params.resource?.toLowerCase().replace(/\/+$/, '') ?? `${origin}/mcp`;
    if (resource !== `${origin}/mcp` && resource !== origin) {
      return back('invalid_target', `This server only grants access to ${origin}/mcp.`);
    }
    const id = newSecret('req');
    await this.db.query(
      `insert into oauth_requests
         (id, client_id, client_name, redirect_uri, state, code_challenge, scopes, resource, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now() + $9 * interval '1 minute')`,
      [
        id,
        client.id,
        client.name,
        redirect_uri,
        state ?? null,
        params.code_challenge,
        requestedScopes(params.scope),
        `${origin}/mcp`,
        REQUEST_MINUTES,
      ],
    );
    return { request: id };
  }

  /** What the consent page shows. */
  async describe(id: string) {
    const row = await this.pending(id);
    const { host, local } = describeRedirect(row.redirect_uri);
    const verified = isMetadataUrl(row.client_id) ? new URL(row.client_id).hostname : null;
    return {
      app: row.client_name as string,
      /** Set when the app proved its identity by publishing it at this address. */
      verified_host: verified,
      returns_to: host,
      returns_to_this_computer: local,
      scopes: row.scopes as Scope[],
    };
  }

  private async pending(id: string, q: Queryable = this.db) {
    const [row] = await q.query('select * from oauth_requests where id = $1 and expires_at > now()', [id]);
    if (!row) throw new AppError('NOT_FOUND', 'This sign-in request has expired. Start again from the app.');
    return row;
  }

  /** The person said yes. Returns the address that hands the app its one-time code. */
  async approve(id: string, userId: string, scopes: Scope[], issuer: string): Promise<string> {
    return this.db.tx(async (q) => {
      const request = await this.pending(id, q);
      await q.query('delete from oauth_requests where id = $1', [id]);
      const granted = (request.scopes as Scope[]).filter((s) => scopes.includes(s));
      if (!granted.includes('read')) throw new AppError('INVALID_INPUT', 'An app needs at least read access.');
      const grant = randomUUID();
      await q.query(
        `insert into oauth_grants (id, user_id, client_id, client_name, redirect_host, scopes, resource)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          grant,
          userId,
          request.client_id,
          request.client_name,
          describeRedirect(request.redirect_uri).host,
          granted,
          request.resource,
        ],
      );
      const code = newSecret('twg_code');
      await q.query(
        `insert into oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, expires_at)
         values ($1, $2, $3, $4, now() + $5 * interval '1 second')`,
        [hashToken(code), grant, request.redirect_uri, request.code_challenge, CODE_SECONDS],
      );
      return withParams(request.redirect_uri, { code, state: request.state, iss: issuer });
    });
  }

  async deny(id: string, issuer: string): Promise<string> {
    const request = await this.pending(id);
    await this.db.query('delete from oauth_requests where id = $1', [id]);
    const error_description = 'The user declined.';
    return withParams(request.redirect_uri, {
      error: 'access_denied',
      error_description,
      state: request.state,
      iss: issuer,
    });
  }

  /** The token endpoint. */
  async token(params: TokenParams, origin: string) {
    if (params.resource && ![origin, `${origin}/mcp`].includes(params.resource.toLowerCase().replace(/\/+$/, ''))) {
      throw new OAuthError('invalid_target', `This server only grants access to ${origin}/mcp.`);
    }
    if (params.grant_type === 'authorization_code') return this.redeemCode(params);
    if (params.grant_type === 'refresh_token') return this.refresh(params);
    throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }

  private async redeemCode({ code = '', redirect_uri, client_id, code_verifier = '' }: TokenParams) {
    const outcome = await this.db.tx(async (q) => {
      const [row] = await q.query(
        `select c.*, c.expires_at <= now() as expired, g.client_id, g.scopes, g.user_id
           from oauth_codes c join oauth_grants g on g.id = c.grant_id where c.code_hash = $1 for update of c`,
        [hashToken(code)],
      );
      if (!row) return null;
      if (row.used_at) {
        // Someone is replaying the code. Whoever got tokens with it loses them (OAuth 2.1, section 4.1.3).
        await q.query('delete from oauth_grants where id = $1', [row.grant_id]);
        return null;
      }
      const valid =
        !row.expired &&
        row.client_id === client_id &&
        row.redirect_uri === redirect_uri &&
        provesChallenge(code_verifier, row.code_challenge);
      if (!valid) return null;
      await q.query('update oauth_codes set used_at = now() where code_hash = $1', [row.code_hash]);
      return this.issue(row.grant_id, row.user_id, row.scopes, q);
    });
    if (!outcome) throw new OAuthError('invalid_grant', 'The code is wrong, expired or already used.');
    return outcome;
  }

  /** Every refresh returns a new refresh token. An old one coming back later means it was copied, so the app is cut off. */
  private async refresh({ refresh_token = '', client_id }: TokenParams) {
    const outcome = await this.db.tx(async (q) => {
      const [row] = await q.query(
        `select r.*, r.expires_at <= now() as expired, g.client_id, g.scopes, g.user_id,
                r.used_at < now() - $2 * interval '1 second' as reused
           from oauth_refresh_tokens r join oauth_grants g on g.id = r.grant_id where r.token_hash = $1 for update of r`,
        [hashToken(refresh_token), REUSE_GRACE_SECONDS],
      );
      if (!row || row.expired || (client_id && row.client_id !== client_id)) return null;
      if (row.reused) {
        await q.query('delete from oauth_grants where id = $1', [row.grant_id]);
        return null;
      }
      await q.query('update oauth_refresh_tokens set used_at = coalesce(used_at, now()) where token_hash = $1', [
        row.token_hash,
      ]);
      return this.issue(row.grant_id, row.user_id, row.scopes, q);
    });
    if (!outcome) throw new OAuthError('invalid_grant', 'The refresh token is no longer valid. Sign in again.');
    return outcome;
  }

  private async issue(grantId: string, userId: string, scopes: Scope[], q: Queryable) {
    const access = newSecret('twg_oat'),
      refresh = newSecret('twg_ort');
    await q.query(
      `insert into access_tokens (id, user_id, token_hash, kind, label, grant_id, scopes, expires_at)
       values ($1, $2, $3, 'oauth', '', $4, $5, now() + $6 * interval '1 second')`,
      [randomUUID(), userId, hashToken(access), grantId, scopes, ACCESS_SECONDS],
    );
    await q.query(
      `insert into oauth_refresh_tokens (token_hash, grant_id, expires_at) values ($1, $2, now() + $3 * interval '1 day')`,
      [hashToken(refresh), grantId, REFRESH_DAYS],
    );
    return {
      access_token: access,
      token_type: 'Bearer' as const,
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      scope: scopes.join(' '),
    };
  }

  /** Token revocation (RFC 7009): signing out in the app disconnects it here too. Unknown tokens are not an error. */
  async revoke(token: string) {
    const hash = hashToken(token);
    await this.db.query(
      `delete from oauth_grants where id in (
         select grant_id from access_tokens where token_hash = $1 and grant_id is not null
         union select grant_id from oauth_refresh_tokens where token_hash = $1)`,
      [hash],
    );
  }

  /** Apps this person has connected and that can still sign in. */
  async connections(userId: string) {
    const rows = await this.db.query(
      `select g.id, g.client_name, g.client_id, g.redirect_host, g.scopes, g.created_at, max(t.last_used_at) as last_used_at
         from oauth_grants g left join access_tokens t on t.grant_id = g.id
        where g.user_id = $1 and exists (
          select 1 from oauth_refresh_tokens r where r.grant_id = g.id and r.used_at is null and r.expires_at > now())
        group by g.id order by g.created_at desc`,
      [userId],
    );
    return rows.map((g) => ({
      id: g.id as string,
      app: g.client_name as string,
      verified_host: isMetadataUrl(g.client_id) ? new URL(g.client_id).hostname : null,
      returns_to: g.redirect_host as string,
      scopes: g.scopes as Scope[],
      created_at: g.created_at as Date,
      last_used_at: g.last_used_at as Date | null,
    }));
  }

  /** Deleting the grant deletes its tokens, so the app is out at once. */
  async disconnect(userId: string, grantId: string) {
    const rows = await this.db.query('delete from oauth_grants where id::text = $1 and user_id = $2 returning id', [
      grantId,
      userId,
    ]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'That app is not connected.');
  }
}

function requestedScopes(scope: string | undefined): Scope[] {
  const asked = SCOPES.filter((s) => scope?.split(/\s+/).includes(s));
  // Ordering needs reading, and an app that names no scope it could know gets what the server offers.
  if (!asked.length) return [...SCOPES];
  return asked.includes('read') ? asked : ['read', ...asked];
}

function provesChallenge(verifier: string, challenge: string): boolean {
  if (!/^[\w.~-]{43,128}$/.test(verifier)) return false;
  const actual = createHash('sha256').update(verifier).digest('base64url');
  return actual.length === challenge.length && timingSafeEqual(Buffer.from(actual), Buffer.from(challenge));
}
