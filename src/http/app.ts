import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import type { Genie } from '../agent/genie.ts';
import { config } from '../config.ts';
import { AppError } from '../domain/errors.ts';
import type { McpRoute } from '../mcp/route.ts';
import type { Services } from '../services/index.ts';
import { mount, type Endpoint } from './endpoint.ts';
import { errorHandler } from './middleware.ts';
import { accountEndpoints } from './routes/accounts.ts';
import { chatEndpoints } from './routes/chat.ts';
import { commerceEndpoints } from './routes/commerce.ts';
import { groupEndpoints } from './routes/groups.ts';
import { mountOAuth } from './routes/oauth.ts';
import { publicEndpoints } from './routes/public.ts';

/** The whole HTTP surface: /mcp for assistants, the sign-in for apps, /api for the web app, and the web app itself. */
export function createApp(s: Services, mcp: McpRoute, genie: Genie) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    helmet({
      frameguard: { action: 'deny' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          connectSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'", 'data:'],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: config.publicUrl.startsWith('https') ? [] : null,
        },
      },
    }),
  );

  // Called from other origins with explicit tokens, never cookies. Scripts do not always name the content type.
  app.use(['/mcp', '/api/eval/token'], (req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Expose-Headers': '*, WWW-Authenticate',
    });
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });
  app.use('/mcp', express.json({ limit: '100kb', type: () => true }));
  app.use(express.json({ limit: '100kb' }));
  app.all('/mcp', mcp.authenticate, mcp.serve);
  mountOAuth(app, s);

  const endpoints: Endpoint[] = [
    ...accountEndpoints(s),
    ...commerceEndpoints(s),
    ...groupEndpoints(s),
    ...chatEndpoints(s, genie),
  ];
  endpoints.push(...publicEndpoints(s, genie, () => endpoints));
  mount(app, s, endpoints);
  app.use('/api', (_req, _res, next) => next(new AppError('NOT_FOUND', 'No such endpoint.')));

  // On Vercel the web app is served as static files and never reaches this function.
  const web = path.resolve('web/dist');
  if (existsSync(web)) {
    app.use(express.static(web, { index: false, maxAge: '1h' }));
    app.get('/{*path}', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}
