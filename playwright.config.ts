import { defineConfig } from '@playwright/test';

const port = Number(process.env.BROWSER_PORT ?? 3460);
/** Browser tests. They need a built web app: npm run test:browser does both. */
export default defineConfig({
  testDir: 'tests/browser',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${port}`,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    // On a developer's machine the browser that is already installed will do.
    channel: process.env.CI ? undefined : (process.env.BROWSER_CHANNEL ?? 'msedge'),
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node --import tsx tests/browser/serve.ts',
    url: `http://localhost:${port}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
