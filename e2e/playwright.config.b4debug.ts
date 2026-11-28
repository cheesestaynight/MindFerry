import { defineConfig } from '@playwright/test';

/**
 * B4 onboarding measurement config. Unlike playwright.config.deployed.ts
 * this uses NO stored auth state: the spec registers a brand-new account.
 * Run only while public registration is temporarily enabled.
 */
export default defineConfig({
  testDir: './specs/deployed',
  testMatch: '**/onboarding-b4-debug.spec.ts',
  timeout: 15 * 60 * 1000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'https://mindferry.boetha.com',
    headless: process.env.E2E_HEADED !== 'true',
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'off', // No ffmpeg in the Alpine test image.
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium', launchOptions: process.env.B4_CHROMIUM_PATH ? { executablePath: process.env.B4_CHROMIUM_PATH, args: ['--no-sandbox'] } : undefined } }],
});
