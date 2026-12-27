import { expect, test, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { call, enterAsGuest, fitsPhones, shot } from './helpers.ts';

const verifier = randomBytes(32).toString('base64url');
/** What Claude or ChatGPT does before it opens the browser: register, then send the person to the sign-in page. */
async function openConsent(page: Page, name = 'Claude') {
  const back = 'http://localhost:9999/callback';
  const app = await call(page, 'POST', '/oauth/register', { client_name: name, redirect_uris: [back] });
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: app.client_id,
    redirect_uri: back,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'abc',
  });
  await page.route('http://localhost:9999/**', (route) => route.fulfill({ body: 'Back in the app' }));
  await page.goto(`/oauth/authorize?${params}`);
  return { app, back };
}
async function tool(page: Page, token: string, name: string, args: object) {
  const { result } = await page.request
    .post('/mcp', {
      headers: { Authorization: `Bearer ${token}` },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    })
    .then((r) => r.json());
  return JSON.parse(result.content[0].text);
}

test('connect an app, let it order with a tap here, then disconnect it', async ({ page }) => {
  await enterAsGuest(page);
  const { app, back } = await openConsent(page);
  await expect(page.getByRole('heading', { name: 'Let Claude use your Twiggy account?' })).toBeVisible();
  await expect(page.getByText(/This app chose its own name/)).toBeVisible();
  await page.getByText('Always my tap here').click();
  await shot(page, 'consent');
  await fitsPhones(page, 'consent');
  await page.getByRole('button', { name: 'Allow' }).click();
  await page.waitForURL(/localhost:9999/);
  const code = new URL(page.url()).searchParams.get('code')!;
  const form = {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: app.client_id,
    redirect_uri: back,
  };
  const { access_token } = await page.request.post('/oauth/token', { form }).then((r) => r.json());

  await page.goto('/');
  await tool(page, access_token, 'add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = await tool(page, access_token, 'preview_order', {});
  const { error } = await tool(page, access_token, 'place_order', { confirmation_id });
  expect(error.code).toBe('APPROVAL_REQUIRED');

  // The open app shows the request by itself. The link leads to the same question.
  const cart = page.getByRole('complementary', { name: 'Your cart' });
  await expect(cart.getByRole('heading', { name: 'Claude wants to order this for you' })).toBeVisible();
  await shot(page, 'approval-in-cart');
  await page.goto(new URL(error.approve_url).pathname);
  await expect(page.getByRole('button', { name: 'Order for ₹343' })).toBeVisible();
  await shot(page, 'approval-page');
  await fitsPhones(page, 'approval');
  await page.getByRole('button', { name: 'Order for ₹343' }).click();
  await expect(page.getByRole('heading', { name: 'Ordered' })).toBeVisible();
  expect((await tool(page, access_token, 'track_order', {})).order.placed_via).toBe('Claude');

  await page.goto('/profile');
  await page.getByText('What they did').click();
  await expect(page.getByText(/Added to cart: Added 1 × Mysore Masala Dosa/)).toBeVisible();
  await shot(page, 'assistants');
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Disconnect' })).toHaveCount(0);
  const refused = await page.request.post('/mcp', { headers: { Authorization: `Bearer ${access_token}` }, data: {} });
  expect(refused.status()).toBe(401);
});

test('someone who is not signed in logs in first and then decides', async ({ page }) => {
  await openConsent(page, 'ChatGPT');
  await expect(page.getByRole('heading', { name: 'ChatGPT would like to order for you' })).toBeVisible();
  await fitsPhones(page, 'consent before signing in');
  await page.getByRole('button', { name: 'Continue as a guest' }).click();
  await page.getByLabel('Change your cart and place or cancel orders').uncheck();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForURL(/error=access_denied/);
});

test('an unknown app and a forged return address stop here', async ({ page }) => {
  await page.goto('/oauth/authorize?client_id=nobody&response_type=code');
  await expect(page.getByRole('heading', { name: 'This app is not known here' })).toBeVisible();
  const app = await call(page, 'POST', '/oauth/register', { redirect_uris: ['https://good.example/cb'] });
  await page.goto(`/oauth/authorize?client_id=${app.client_id}&redirect_uri=https://evil.example/cb`);
  await expect(page.getByRole('heading', { name: 'This link is not safe to use' })).toBeVisible();
});

test('the developer page calls the live tools, and the results page loads', async ({ page }) => {
  await page.goto('/developers');
  await shot(page, 'developers');
  await page.getByRole('button', { name: 'Start as this person' }).click();
  await page.getByRole('button', { name: 'Call search_restaurants' }).click();
  await expect(page.getByText(/^Answered in \d+ ms$/)).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: 'total_matching_dishes' })).toBeVisible();
  await page.getByLabel('Tool').selectOption('add_to_cart');
  await page.getByRole('button', { name: 'Call add_to_cart' }).click();
  await expect(page.locator('pre').filter({ hasText: 'Mysore Masala Dosa' })).toBeVisible();
  await page.getByLabel('Tool').selectOption('place_order');
  await page.getByLabel(/^confirmation_id/).fill('made-up');
  await page.getByRole('button', { name: 'Call place_order' }).click();
  await expect(page.getByText(/^Refused in/)).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: 'CONFIRMATION_INVALID' })).toBeVisible();
  await page.getByText('Orders', { exact: true }).click();
  await expect(page.getByText('Order the previewed cart', { exact: true })).toBeVisible();

  await page.goto('/results');
  await expect(page.getByRole('heading', { name: 'How well it works' })).toBeVisible();
  await expect(page.getByRole('row', { name: /gpt-6-luna/ }).first()).toContainText('40 of 40');
  await shot(page, 'results');
});
