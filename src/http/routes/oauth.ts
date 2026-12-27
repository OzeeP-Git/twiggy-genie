import { logError } from '../../log.ts';
import { urlencoded, type Express, type Request, type Response } from 'express';
import { AppError } from '../../domain/errors.ts';
import { OAuthError } from '../../oauth/service.ts';
import type { Services } from '../../services/index.ts';
import { originOf } from '../middleware.ts';

/** The standard addresses apps use to sign someone in. The consent page itself is part of the web app at /authorize. */
export function mountOAuth(app: Express, s: Services) {
  app.use(['/.well-known', '/oauth'], (req, res, next) => {
    // Called by apps from other origins, some of them in a browser. No cookies are read here.
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });
  const cached = (res: Response) => res.set('Cache-Control', 'public, max-age=300');
  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => {
    cached(res).json(s.oauth.resourceMetadata(originOf(req)));
  });
  // Older apps look in the second and third place.
  const discovery = [
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/mcp',
    '/.well-known/openid-configuration',
    '/.well-known/openid-configuration/mcp',
  ];
  app.get(discovery, (req, res) => {
    cached(res).json(s.oauth.serverMetadata(originOf(req)));
  });
  app.use('/.well-known', (_req, res) => void res.status(404).json({ error: 'not_found' }));

  app.get('/oauth/authorize', async (req, res) => {
    await s.limits.hit('oauth authorize', req.ip ?? '', 60, 60, 'Too many attempts. Wait a minute.');
    const params = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string'));
    const outcome = await s.oauth.begin(params, originOf(req));
    if ('redirect' in outcome) return res.redirect(302, outcome.redirect);
    const [name, value] = 'request' in outcome ? ['request', outcome.request] : ['problem', outcome.problem];
    res.redirect(302, `/authorize?${name}=${encodeURIComponent(value)}`);
  });

  const form = urlencoded({ extended: false, limit: '20kb' });
  const answer = (work: (req: Request) => Promise<unknown>, status = 200) =>
    async function handle(req: Request, res: Response) {
      res.set('Cache-Control', 'no-store');
      try {
        res.status(status).json(await work(req));
      } catch (error) {
        if (error instanceof OAuthError) {
          res.status(error.status).json({ error: error.code, error_description: error.message });
        } else if (error instanceof AppError && error.code === 'RATE_LIMITED') {
          res.status(429).json({ error: 'temporarily_unavailable', error_description: error.message });
        } else {
          logError('oauth', error);
          res.status(500).json({ error: 'server_error' });
        }
      }
    };
  app.post(
    '/oauth/register',
    answer(async (req) => {
      await s.limits.hit('oauth register', req.ip ?? '', 60, 3600, 'Too many registrations. Try again later.');
      return s.oauth.register(req.body ?? {});
    }, 201),
  );
  app.post(
    '/oauth/token',
    form,
    answer(async (req) => {
      await s.limits.hit('oauth token', req.ip ?? '', 300, 60, 'Too many requests. Wait a minute.');
      return s.oauth.token(req.body ?? {}, originOf(req));
    }),
  );
  app.post(
    '/oauth/revoke',
    form,
    answer(async (req) => {
      await s.oauth.revoke(String(req.body?.token ?? ''));
      return {};
    }),
  );
}
