import * as z from 'zod';
import type { Profile } from '../../services/auth.ts';
import { SCOPES } from '../../services/auth.ts';
import type { Services } from '../../services/index.ts';
import { endpoint } from '../endpoint.ts';
import { accountFields, approval, profileFields } from '../fields.ts';
import { setSessionCookie } from '../middleware.ts';

const attempts = {
  max: 20,
  seconds: 60,
  by: 'address' as const,
  message: 'Too many attempts. Wait a minute and try again.',
};
const publicProfile = ({ user_id: _id, lat: _lat, lng: _lng, ...profile }: Profile) => profile;

/** Signing in, the profile, and everything only the person themself may touch. */
export const accountEndpoints = (s: Services) => [
  endpoint({
    method: 'post',
    path: '/api/auth/signup',
    tag: 'Account',
    summary: 'Create an account and sign in',
    access: 'public',
    limit: attempts,
    body: z.object({ ...accountFields, ...profileFields }),
    status: 201,
    async run({ body, res }) {
      const { user, token } = await s.auth.signUp(body);
      setSessionCookie(res, token);
      return { user };
    },
  }),
  endpoint({
    method: 'post',
    path: '/api/auth/login',
    tag: 'Account',
    summary: 'Sign in',
    access: 'public',
    limit: attempts,
    body: z.object({ email: z.string().max(200), password: z.string().max(200) }),
    async run({ body, res }) {
      // Per account as well, for guessing that is spread over many addresses.
      await s.limits.hit('login', body.email.trim().toLowerCase(), 20, 300, attempts.message);
      const { user, token } = await s.auth.logIn(body.email, body.password);
      setSessionCookie(res, token);
      return { user };
    },
  }),
  endpoint({
    method: 'post',
    path: '/api/auth/demo',
    tag: 'Account',
    summary: 'Start a guest session without an account',
    access: 'public',
    limit: attempts,
    status: 201,
    async run({ res }) {
      const guest = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 };
      const { user, token } = await s.auth.createGuest(guest, 'session');
      setSessionCookie(res, token);
      return { user };
    },
  }),
  endpoint({
    method: 'post',
    path: '/api/auth/keep',
    tag: 'Account',
    summary: 'Turn a guest into an account, keeping its cart and orders',
    access: 'owner',
    limit: attempts,
    body: z.object(accountFields),
    run: async ({ body, me }) => ({ user: await s.auth.keepGuest(me.id, body) }),
  }),
  endpoint({
    method: 'post',
    path: '/api/auth/logout',
    tag: 'Account',
    summary: 'Sign out',
    access: 'owner',
    async run({ token, res }) {
      await s.auth.logOut(token);
      setSessionCookie(res, null);
    },
  }),
  endpoint({
    method: 'post',
    path: '/api/auth/logout-elsewhere',
    tag: 'Account',
    summary: 'Sign out everywhere except here',
    access: 'owner',
    run: ({ me, token }) => s.auth.signOutElsewhere(me.id, token),
  }),
  endpoint({
    method: 'put',
    path: '/api/account/password',
    tag: 'Account',
    summary: 'Change the password and sign out everywhere else',
    access: 'owner',
    limit: attempts,
    body: z.object({ current: z.string().max(200), next: accountFields.password }),
    run: ({ me, body, token }) => s.auth.changePassword(me.id, body.current, body.next, token),
  }),
  endpoint({
    method: 'delete',
    path: '/api/account',
    tag: 'Account',
    summary: 'Delete the account with all its data',
    access: 'owner',
    async run({ me, res }) {
      await s.auth.deleteAccount(me.id);
      setSessionCookie(res, null);
    },
  }),
  endpoint({
    method: 'get',
    path: '/api/me',
    tag: 'Account',
    summary: 'The signed-in person and their food profile',
    access: 'user',
    run: async ({ me }) => ({ user: me, profile: publicProfile(await s.auth.profile(me.id)) }),
  }),
  endpoint({
    method: 'put',
    path: '/api/profile',
    tag: 'Account',
    summary: 'Change diet, allergies, budget, address or approvals',
    access: 'owner',
    body: z.object({ ...profileFields, approval }),
    async run({ me, body }) {
      const profile = await s.auth.updateProfile(me.id, body);
      s.bus.publish({ type: 'cart', userId: me.id });
      return { profile: publicProfile(profile) };
    },
  }),
  endpoint({
    method: 'get',
    path: '/api/taste',
    tag: 'Account',
    summary: 'What past orders say about the person',
    access: 'user',
    run: async ({ me }) => ({ taste: await s.preferences.summary(me.id), usuals: await s.preferences.usuals(me.id) }),
  }),

  // Other assistants: tokens, connected apps, what they did, and what they are waiting for.
  endpoint({
    method: 'get',
    path: '/api/assistants',
    tag: 'Assistants',
    summary: 'Connected apps, personal tokens and recent activity',
    access: 'owner',
    async run({ me }) {
      const [connections, tokens, activity] = await Promise.all([
        s.oauth.connections(me.id),
        s.auth.listTokens(me.id),
        s.activity.list(me.id),
      ]);
      return { connections, tokens, activity };
    },
  }),
  endpoint({
    method: 'delete',
    path: '/api/assistants/:id',
    tag: 'Assistants',
    summary: 'Disconnect an app',
    access: 'owner',
    run: ({ me, params }) => s.oauth.disconnect(me.id, params.id!),
  }),
  endpoint({
    method: 'post',
    path: '/api/tokens',
    tag: 'Assistants',
    summary: 'Create a personal MCP token',
    access: 'owner',
    limit: { max: 20, seconds: 3600, by: 'person', message: 'That is a lot of tokens. Try again later.' },
    body: z.object({ label: z.string().trim().min(1).max(60).default('My assistant') }),
    status: 201,
    run: async ({ me, body }) => ({ token: await s.auth.issueToken(me.id, 'mcp', body.label, 90) }),
  }),
  endpoint({
    method: 'delete',
    path: '/api/tokens/:id',
    tag: 'Assistants',
    summary: 'Revoke a personal MCP token',
    access: 'owner',
    run: ({ me, params }) => s.auth.revokeToken(me.id, params.id!),
  }),
  endpoint({
    method: 'get',
    path: '/api/approvals',
    tag: 'Assistants',
    summary: 'Orders an assistant wants to place and that wait for the person',
    access: 'owner',
    run: async ({ me }) => ({ approvals: await s.checkout.approvals(me.id) }),
  }),
  endpoint({
    method: 'post',
    path: '/api/approvals/:id',
    tag: 'Assistants',
    summary: 'Approve or decline such an order',
    access: 'owner',
    body: z.object({ approve: z.boolean() }),
    async run({ me, params, body }) {
      if (body.approve) return { order: await s.checkout.approve(me.id, params.id!) };
      await s.checkout.decline(me.id, params.id!);
      return { order: null };
    },
  }),

  // The consent page of the sign-in for other apps.
  endpoint({
    method: 'get',
    path: '/api/oauth/requests/:id',
    tag: 'Assistants',
    summary: 'What an app that wants to connect is asking for',
    access: 'public',
    run: ({ params }) => s.oauth.describe(params.id!),
  }),
  endpoint({
    method: 'post',
    path: '/api/oauth/requests/:id',
    tag: 'Assistants',
    summary: 'Let an app connect, or not',
    access: 'owner',
    body: z.object({ allow: z.boolean(), scopes: z.array(z.enum(SCOPES)).default([...SCOPES]) }),
    async run({ me, params, body, origin }) {
      const redirect_to = body.allow
        ? await s.oauth.approve(params.id!, me.id, body.scopes, origin)
        : await s.oauth.deny(params.id!, origin);
      return { redirect_to };
    },
  }),
];
