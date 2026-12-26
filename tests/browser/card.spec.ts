import { expect, test, type Page } from '@playwright/test';

const twiggy = `http://localhost:${process.env.BROWSER_PORT ?? 3460}`;
const chatApp = `http://localhost:${Number(process.env.BROWSER_PORT ?? 3460) + 1}`;

/** Opens the card the way another chat app shows it, and returns what is inside its frame. */
async function openCard(page: Page, params: Record<string, string> = {}) {
  await page.goto(`${chatApp}/?${new URLSearchParams({ twiggy, ...params })}`);
  await expect(page.locator('body[data-ready=yes]')).toBeVisible();
  return page.frameLocator('iframe');
}
const told = (page: Page) => page.evaluate(() => (window as unknown as { told: string[] }).told);

test('the card shows the bill, places the order on a tap and follows it', async ({ page }) => {
  const card = await openCard(page, { profile: '{"diet":"veg","city":"Bengaluru","allergens":["peanut"]}' });
  await expect(card.getByRole('heading')).toHaveText('Chaat Hub 1');
  await expect(card.getByText('No peanuts')).toBeVisible();
  await card.getByRole('button', { name: 'Place order, ₹343' }).click();
  await expect(card.getByText(/^TWG-/)).toBeVisible();
  expect((await told(page))[0]).toMatch(/placed this order.*TWG-/);
  await expect(card.locator('[aria-current=step]')).toContainText(/On the way|Delivered/, { timeout: 15_000 });
});

test('above ₹2,000 the card asks for a second tap', async ({ page }) => {
  const card = await openCard(page, { dishes: '[["D0001",8]]' });
  await card.getByRole('button', { name: 'Place order, ₹2,744' }).click();
  await expect(card.getByText('₹2,744 is a big order. Tap once more to confirm.')).toBeVisible();
  await expect(card.getByText(/^TWG-/)).toHaveCount(0);
  await card.getByRole('button', { name: 'Yes, order for ₹2,744' }).click();
  await expect(card.getByText(/^TWG-/)).toBeVisible();
});

test('a cart that changed elsewhere is not ordered: the card shows the new bill', async ({ page }) => {
  const card = await openCard(page);
  const token = await page.evaluate(() => (window as unknown as { token: string }).token);
  await page.request.post(`${twiggy}/api/cart/items`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { dish_id: 'D0002' },
  });
  await card.getByRole('button', { name: 'Place order, ₹343' }).click();
  await expect(card.getByText(/The cart or profile changed/)).toBeVisible();
  await card.getByRole('button', { name: 'Show the current bill' }).click();
  await expect(card.getByRole('button', { name: 'Place order, ₹629' })).toBeVisible();
});

test('not now, cancel with a second tap, and the dark theme', async ({ page }) => {
  const card = await openCard(page, { theme: 'dark' });
  await expect(card.locator('html')).toHaveAttribute('data-theme', 'dark');
  await card.getByRole('button', { name: 'Not now' }).click();
  await expect(card.getByText(/Nothing was ordered/)).toBeVisible();
  await card.getByRole('button', { name: 'Show the bill again' }).click();
  await card.getByRole('button', { name: 'Place order, ₹343' }).click();
  await card.getByRole('button', { name: 'Cancel order' }).click();
  await card.getByRole('button', { name: 'Tap again to cancel it' }).click();
  await expect(card.getByText('Cancelled')).toBeVisible();
});
