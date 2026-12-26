import * as z from 'zod';
import type { Endpoint } from './endpoint.ts';

const access = {
  public: { note: '', security: [] },
  user: { note: 'Needs a signed-in person or a token they made.', security: [{ bearer: [] }, { session: [] }] },
  owner: {
    note: "Only from Twiggy's own app, signed in. Assistants' tokens are refused.",
    security: [{ session: [] }],
  },
} as const;

const toJson = (schema: unknown) =>
  z.toJSONSchema(schema as z.ZodType, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' });

/** The REST API in OpenAPI 3.1, generated from the same declarations that serve it, so it cannot fall behind. */
export function describeApi(endpoints: Endpoint[], origin: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of endpoints) {
    const { note, security } = access[e.access];
    const names = [...e.path.matchAll(/:(\w+)/g)].map((m) => m[1]!);
    const query = e.query ? toJson(e.query) : null;
    const required = (query?.required ?? []) as string[];
    const path = e.path.replace(/:(\w+)/g, '{$1}');
    paths[path] ??= {};
    paths[path][e.method] = {
      tags: [e.tag],
      summary: e.summary,
      ...(note ? { description: note } : {}),
      security,
      parameters: [
        ...names.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
        ...Object.entries((query?.properties ?? {}) as Record<string, { description?: string }>).map(
          ([name, { description, ...schema }]) => ({
            name,
            in: 'query',
            required: required.includes(name),
            ...(description ? { description } : {}),
            schema,
          }),
        ),
      ],
      ...(e.body
        ? { requestBody: { required: true, content: { 'application/json': { schema: toJson(e.body) } } } }
        : {}),
      responses: {
        [e.status ?? 200]: {
          description: 'Success',
          content: e.stream ? { 'text/event-stream': {} } : { 'application/json': {} },
        },
        default: {
          description: 'Refused, with a code and a message',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Twiggy Commerce API',
      version: '2.0.0',
      description: 'Restaurants, carts and orders behind Twiggy. Assistants use the MCP server at /mcp instead.',
    },
    servers: [{ url: origin }],
    paths,
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer' },
        session: { type: 'apiKey', in: 'cookie', name: 'twiggy_session' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: { code: { type: 'string' }, message: { type: 'string' } },
              required: ['code', 'message'],
            },
          },
          required: ['error'],
        },
      },
    },
  };
}
