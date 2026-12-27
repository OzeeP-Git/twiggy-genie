import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../domain/errors.ts';
import type { Caller } from '../services/auth.ts';
import type { Services } from '../services/index.ts';
import { normalizeBody } from './arguments.ts';
import { buildServer } from './server.ts';

interface AuthExtra {
  caller: Caller;
  origin: string;
  isGenie: boolean;
  [key: string]: unknown;
}
const authInfo = (token: string, extra: AuthExtra) => ({
  token,
  clientId: extra.caller.user.id,
  scopes: extra.caller.scopes,
  expiresAt: Math.floor(extra.caller.expiresAt.getTime() / 1000),
  extra,
});
const bearer = (header: string | null | undefined) => /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1];
/** A busy assistant makes a few dozen calls a minute. Apps such as ChatGPT send many people from one address. */
const CALLS = { seconds: 60, perPerson: 300, perAddress: 1200, refused: 120 };
const TOO_MANY = 'Too many requests. Wait a minute.';
const ACCEPT_BOTH = 'application/json, text/event-stream';

export type McpRoute = ReturnType<typeof createMcpRoute>;

/** Stateless Streamable HTTP: a fresh server per request, bound to the person the bearer token belongs to. */
export function createMcpRoute(s: Services, originOf: (req: Request) => string) {
  const handler = createMcpHandler(({ authInfo: info }) => buildServer(s, info!.extra as AuthExtra));
  const node = toNodeHandler(handler);

  /** The same endpoint without a network hop, for Genie. Token check and protocol are identical. */
  const localFetch = async (url: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const token = bearer(headers.get('authorization')) ?? '';
    const caller = await s.auth.authenticate(token);
    let body = init?.body;
    if (typeof body === 'string') {
      const message = JSON.parse(body);
      normalizeBody(message);
      body = JSON.stringify(message);
    }
    const origin = new URL(String(url)).origin;
    return handler.fetch(new globalThis.Request(url, { ...init, body }), {
      authInfo: authInfo(token, { caller, origin, isGenie: true }),
    });
  };

  const authenticate = async (req: Request, res: Response, next: NextFunction) => {
    const token = bearer(req.headers.authorization);
    const origin = originOf(req);
    const address = req.ip ?? 'unknown';
    const tooMany = (error: AppError) => {
      res.status(429).set('Retry-After', String(error.details.retry_after_seconds));
      res.json({ jsonrpc: '2.0', id: null, error: { code: -32002, message: TOO_MANY } });
    };
    try {
      const caller = await s.auth.authenticate(token ?? '');
      await Promise.all([
        s.limits.hit('mcp by person', caller.user.id, CALLS.perPerson, CALLS.seconds, TOO_MANY),
        s.limits.hit('mcp by address', address, CALLS.perAddress, CALLS.seconds, TOO_MANY),
      ]);
      (req as unknown as { auth: unknown }).auth = authInfo(token!, { caller, origin, isGenie: false });
      next();
    } catch (error) {
      if (!(error instanceof AppError)) return next(error);
      if (error.code === 'RATE_LIMITED') return tooMany(error);
      // Someone opened the address in a browser: show them how to connect.
      if (req.method === 'GET' && req.accepts(['json', 'html']) === 'html') return res.redirect(302, '/developers');
      try {
        await s.limits.hit('mcp refused', address, CALLS.refused, CALLS.seconds, TOO_MANY);
      } catch (refusal) {
        return refusal instanceof AppError ? tooMany(refusal) : next(refusal);
      }
      const reason = token ? 'error="invalid_token", ' : '';
      res
        .status(401)
        .set(
          'WWW-Authenticate',
          `Bearer ${reason}resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="read order"`,
        )
        .json({
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32001,
            message: `Sign in first. Send Authorization: Bearer <token>. Apps can sign in with OAuth, people can create a token in their Twiggy profile, and tests can get one from POST ${origin}/api/eval/token.`,
          },
        });
    }
  };

  /**
   * The protocol wants clients to accept both JSON and event streams, and strict servers answer 406 to anyone else.
   * A short script (Python requests, curl) does not send that header and should still get its answer, as plain JSON.
   */
  const serve = async (req: Request, res: Response) => {
    normalizeBody(req.body);
    const accept = req.headers.accept ?? '';
    const takesEvents = /event-stream/i.test(accept);
    if (req.method !== 'POST' || (takesEvents && /application\/json|\*\/\*/i.test(accept))) {
      return void node(req, res, req.body);
    }
    const headers = new Headers({ 'Content-Type': 'application/json', Accept: ACCEPT_BOTH });
    for (const [name, value] of Object.entries(req.headers)) {
      if (name.startsWith('mcp-') && typeof value === 'string') headers.set(name, value);
    }
    const request = new globalThis.Request('http://twiggy.internal/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify(req.body ?? null),
    });
    const answer = await handler.fetch(request, { authInfo: (req as any).auth });
    const text = await answer.text();
    res.status(answer.status);
    if (takesEvents || !answer.headers.get('content-type')?.includes('text/event-stream')) {
      return void (text ? res.type(answer.headers.get('content-type') ?? 'json').send(text) : res.end());
    }
    const messages = [...text.matchAll(/^data: ?(.+)$/gm)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);
    const reply = messages.find((m) => 'result' in m || 'error' in m) ?? messages[0];
    res.json(Array.isArray(req.body) ? messages : reply);
  };

  return { authenticate, serve, localFetch, close: () => handler.close() };
}
