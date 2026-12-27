import * as z from 'zod';
import { config } from '../../config.ts';
import type { Genie } from '../../agent/genie.ts';
import type { LlmConfig } from '../../agent/llm.ts';
import { AppError } from '../../domain/errors.ts';
import { hashToken } from '../../services/auth.ts';
import { housekeeping } from '../../services/housekeeping.ts';
import type { Services } from '../../services/index.ts';
import { endpoint, type Endpoint } from '../endpoint.ts';
import { profileFields } from '../fields.ts';
import { bearerToken } from '../middleware.ts';
import { describeApi } from '../openapi.ts';

const describe = (llm: LlmConfig) => (config.showModel ? `${llm.provider}:${llm.modelId}` : 'model');

/** Endpoints for machines: health, test tokens, the daily clean-up and the description of this API. */
export function publicEndpoints(s: Services, genie: Genie, others: () => Endpoint[]) {
  return [
    endpoint({
      method: 'get',
      path: '/api/health',
      tag: 'Service',
      summary: 'Whether the service and its database answer',
      access: 'public',
      async run() {
        await s.db.query('select 1');
        return { ok: true, engine: genie.llm ? describe(genie.llm) : 'rules' };
      },
    }),
    endpoint({
      method: 'post',
      path: '/api/eval/token',
      tag: 'Service',
      crossSite: true,
      summary: 'Create a fresh test user with this profile and get a bearer token for /mcp',
      access: 'public',
      limit: { max: 120, seconds: 60, by: 'address', message: 'Too many tokens requested. Wait a minute.' },
      body: z.object(profileFields),
      async run({ body, req }) {
        if (!config.evalTokenEnabled) throw new AppError('NOT_FOUND', 'Test tokens are turned off.');
        await s.limits.hit('test tokens a day', req.ip ?? 'unknown', 1500, 86_400, 'Too many tokens requested today.');
        return { token: (await s.auth.createGuest(body)).token };
      },
    }),
    endpoint({
      method: 'get',
      path: '/api/cron/daily',
      tag: 'Service',
      summary: 'Remove expired data. Runs once a day, and at most once an hour',
      access: 'public',
      async run({ req }) {
        // Vercel sends this header by itself once CRON_SECRET is set there.
        const { cronSecret } = config;
        if (cronSecret && hashToken(bearerToken(req) ?? '') !== hashToken(cronSecret)) {
          throw new AppError('FORBIDDEN', 'Only the scheduler may do this.');
        }
        await s.limits.hit('housekeeping', 'everyone', 1, 3600, 'Already cleaned up within the last hour.');
        return { removed: await housekeeping(s.db) };
      },
    }),
    endpoint({
      method: 'get',
      path: '/api/openapi.json',
      tag: 'Service',
      summary: 'This API, described in OpenAPI 3.1',
      access: 'public',
      run: async ({ origin }) => describeApi(others(), origin),
    }),
  ];
}
