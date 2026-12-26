import { expect, type Page } from '@playwright/test';

/** Enters as a guest: vegetarian, allergic to peanuts, in Bengaluru, usually spends ₹500. */
export async function enterAsGuest(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it without an account' }).click();
  await expect(page.getByRole('heading', { name: /What are you hungry for/ })).toBeVisible();
}
export async function say(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message to Genie' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}
/** A request with the cookie of this page, as the web app itself would make it. */
export const call = (page: Page, method: string, path: string, data?: object) =>
  page.request.fetch(path, { method, data }).then((r) => r.json());

/** Keeps a picture for a person to look at, when SHOTS names a folder. */
export async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
}
