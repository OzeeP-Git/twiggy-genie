import * as z from 'zod';
import type { Genie } from '../../agent/genie.ts';
import { config } from '../../config.ts';
import { AppError } from '../../domain/errors.ts';
import { logError } from '../../log.ts';
import type { Services } from '../../services/index.ts';
import { endpoint } from '../endpoint.ts';
import { watchUser } from '../live.ts';
import { openStream } from '../middleware.ts';

/** Genie's chat and the live updates the app listens to. */
export const chatEndpoints = (s: Services, genie: Genie) => [
  endpoint({
    method: 'get',
    path: '/api/chat',
    tag: 'Genie',
    summary: 'The current conversation',
    access: 'user',
    async run({ me }) {
      const conversation = await genie.conversation(me.id);
      return {
        messages: await genie.messages(conversation.id),
        // Genie is still working on the last message. The app asks when its connection broke halfway.
        busy: conversation.busy,
      };
    },
  }),
  endpoint({
    method: 'post',
    path: '/api/chat',
    tag: 'Genie',
    summary: 'Say something to Genie; answers as an event stream',
    access: 'user',
    limit: { max: 40, seconds: 60, by: 'person', message: 'That is a lot of messages. Give me a minute.' },
    body: z.object({
      message: z.string().trim().min(1).max(1000),
      engine: z
        .enum(['llm', 'rules'])
        .optional()
        .describe('rules answers without a language model, and is the only choice for tokens'),
    }),
    stream: true,
    async run({ me, caller, token, body, req, res }) {
      const { message: text, engine } = body;
      // Tokens are made for /mcp, handed to other programs, and free to get for tests. None of them may spend money here.
      if (caller.kind !== 'session' && genie.llm && engine !== 'rules') {
        const message = 'Genie answers people signed in to Twiggy. With a token, use /mcp, or send "engine": "rules".';
        throw new AppError('FORBIDDEN', message);
      }
      const from = { address: req.ip ?? 'unknown', guest: me.kind === 'eval' };
      const send = openStream(res);
      try {
        const emit = (event: { type: string }) => send(event.type, event);
        const { usage, ...turn } = await genie.turn({ userId: me.id, from, token, text, engine, emit });
        send('done', config.showModel ? { ...turn, usage } : turn);
      } catch (error) {
        const known = error instanceof AppError;
        if (!known) logError('chat', error);
        const vague = 'Something went wrong on my side. Your cart is safe. Try again.';
        send('error', { message: known ? error.message : vague });
      }
      res.end();
    },
  }),
  endpoint({
    method: 'post',
    path: '/api/chat/reset',
    tag: 'Genie',
    summary: 'Start a new conversation',
    access: 'user',
    async run({ me }) {
      await genie.conversation(me.id, true);
    },
  }),
  endpoint({
    method: 'get',
    path: '/api/events',
    tag: 'Genie',
    summary: 'Live changes to the cart, orders and approvals, as an event stream',
    access: 'user',
    stream: true,
    async run({ me, req, res }) {
      req.on(
        'close',
        watchUser(s, me.id, openStream(res), () => res.end()),
      );
    },
  }),
];
