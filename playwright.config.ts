import { defineConfig, type PlaywrightTestProject } from '@playwright/test';

const production = process.env.ANYMATH_E2E_PRODUCTION === '1';
const smoke = '**/production.e2e.ts';
const projects: PlaywrightTestProject[] = [
  { name: 'desktop-1440x900', use: { viewport: { width: 1440, height: 900 } } },
  { name: 'mobile-390x844', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];

if (production) {
  projects.push(
    {
      name: 'tablet-webkit-820x1180',
      testMatch: smoke,
      use: { browserName: 'webkit', viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true },
    },
    {
      name: 'desktop-firefox-1440x900',
      testMatch: smoke,
      use: { browserName: 'firefox', viewport: { width: 1440, height: 900 } },
    },
  );
}

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  testIgnore: production ? [] : smoke,
  globalSetup: './e2e/setup.ts',
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${Number(process.env.ANYMATH_E2E_PORT || 4317)}`,
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects,
});
