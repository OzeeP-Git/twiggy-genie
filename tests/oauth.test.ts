import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { startServer } from '../evals/server.ts';
import { fetchClient, isMetadataUrl, isPublicAddress } from '../src/oauth/client-metadata.ts';
import { isAllowedRedirect, matchesRedirect } from '../src/oauth/redirects.ts';

const port = 3205;
const base = `http://localhost:${port}`;
const server = await startServer(port, { NO_LLM: '1' });
const { api } = await import('../evals/client.ts');
after(() => server.stop());

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const session = async (profile: object = { diet: 'veg', city: 'Bengaluru' }) =>
  (await server.services.auth.createGuest(profile, 'session')).token;
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const register = async (body: object) => {
  const res = await fetch(`${base}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};
/** Opens the authorize address like a browser would, without following the redirect. */
const authorize = async (params: Record<string, string>) => {
  const res = await fetch(`${base}/oauth/authorize?${new URLSearchParams(params)}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!, base);
};
const token = async (params: Record<string, string>) => {
  const res = await fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams(params) });
  return { status: res.status, body: (await res.json()) as any };
};
const listTools = async (bearer: string) => {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  });
  const body = (await res.json()) as any;
  return { status: res.status, names: (body.result?.tools ?? []).map((t: { name: string }) => t.name) as string[] };
};
/** The whole sign-in for one registered app, up to the point where it holds a code. */
async function signIn(person: string, scopes = ['read', 'order'], scope = 'read order') {
  const { body: app } = await register({ client_name: 'Claude', redirect_uris: [CALLBACK] });
  const { verifier, challenge } = pkce();
  const params = {
    response_type: 'code',
    client_id: app.client_id,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st4te',
    scope,
    resource: `${base}/mcp`,
  };
  const page = await authorize(params);
  const id = page.searchParams.get('request')!;
  const { body } = await api(person, 'POST', `/api/oauth/requests/${id}`, { allow: true, scopes });
  const back = new URL(body.redirect_to);
  const exchange = { grant_type: 'authorization_code', redirect_uri: CALLBACK, client_id: app.client_id };
  return { app, params, id, back, code: back.searchParams.get('code')!, verifier, exchange };
}

test('an app finds the sign-in server from a bare 401', async () => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
  assert.equal(res.status, 401);
  const metadata = /resource_metadata="([^"]+)"/.exec(res.headers.get('www-authenticate')!)![1]!;
  const resource = (await (await fetch(metadata)).json()) as any;
  assert.equal(resource.resource, `${base}/mcp`);
  const issuer = resource.authorization_servers[0];
  for (const path of [
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/mcp',
    '/.well-known/openid-configuration',
  ]) {
    const found = await fetch(issuer + path);
    assert.equal(found.headers.get('access-control-allow-origin'), '*');
    const described = (await found.json()) as any;
    assert.equal(described.issuer, issuer);
    // Claude picks its metadata document over registration only if it sees both of these.
    assert.equal(described.client_id_metadata_document_supported, true);
    assert.deepEqual(described.token_endpoint_auth_methods_supported, ['none']);
    assert.deepEqual(described.code_challenge_methods_supported, ['S256']);
  }
  assert.equal((await fetch(`${base}/.well-known/nothing`)).status, 404);
});

test('the official client signs in, orders, refreshes and is cut off when disconnected', async () => {
  const person = await session();
  const saved: Record<string, any> = {};
  let page: URL | undefined;
  const authProvider = {
    redirectUrl: CALLBACK,
    clientMetadata: { client_name: 'SDK client', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' },
    clientInformation: () => saved.client,
    saveClientInformation: (v: unknown) => void (saved.client = v),
    tokens: () => saved.tokens,
    saveTokens: (v: unknown) => void (saved.tokens = v),
    codeVerifier: () => saved.verifier,
    saveCodeVerifier: (v: string) => void (saved.verifier = v),
    redirectToAuthorization: (url: URL) => void (page = url),
    state: () => 'xyz',
  };
  const transport = () => new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider });
  const make = () => new Client({ name: 'sdk', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });

  const first = transport();
  await assert.rejects(make().connect(first), UnauthorizedError);
  const consent = new URL((await fetch(page!, { redirect: 'manual' })).headers.get('location')!, base);
  assert.equal(consent.pathname, '/authorize');
  const id = consent.searchParams.get('request');
  const { body: asked } = await api('', 'GET', `/api/oauth/requests/${id}`);
  assert.deepEqual([asked.app, asked.verified_host, asked.returns_to], ['SDK client', null, 'claude.ai']);
  const { body: answer } = await api(person, 'POST', `/api/oauth/requests/${id}`, { allow: true });
  const back = new URL(answer.redirect_to);
  assert.equal(back.searchParams.get('state'), 'xyz');
  await first.finishAuth(back.searchParams);

  const client = make();
  await client.connect(transport());
  const { tools } = await client.listTools();
  assert.ok(tools.some((t) => t.name === 'place_order'));
  await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001' } });
  assert.equal((await api(person, 'GET', '/api/cart')).body.cart.item_count, 1);

  // An expired access token is replaced without bothering the person.
  await server.db.query(`update access_tokens set expires_at = now() - interval '1 second' where kind = 'oauth'`);
  const before = saved.tokens.access_token;
  await client.callTool({ name: 'view_cart', arguments: {} });
  assert.notEqual(saved.tokens.access_token, before);

  const { body } = await api(person, 'GET', '/api/assistants');
  assert.equal(body.connections[0].app, 'SDK client');
  assert.deepEqual(
    body.activity.map((a: { tool: string }) => a.tool),
    ['view_cart', 'add_to_cart'],
  );
  await api(person, 'DELETE', `/api/assistants/${body.connections[0].id}`);
  assert.equal((await listTools(saved.tokens.access_token)).status, 401);
});

