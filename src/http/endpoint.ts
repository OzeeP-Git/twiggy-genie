import type { Express, Request, Response } from 'express';
import type { z } from 'zod';
import { AppError } from '../domain/errors.ts';
import type { Caller, User } from '../services/auth.ts';
import type { Services } from '../services/index.ts';
import { assertSameSite, bearerToken, originOf, parse, sessionCookie } from './middleware.ts';

/**
 * public: anyone. user: a signed-in person, or a token they made. owner: only the person themself in Twiggy's own app.
 * Whatever changes the rules an assistant is bound by (allergies, diet, address, approvals, tokens) is owner-only,
 * so an assistant can never loosen them with the token it was given.
 */
export type Access = 'public' | 'user' | 'owner';

type Parsed<T> = T extends z.ZodType ? z.infer<T> : undefined;
export interface Context<B, Q> {
  body: Parsed<B>;
  query: Parsed<Q>;
  params: Record<string, string>;
  /** The signed-in person. Only on endpoints that are not public. */
  me: User;
  caller: Caller;
  token: string;
  origin: string;
  req: Request;
  res: Response;
}
export interface Endpoint<B = unknown, Q = unknown> {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  tag: string;
  summary: string;
  access: Access;
  body?: B;
  query?: Q;
  status?: number;
  /** Most requests allowed per window, by address or by person. */
  limit?: { max: number; seconds: number; by: 'address' | 'person'; message: string };
  /** May be called from pages of other sites. Only for endpoints that neither read nor set a cookie. */
  crossSite?: boolean;
  /** The handler writes the response itself: an event stream. */
  stream?: boolean;
  run(context: Context<B, Q>): Promise<unknown>;
}

/** Declares an endpoint with types taken from its schemas. */
export const endpoint = <B extends z.ZodType | undefined = undefined, Q extends z.ZodType | undefined = undefined>(
  definition: Endpoint<B, Q>,
) => definition as unknown as Endpoint;

async function identify(s: Services, req: Request, access: Access) {
  const bearer = bearerToken(req);
  const token = bearer ?? sessionCookie(req);
  if (!token) throw new AppError('UNAUTHENTICATED', 'Log in first.');
  const caller = await s.auth.authenticate(token);
  if (caller.kind === 'oauth') throw new AppError('FORBIDDEN', 'This token works on /mcp only.');
  if (access === 'owner' && caller.kind !== 'session') {
    throw new AppError('FORBIDDEN', 'Only the person themself can do this, signed in to Twiggy.');
  }
  return { caller, token, me: caller.user };
}

/** Mounts endpoints: who may call, how often, with what, and the answer as JSON. */
export function mount(app: Express, s: Services, endpoints: Endpoint[]) {
  for (const e of endpoints) {
    app[e.method](e.path, async (req, res) => {
      // Logging in counts too: another site must not be able to swap someone's session for its own.
      if (!e.crossSite && !bearerToken(req)) assertSameSite(req);
      if (e.limit?.by === 'address') await count(s, e, req.ip ?? 'unknown');
      const who =
        e.access === 'public' ? ({} as Awaited<ReturnType<typeof identify>>) : await identify(s, req, e.access);
      if (e.limit?.by === 'person') await count(s, e, who.me.id);
      const context = {
        ...who,
        body: e.body ? parse(e.body as z.ZodType, req.body) : undefined,
        query: e.query ? parse(e.query as z.ZodType, req.query) : undefined,
        params: req.params as Record<string, string>,
        origin: originOf(req),
        req,
        res,
      };
      const result = await e.run(context as Context<unknown, unknown>);
      if (!e.stream) res.status(e.status ?? 200).json(result ?? { ok: true });
    });
  }
}

const count = (s: Services, e: Endpoint, who: string) =>
  s.limits.hit(`${e.method} ${e.path}`, who, e.limit!.max, e.limit!.seconds, e.limit!.message);
