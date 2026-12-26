import path from 'node:path';
import { existsSync } from 'node:fs';
import express, { type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import * as z from 'zod';
import { config } from '../config.ts';
import { AppError } from '../domain/errors.ts';
import type { Genie } from '../agent/genie.ts';
import type { McpRoute } from '../mcp/server.ts';
import { watchUser } from './live.ts';
import type { Services } from '../services/index.ts';
import { suggest } from '../services/suggestions.ts';
import { errorHandler, parse, requireUser, session, setSessionCookie } from './middleware.ts';

const profileShape = {
  diet: z.string().max(20).optional(), allergens: z.array(z.string().max(40)).max(20).optional(),
  budget: z.coerce.number().positive().max(100_000).transform(Math.round).nullish(), city: z.string().max(40).optional(),
  address_line: z.string().max(200).optional(), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(),
};
const signUp = z.object({ email: z.email().max(200), password: z.string().min(8, 'use at least 8 characters').max(200), name: z.string().trim().min(1).max(80), ...profileShape });
const flag = z.enum(['true', 'false']).transform((v) => v === 'true').optional();
const searchQuery = z.object({
  query: z.string().max(120).optional(), cuisine: z.string().max(40).optional(), veg_only: flag, include_closed: flag,
  max_price: z.coerce.number().positive().optional(), min_rating: z.coerce.number().min(0).max(5).optional(), max_eta_minutes: z.coerce.number().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(), max_spice: z.coerce.number().int().min(0).max(5).optional(),
  exclude_allergens: z.string().max(200).transform((s) => s.split(',')).optional(),
  sort_by: z.enum(['relevance', 'rating', 'eta', 'price', 'spice']).optional(), limit: z.coerce.number().int().min(1).max(20).optional(), dishes_per_restaurant: z.coerce.number().int().min(1).max(25).optional(),
});
const quantity = z.number().int();

function openStream(res: Response) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  return (event: string, data: unknown) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
}
/** Per address by default. Signed-in routes pass a key so that people behind one network do not share a quota. */
const limiter = (perMinute: number, message: string, keyGenerator?: (req: Request, res: Response) => string) => rateLimit({
  ...(keyGenerator ? { keyGenerator } : {}),
  windowMs: 60_000, limit: perMinute, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError('RATE_LIMITED', message)),
});

