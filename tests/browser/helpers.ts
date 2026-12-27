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

/** Runs in the page. Lists what a thumb should reach but cannot: cut off, too wide, or under something else. */
function unreachable() {
  const called = (el: Element) => `"${(el.getAttribute('aria-label') ?? el.textContent).trim().slice(0, 40)}"`;
  const { scrollWidth, clientWidth } = document.documentElement;
  const found = scrollWidth > clientWidth ? [`the page is ${scrollWidth - clientWidth}px too wide`] : [];
  const shown = document.querySelector('dialog[open]') ?? document;
  for (const el of shown.querySelectorAll('a, button, select, textarea, input, summary')) {
    // Radio buttons and checkboxes are drawn by their label.
    const control = (el instanceof HTMLInputElement && el.closest('label')) || el;
    if (!control.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    control.scrollIntoView({ block: 'center', behavior: 'instant' });
    const { left, right, top, height } = control.getBoundingClientRect();
    if (height <= 1) continue; // for screen readers only
    if (left < -0.5 || right > clientWidth + 0.5) found.push(`${called(control)} is cut off`);
    for (const x of [left + 3, (left + right) / 2, right - 3]) {
      const hit = document.elementFromPoint(x, top + height / 2);
      if (!hit || control.contains(hit) || hit.contains(control)) continue;
      found.push(`${called(control)} is under ${called(hit)}`);
      break;
    }
  }
  scrollTo(0, 0);
  return found;
}
/** Checks what is on screen at the width of a common phone and of the narrowest one. */
export async function fitsPhones(page: Page, screen: string) {
  const before = page.viewportSize()!;
  await page.evaluate(() => document.fonts.ready);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 640 });
    expect.soft(await page.evaluate(unreachable), `${screen}, ${width} pixels wide`).toEqual([]);
    await shot(page, `${width}-${screen.replaceAll(' ', '-')}`);
  }
  await page.setViewportSize(before);
}
