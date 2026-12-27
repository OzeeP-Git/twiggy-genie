import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { config } from '../config.ts';
import { AppError } from '../domain/errors.ts';
import { logError } from '../log.ts';

const SESSION_COOKIE = 'twiggy_session';

/** The address people use for this app: fixed by PUBLIC_URL, else the one this request came in on. */
export const originOf = (req: Request) => config.publicUrl || `${req.protocol}://${req.get('host')}`;

export const bearerToken = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];

export function sessionCookie(req: Request): string | undefined {
  const pairs = req.headers.cookie?.split(';').map((c) => c.trim().split('=')) ?? [];
  return pairs.find(([name]) => name === SESSION_COOKIE)?.[1];
}

export function setSessionCookie(res: Response, token: string | null) {
  res.cookie(SESSION_COOKIE, token ?? '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.production,
    path: '/',
    maxAge: token ? 30 * 864e5 : 0,
  });
}

/** A cookie travels with every request, so requests that change something must come from our own pages. */
export function assertSameSite(req: Request) {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const { origin } = req.headers;
  const own = !origin || origin === `${req.protocol}://${req.get('host')}` || origin === config.publicUrl;
  if (own && req.headers['sec-fetch-site'] !== 'cross-site') return;
  throw new AppError('FORBIDDEN', 'Cross-site request refused.');
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
  throw new AppError('INVALID_INPUT', problems.join('; '));
}

const ALIVE_MS = 3000;
/** An event stream with a sign of life every 3 seconds, so that the app can tell a slow answer from a dead connection. */
export function openStream(res: Response) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (event: string, data: unknown) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const alive = setInterval(() => send('alive', {}), ALIVE_MS);
  res.on('close', () => clearInterval(alive));
  return send;
}

export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(error);
  if (error instanceof AppError) {
    const wait = error.details.retry_after_seconds;
    if (wait) res.set('Retry-After', String(wait));
    return void res.status(error.status).json({ error: error.toJSON() });
  }
  const status = (error as { status?: number }).status;
  if (status && status < 500) {
    const body = { code: 'INVALID_INPUT', message: 'The request could not be read.' };
    return void res.status(status).json({ error: body });
  }
  logError('request', error);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' } });
}