test('the answer to the app names this server, keeps the state and works once', async () => {
  const { back, code, verifier, exchange } = await signIn(await session());
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.deepEqual([back.searchParams.get('state'), back.searchParams.get('iss')], ['st4te', base]);
  const good = await token({ ...exchange, code, code_verifier: verifier });
  assert.equal(good.status, 200);
  assert.equal(good.body.token_type, 'Bearer');
  assert.equal((await listTools(good.body.access_token)).status, 200);
  // Using the code again means it leaked: the app that got in with it is thrown out too.
  assert.equal((await token({ ...exchange, code, code_verifier: verifier })).body.error, 'invalid_grant');
  assert.equal((await listTools(good.body.access_token)).status, 401);
});

test('a stolen code is useless without the verifier, the client id and the return address', async () => {
  const { code, verifier, exchange } = await signIn(await session());
  for (const wrong of [
    { code_verifier: pkce().verifier },
    { code_verifier: verifier, client_id: 'someone-else' },
    { code_verifier: verifier, redirect_uri: 'https://evil.example/cb' },
    { code_verifier: verifier, code: 'twg_code_guess' },
  ]) {
    const { status, body } = await token({ ...exchange, code, ...wrong });
    assert.deepEqual([status, body.error], [400, 'invalid_grant']);
  }
  assert.equal((await token({ ...exchange, code, code_verifier: verifier })).status, 200);
});

test('refresh tokens rotate, and an old one coming back later ends the connection', async () => {
  const { code, verifier, exchange, app } = await signIn(await session());
  const first = (await token({ ...exchange, code, code_verifier: verifier })).body;
  const refresh = (refresh_token: string) =>
    token({ grant_type: 'refresh_token', refresh_token, client_id: app.client_id });
  const second = (await refresh(first.refresh_token)).body;
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.equal((await refresh(first.refresh_token)).status, 200); // the answer got lost, asked again at once
  await server.db.query(`update oauth_refresh_tokens set used_at = used_at - interval '5 minutes'`);
  assert.equal((await refresh(first.refresh_token)).body.error, 'invalid_grant');
  assert.equal((await refresh(second.refresh_token)).body.error, 'invalid_grant');
  assert.equal((await listTools(second.access_token)).status, 401);
});

test('someone who only allows reading gives a token that cannot order', async () => {
  const { code, verifier, exchange } = await signIn(await session(), ['read']);
  const { body } = await token({ ...exchange, code, code_verifier: verifier });
  assert.equal(body.scope, 'read');
  const { names } = await listTools(body.access_token);
  assert.ok(names.includes('search_restaurants') && names.includes('view_cart'));
  for (const name of ['add_to_cart', 'preview_order', 'place_order', 'cancel_order']) assert.ok(!names.includes(name));
});

