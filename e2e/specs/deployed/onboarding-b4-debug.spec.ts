import { test, expect } from '@playwright/test';

// Debug: what does /library actually show for a fresh trial account?
// Uses the run-7 account (already registered, trial granted).
test('B4 debug: library page state', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('form', { name: 'Login form' }).getByLabel('Email').fill('b4-onboarding-mwvcjke0@example.com');
  await page.getByRole('form', { name: 'Login form' }).getByLabel('Password').fill('B4Onboarding!2026');
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\/new/, { timeout: 60_000 });
  console.log('B4-DEBUG logged in, url=' + page.url());
  await page.goto('/library');
  await page.waitForTimeout(15000);
  console.log('B4-DEBUG after goto /library url=' + page.url());
  console.log('B4-DEBUG placeholder count=' + (await page.getByPlaceholder('Paste an article address to save it').count()));
  const text = (await page.evaluate(() => document.body.innerText)).slice(0, 800);
  console.log('B4-DEBUG body text: ' + JSON.stringify(text));
  await page.screenshot({ path: 'b4-debug-library.png' });
  // Alternative navigation: click the Library link in the sidebar.
  await page.goto('/c/new');
  await page.waitForTimeout(5000);
  await page.getByRole('link', { name: 'Library' }).click();
  await page.waitForTimeout(10000);
  console.log('B4-DEBUG after sidebar Library click url=' + page.url());
  console.log('B4-DEBUG placeholder count=' + (await page.getByPlaceholder('Paste an article address to save it').count()));
  await page.screenshot({ path: 'b4-debug-library-2.png' });
});
