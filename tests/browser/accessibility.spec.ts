import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { call, enterAsGuest, fitsPhones, say } from './helpers.ts';

/** Checks what a page shows right now against the WCAG 2.2 AA rules that can be tested by a program, and on phones. */
async function check(page: Page, what: string) {
  await page.evaluate(() => document.fonts.ready);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const found = violations.map((v) => `${what}: ${v.id} (${v.nodes[0]!.target.join(' ')}) ${v.help}`);
  expect.soft(found).toEqual([]);
  await fitsPhones(page, what);
}

for (const theme of ['light', 'dark'] as const) {
  test(`every page can be read and used by everyone, in ${theme} colours`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible();
    await check(page, 'sign up');
    await enterAsGuest(page);
    await check(page, 'welcome');
    await say(page, 'dinner for four, one of us is Jain');
    await expect(page.getByRole('button', { name: 'Yes, place it' })).toBeVisible();
    await check(page, 'bill and plans');
    await page.getByRole('button', { name: 'Yes, place it' }).click();
    await expect(page.getByRole('group', { name: /^Order TWG-/ }).first()).toBeVisible();
    await check(page, 'tracking');
    await page.goto('/browse');
    await expect(page.getByRole('link', { name: /Chaat Hub 1/ })).toBeVisible();
    await check(page, 'browse');
    await page.goto('/browse/R001');
    await expect(page.getByRole('button', { name: 'Add Idli Sambar' }).first()).toBeVisible();
    await check(page, 'menu');
    await page.goto('/orders');
    await expect(page.getByRole('heading', { name: 'Your orders' })).toBeVisible();
    await check(page, 'orders');
    await call(page, 'POST', '/api/tokens', { label: 'Script' });
    await page.goto('/profile');
    await expect(page.getByRole('button', { name: 'Revoke' })).toBeVisible();
    await check(page, 'profile');
    await page.goto('/developers');
    await page.getByRole('button', { name: 'Start as this person' }).click();
    await expect(page.getByRole('button', { name: 'Call search_restaurants' })).toBeVisible();
    await check(page, 'developers');
    await page.goto('/results');
    await expect(page.getByRole('heading', { name: 'How well it works' })).toBeVisible();
    await check(page, 'results');
  });
}

test('an order from the keyboard alone', async ({ page }) => {
  await enterAsGuest(page);
  await page.getByRole('textbox', { name: 'Message to Genie' }).focus();
  await page.keyboard.type('masala dosa');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Yes, place it' })).toBeVisible();
  await page.keyboard.type('yes');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: /^Order TWG-/ }).first()).toBeVisible();
});
