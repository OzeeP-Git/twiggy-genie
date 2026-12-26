/**
 * Makes the pictures that are checked in: app icons, the link preview and the screenshots in the README.
 *   npx vite build web && npx tsx tests/browser/serve.ts     in one terminal
 *   npx tsx tests/browser/pictures.ts                        in another
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium, type Page } from '@playwright/test';

const twiggy = 'http://localhost:3460';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'msedge' });
mkdirSync('docs', { recursive: true });

async function open(width: number, height: number, scale = 1, dark = false) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    colorScheme: dark ? 'dark' : 'light',
    reducedMotion: 'reduce',
  });
  return context.newPage();
}
const settled = (page: Page) => page.evaluate(() => document.fonts.ready).then(() => page.waitForTimeout(400));

const svg = readFileSync('web/public/icon.svg', 'utf8');
for (const [file, size, inset] of [
  ['icon-192', 192, 0],
  ['icon-512', 512, 0],
  ['icon-maskable', 512, 64],
] as const) {
  const page = await open(size, size);
  const drawing = svg.replace('<svg ', `<svg width="${size - 2 * inset}" height="${size - 2 * inset}" `);
  await page.setContent(
    `<body style="margin:0;padding:${inset}px;background:${inset ? '#0c5a34' : 'transparent'}">${drawing}</body>`,
  );
  await page.screenshot({ path: `web/public/${file}.png`, omitBackground: true });
}

const preview = await open(1200, 630);
await preview.goto(twiggy);
await preview.addStyleTag({
  content: `.auth { grid-template-columns: 1fr } .auth form, .pitch button, .pitch .links { display: none }
    .pitch { padding-left: 80px } .pitch h1 { font-size: 84px } .pitch p:not(.brand) { font-size: 26px; max-width: 44rem }
    .pitch .brand { font-size: 34px } .pitch .brand img { width: 44px; height: 44px }`,
});
await settled(preview);
await preview.screenshot({ path: 'web/public/preview.png' });

async function guest(page: Page) {
  await page.goto(twiggy);
  await page.getByRole('button', { name: 'Try it without an account' }).click();
  await page.getByRole('heading', { name: /What are you hungry for/ }).waitFor();
}
async function ask(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message to Genie' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page
    .getByRole('group', { name: /^Bill from/ })
    .last()
    .waitFor();
  await settled(page);
}

const chat = await open(1360, 900, 1.5);
await guest(chat);
await ask(chat, "Dinner for four under ₹1,200, one of us is Jain and one can't have dairy");
await chat.screenshot({ path: 'docs/group-meal.png' });

const phone = await open(390, 800, 2, true);
await guest(phone);
await ask(phone, 'kuch teekha chahiye 300 ke andar');
await phone.screenshot({ path: 'docs/phone.png' });

const other = await open(560, 640, 2);
const profile = { diet: 'nonveg', city: 'Bengaluru', allergens: ['peanut'], budget: 600 };
const dishes = [
  ['D0001', 1],
  ['D0002', 1],
];
await other.goto(
  `http://localhost:3461/?${new URLSearchParams({ twiggy, profile: JSON.stringify(profile), dishes: JSON.stringify(dishes) })}`,
);
await other.locator('body[data-ready=yes]').waitFor();
await settled(other);
await other.screenshot({ path: 'docs/order-card.png' });

await browser.close();
