import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { config } from '../config.ts';
import { AppError } from '../domain/errors.ts';
import type { User } from '../services/auth.ts';
import type { Services } from '../services/index.ts';

export const SESSION_COOKIE = 'twiggy_session';
export interface Session { user: User; token: string }

const readCookie = (req: Request) =>
  req.headers.cookie?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === SESSION_COOKIE)?.[1];

export function setSessionCookie(res: Response, token: string | null) {
  res.cookie(SESSION_COOKIE, token ?? '', { httpOnly: true, sameSite: 'lax', secure: config.production, path: '/', maxAge: token ? 30 * 864e5 : 0 });
}

/** Accepts the web session cookie or a bearer token. Cookie writes must come from our own pages. */
export const requireUser = (s: Services): RequestHandler => async (req, res, next) => {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const token = bearer ?? readCookie(req);
  if (!token) throw new AppError('UNAUTHENTICATED', 'Log in first.');
  if (!bearer && req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) {
    throw new AppError('FORBIDDEN', 'Cross-site request refused.');
  }
  const { user } = await s.auth.authenticate(token);
  res.locals.session = { user, token } satisfies Session;
  next();
};
export const session = (res: Response) => res.locals.session as Session;

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    throw new AppError('INVALID_INPUT', result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  return result.data;
}

export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(error);
  if (error instanceof AppError) return void res.status(error.status).json({ error: error.toJSON() });
  const status = (error as { status?: number }).status;
  if (status && status < 500) return void res.status(status).json({ error: { code: 'INVALID_INPUT', message: 'The request could not be read.' } });
  console.error(error);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' } });
}