export function createApp(s: Services, mcp: McpRoute, genie: Genie) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], connectSrc: ["'self'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'", 'data:'], upgradeInsecureRequests: config.publicUrl.startsWith('https') ? [] : null } },
  }));
  app.use('/mcp', express.json({ limit: '100kb', type: () => true })); // scripts do not always name the content type
  app.use(express.json({ limit: '100kb' }));
  const user = requireUser(s);
  const authLimit = limiter(20, 'Too many attempts. Wait a minute and try again.');

  // The MCP endpoint and the eval token are called from other origins with explicit tokens, never cookies.
  app.use(['/mcp', '/api/eval/token'], (req, res, next) => {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Expose-Headers': '*, WWW-Authenticate' });
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });
  app.all('/mcp', mcp.authenticate, mcp.serve);

  app.get('/api/health', async (_req, res) => {
    await s.db.query('select 1');
    res.json({ ok: true, engine: genie.llm ? `${genie.llm.provider}:${genie.llm.modelId}` : 'rules' });
  });
  app.post('/api/eval/token', limiter(300, 'Too many tokens requested. Wait a minute.'), async (req, res) => {
    if (!config.evalTokenEnabled) throw new AppError('NOT_FOUND', 'Eval tokens are turned off.');
    const { token } = await s.auth.createGuest(parse(z.object(profileShape), req.body));
    res.json({ token });
  });

  // Accounts
  app.post('/api/auth/signup', authLimit, async (req, res) => {
    const { user: created, token } = await s.auth.signUp(parse(signUp, req.body));
    setSessionCookie(res, token);
    res.status(201).json({ user: created });
  });
  app.post('/api/auth/login', authLimit, async (req, res) => {
    const { email, password } = parse(z.object({ email: z.string().max(200), password: z.string().max(200) }), req.body);
    const { user: found, token } = await s.auth.logIn(email, password);
    setSessionCookie(res, token);
    res.json({ user: found });
  });
  app.post('/api/auth/demo', authLimit, async (_req, res) => {
    const { user: guest, token } = await s.auth.createGuest({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }, 'session');
    setSessionCookie(res, token);
    res.status(201).json({ user: guest });
  });
  app.post('/api/auth/logout', user, async (_req, res) => {
    await s.auth.logOut(session(res).token);
    setSessionCookie(res, null);
    res.json({ ok: true });
  });
  app.get('/api/me', user, async (_req, res) => {
    const { user: me } = session(res);
    const { user_id: _id, ...profile } = await s.auth.profile(me.id);
    res.json({ user: me, profile });
  });
  app.put('/api/profile', user, async (req, res) => {
    const { user_id: _id, ...profile } = await s.auth.updateProfile(session(res).user.id, parse(z.object(profileShape), req.body));
    s.bus.publish({ type: 'cart', userId: session(res).user.id });
    res.json({ profile });
  });
  app.get('/api/tokens', user, async (_req, res) => { res.json({ tokens: await s.auth.listTokens(session(res).user.id) }); });
  app.post('/api/tokens', user, async (req, res) => {
    const { label } = parse(z.object({ label: z.string().trim().min(1).max(60).default('My assistant') }), req.body);
    res.status(201).json({ token: await s.auth.issueToken(session(res).user.id, 'mcp', label, 90) });
  });
  app.delete('/api/tokens/:id', user, async (req, res) => { await s.auth.revokeToken(session(res).user.id, String(req.params.id)); res.json({ ok: true }); });

  // Catalogue
  app.get('/api/restaurants', user, async (req, res) => { res.json(await s.catalogue.search(await s.auth.profile(session(res).user.id), parse(searchQuery, req.query))); });
  app.get('/api/restaurants/:id/menu', user, async (req, res) => { res.json(await s.catalogue.menu(await s.auth.profile(session(res).user.id), String(req.params.id))); });
  app.get('/api/suggestions', user, async (_req, res) => {
    const [suggestion, usuals] = await Promise.all([suggest(s.catalogue, await s.auth.profile(session(res).user.id)), s.preferences.usuals(session(res).user.id)]);
    res.json({ suggestion, usual: usuals.find((u) => u.available) ?? null });
  });

  // Cart and orders
  app.get('/api/cart', user, async (_req, res) => { res.json({ cart: await s.carts.view(session(res).user.id), group: await s.groups.current(session(res).user.id) }); });
  app.post('/api/cart/items', user, async (req, res) => {
    const body = parse(z.object({ dish_id: z.string().max(20), quantity: quantity.optional(), replace_cart: z.boolean().optional(), exclude_allergens: z.array(z.string().max(40)).max(20).optional() }), req.body);
    res.json({ cart: (await s.carts.add(session(res).user.id, body)).view });
  });
  app.patch('/api/cart/items/:dishId', user, async (req, res) => {
    const body = parse(z.object({ quantity, guest_id: z.uuid().optional() }), req.body);
    res.json({ cart: await s.carts.setQuantity(session(res).user.id, String(req.params.dishId), body.quantity, body.guest_id) });
  });
  app.delete('/api/cart', user, async (_req, res) => { res.json({ cart: await s.carts.clear(session(res).user.id) }); });
  app.post('/api/orders/preview', user, async (req, res) => { res.json(await s.orders.preview(session(res).user.id, parse(z.object({ max_total: z.number().positive().optional() }), req.body))); });
  app.post('/api/orders', user, async (req, res) => {
    const body = parse(z.object({ confirmation_id: z.string().max(100).default(''), second_confirmation_id: z.string().max(100).optional(), accept_over_budget: z.boolean().optional() }), req.body);
    res.status(201).json({ order: await s.orders.place(session(res).user.id, body) });
  });
  app.get('/api/orders', user, async (_req, res) => { await s.orders.advanceDue(session(res).user.id); res.json({ orders: await s.orders.list(session(res).user.id) }); });
  app.get('/api/orders/:id', user, async (req, res) => { res.json({ order: await s.orders.get(session(res).user.id, String(req.params.id)) }); });
  app.post('/api/orders/:id/cancel', user, async (req, res) => { res.json({ order: await s.orders.cancel(session(res).user.id, String(req.params.id)) }); });

  // Live updates: cart edits (including friends' and other assistants') and order status changes.
  app.get('/api/events', user, (req, res) => {
    const userId = session(res).user.id;
    const send = openStream(res);
    const stop = watchUser(s, userId, send, () => res.end());
    req.on('close', stop);
  });

  // Genie
  app.get('/api/chat', user, async (_req, res) => {
    const conversation = await genie.conversation(session(res).user.id);
    res.json({ messages: await genie.messages(conversation.id), engine: genie.llm ? genie.llm.modelId : 'rules' });
  });
  app.post('/api/chat/reset', user, async (_req, res) => { await genie.conversation(session(res).user.id, true); res.json({ ok: true }); });
  app.post('/api/chat', user, limiter(40, 'That is a lot of messages. Give me a minute.', (_req, res) => session(res).user.id), async (req, res) => {
    const { message, engine } = parse(z.object({ message: z.string().trim().min(1).max(1000), engine: z.enum(['llm', 'rules']).optional() }), req.body);
    const { user: me, token } = session(res);
    const send = openStream(res);
    try {
      const result = await genie.turn({ userId: me.id, token, text: message, engine, emit: (event) => send(event.type, event) });
      send('done', result);
    } catch (error) {
      if (!(error instanceof AppError)) console.error('chat:', error);
      send('error', { message: error instanceof AppError ? error.message : 'Something went wrong on my side. Your cart is safe. Try again.' });
    }
    res.end();
  });

  // Group orders
  app.post('/api/group', user, async (req, res) => { res.status(201).json(await s.groups.open(session(res).user.id, parse(z.object({ restaurant_id: z.string().max(20).optional() }), req.body).restaurant_id)); });
  app.delete('/api/group', user, async (_req, res) => { await s.groups.close(session(res).user.id); res.json({ ok: true }); });
  const guestLimit = limiter(120, 'Too many requests. Wait a minute.');
  const guestToken = (req: Request) => String(req.headers['x-guest-token'] ?? '');
  app.get('/api/group/:code', guestLimit, async (req, res) => { res.json(await s.groups.view(String(req.params.code))); });
  app.post('/api/group/:code/join', guestLimit, async (req, res) => {
    const { name, allergens } = parse(z.object({ name: z.string().trim().min(1).max(40), allergens: z.array(z.string().max(40)).max(20).default([]) }), req.body);
    res.status(201).json(await s.groups.join(String(req.params.code), name, allergens));
  });
  app.post('/api/group/:code/items', guestLimit, async (req, res) => {
    const body = parse(z.object({ dish_id: z.string().max(20), quantity: quantity.default(1) }), req.body);
    res.json(await s.groups.addItem(String(req.params.code), guestToken(req), body.dish_id, body.quantity));
  });
  app.delete('/api/group/:code/items/:dishId', guestLimit, async (req, res) => { res.json(await s.groups.removeItem(String(req.params.code), guestToken(req), String(req.params.dishId))); });

  app.use('/api', (_req, _res, next) => next(new AppError('NOT_FOUND', 'No such endpoint.')));
  const web = path.resolve('web/dist');
  if (existsSync(web)) {
    app.use(express.static(web, { index: false, maxAge: '1h' }));
    app.get('/{*path}', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}