test('an app cannot be sent a code at an address it did not register', async () => {
  const { app, params } = await signIn(await session());
  for (const redirect_uri of ['https://evil.example/cb', `${CALLBACK}/../x`, `${CALLBACK}?a=1`]) {
    const page = await authorize({ ...params, redirect_uri });
    assert.equal(page.searchParams.get('problem'), 'bad_return_address');
  }
  assert.equal((await authorize({ ...params, client_id: 'nobody' })).searchParams.get('problem'), 'unknown_app');
  assert.equal((await register({ redirect_uris: ['javascript:alert(1)'] })).body.error, 'invalid_redirect_uri');
  assert.equal((await register({ redirect_uris: ['http://example.com/cb'] })).body.error, 'invalid_redirect_uri');
  // Past that point, mistakes are reported to the app itself.
  const { code_challenge_method: _method, ...noPkce } = params;
  assert.equal((await authorize(noPkce)).searchParams.get('error'), 'invalid_request');
  const other = await authorize({ ...params, resource: 'https://other.example/mcp' });
  assert.equal(other.searchParams.get('error'), 'invalid_target');
  assert.ok(app.client_id);
});

test('saying no, an expired request, and a request answered twice', async () => {
  const person = await session();
  const { params, id } = await signIn(person);
  assert.equal((await api(person, 'POST', `/api/oauth/requests/${id}`, { allow: true })).status, 404);
  const page = await authorize(params);
  const again = page.searchParams.get('request');
  const { body } = await api(person, 'POST', `/api/oauth/requests/${again}`, { allow: false });
  assert.equal(new URL(body.redirect_to).searchParams.get('error'), 'access_denied');
  assert.equal((await api('', 'GET', `/api/oauth/requests/${again}`)).status, 404);
});

test("an assistant's token cannot touch the rules it is bound by", async () => {
  const person = await session({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  const { code, verifier, exchange } = await signIn(person);
  const oauth = (await token({ ...exchange, code, code_verifier: verifier })).body.access_token;
  const personal = (await api(person, 'POST', '/api/tokens', { label: 'Script' })).body.token;
  const owned: [string, string, object?][] = [
    ['PUT', '/api/profile', { allergens: [] }],
    ['POST', '/api/tokens', { label: 'more' }],
    ['GET', '/api/assistants'],
    ['GET', '/api/approvals'],
    ['DELETE', '/api/account'],
    ['POST', '/api/auth/keep', { email: 'a@example.com', password: 'longenough', name: 'A' }],
  ];
  for (const [method, path, body] of owned) {
    assert.equal((await api(oauth, method, path, body)).status, 403, path);
    assert.equal((await api(personal, method, path, body)).status, 403, path);
  }
  // An app's token opens /mcp and nothing else, whatever the endpoint.
  assert.equal((await api(oauth, 'GET', '/api/cart')).status, 403);
  assert.equal((await api(personal, 'GET', '/api/cart')).status, 200);
  assert.deepEqual((await api(person, 'GET', '/api/me')).body.profile.allergens, ['peanut']);
});

test('return addresses: https, this computer on any port, known desktop apps, nothing else', () => {
  for (const ok of [CALLBACK, 'http://localhost:4242/cb', 'cursor://anysphere.cursor-mcp/oauth/callback'])
    assert.ok(isAllowedRedirect(ok), ok);
  for (const no of [
    'javascript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    'http://example.com/cb',
    'https://user:pw@example.com/cb',
    'https://example.com/cb#x',
    'not a url',
  ])
    assert.ok(!isAllowedRedirect(no), no);
  assert.ok(matchesRedirect(['http://localhost/callback'], 'http://localhost:51234/callback'));
  assert.ok(!matchesRedirect(['http://localhost/callback'], 'http://localhost:51234/other'));
  assert.ok(!matchesRedirect(['https://a.example/cb'], 'https://a.example:444/cb'));
});

test('an app described at a web address: checked, and never fetched from a private network', async () => {
  const id = 'https://claude.ai/oauth/claude-code-client-metadata';
  const doc = { client_id: id, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback'] };
  const read = (value: object) => async () => JSON.stringify(value);
  const client = await fetchClient(id, read({ ...doc, token_endpoint_auth_method: 'none' }));
  assert.deepEqual([client.name, client.verified_host], ['Claude Code', 'claude.ai']);
  const other = 'https://app.example/meta';
  await assert.rejects(fetchClient(other, read(doc)), /different address/);
  await assert.rejects(fetchClient(other, read({ ...doc, client_id: other, redirect_uris: ['data:,x'] })), /return/);
  await assert.rejects(
    fetchClient(other, async () => '<html>'),
    /valid document/,
  );
  assert.ok(isMetadataUrl(id));
  for (const no of ['http://claude.ai/x', 'https://claude.ai', 'https://127.0.0.1/x', 'https://localhost/x', 'abc'])
    assert.ok(!isMetadataUrl(no), no);
  for (const no of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:10.0.0.1'])
    assert.ok(!isPublicAddress(no), no);
  assert.ok(isPublicAddress('160.79.104.10') && isPublicAddress('2607:6bc0::10'));
});
