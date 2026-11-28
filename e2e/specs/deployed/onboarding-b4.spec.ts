import { test, expect } from '@playwright/test';

/**
 * B4 finish line: a new test account goes from registration to its first
 * cited Ask in 10 minutes or less. Run only while public registration is
 * temporarily enabled (see the approved enable-test-disable toggle plan).
 *
 * Run from the VPS (the VM's Playwright Chromium has no internet egress):
 *   E2E_BASE_URL=https://mindferry.boetha.com npx playwright test \
 *     --config=playwright.config.onboarding-b4.ts
 *
 * The flow uses the fastest citable path: paste an article URL into the
 * Library, then Ask (mode Find) about it. The reply must cite the saved
 * document ("[Document 1]" as produced by the Ask prompt) or name it.
 */

const DOC_URL = 'https://en.wikipedia.org/wiki/Claude_(language_model)';
// Wikipedia saves this article under the title 'Claude (AI)'.
const DOC_TITLE = /Claude \(AI\)/;
const ASK_TOPIC = 'What is Claude?';
const TEN_MINUTES_MS = 10 * 60 * 1000;

test.setTimeout(15 * 60 * 1000);

test('B4: registration to first cited Ask in <= 10 minutes', async ({ page }) => {
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const stamp = Date.now().toString(36);
  const email = `b4-onboarding-${stamp}@example.com`;
  const username = `b4${stamp}`;
  const password = 'B4Onboarding!2026';
  const steps: Record<string, number> = {};

  // 1. Register a fresh account (registration must be enabled for this run).
  await page.goto('/register');
  await expect(page.getByRole('form', { name: 'Registration form' })).toBeVisible();
  await page.getByTestId('name').fill('B4 Onboarding');
  await page.getByTestId('username').fill(username);
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(password);
  await page.getByTestId('confirm_password').fill(password);
  await page.getByRole('button', { name: 'Submit registration' }).click();
  // Registration does not auto-login: after a 3s countdown the app lands on
  // /c/new without a token, so the guard sends a new user to /login. Log in
  // with the just-created credentials to finish signing in.
  // Wait for /login specifically: the countdown briefly lands on /c/new
  // first, and mistaking that transient URL for a signed-in state skips
  // the login, which leaves /library redirecting back to /login.
  // Registration never auto-logs in, so /login is always the outcome.
  try {
    await page.waitForURL(/\/login/, { timeout: 120_000 });
  } catch {
    const body = (await page.evaluate(() => document.body.innerText)).slice(0, 400);
    console.log(`B4-DEBUG registration did not redirect url=${page.url()} body=${JSON.stringify(body)}`);
    throw new Error('registration did not redirect within 120s');
  }
    await expect(page.getByRole('form', { name: 'Login form' })).toBeVisible();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByTestId('login-button').click();
    await expect(page).toHaveURL(/\/c\/new/, { timeout: 30_000 });
  steps.registeredMs = elapsed();
  console.log(`B4-STEP registeredMs=${steps.registeredMs} email=${email}`);


  // 3. Save one article by URL so there is citable text in the library.
  await page.goto('/library');
  // The Library view is lazy-loaded; if it does not mount, reload once and retry.
  const urlInput = page.getByPlaceholder('Paste an article address to save it');
  try {
    await expect(urlInput).toBeVisible({ timeout: 60_000 });
  } catch {
    console.log('B4-STEP library input did not appear, reloading once');
    await page.reload();
    await expect(urlInput).toBeVisible({ timeout: 60_000 });
  }
  await urlInput.fill(DOC_URL);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(DOC_TITLE).first()).toBeVisible({ timeout: 180_000 });
  steps.docSavedMs = elapsed();
  console.log(`B4-STEP docSavedMs=${steps.docSavedMs} doc=${DOC_URL}`);

  // 4. Ask the library (Find mode) about the saved article.
  await page.goto('/library/ask');
  await expect(page.getByRole('heading', { name: 'Ask your library' })).toBeVisible();
  // The app fetches its own subscription on load; capture that request
  // instead of calling the API directly (the JWT is not in localStorage).
  // A reload restarts the app so the subscription is fetched fresh.
  const subscriptionPromise = page.waitForResponse(
    (response) => response.url().includes('/api/billing/subscription') && response.status() === 200,
    { timeout: 30_000 },
  );
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Ask your library' })).toBeVisible();
  const billing = await (await subscriptionPromise).json();
  expect(billing.isPro, 'new registrant must be Pro (trial)').toBe(true);
  expect(billing.inTrial, 'new registrant must be on the registration trial').toBe(true);
  steps.trialVerifiedMs = elapsed();
  console.log(`B4-STEP trialVerifiedMs=${steps.trialVerifiedMs} plan=${billing.plan} status=${billing.status} trialEnd=${billing.trialEnd}`);
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  await page.getByPlaceholder('What is it about?').fill(ASK_TOPIC);
  const startChat = page.getByRole('button', { name: 'Start chat' });
  await expect(startChat).toBeEnabled();
  await startChat.click();
  await expect(page).toHaveURL(/\/c\//, { timeout: 60_000 });
  await expect(page.getByText('in front of me')).toBeVisible({ timeout: 60_000 });
  steps.askStartedMs = elapsed();
  console.log(`B4-STEP askStartedMs=${steps.askStartedMs} topic=${ASK_TOPIC}`);

  // 5. Say "go" and wait for a reply that cites the saved document.
  await page.getByRole('textbox', { name: /Message/ }).first().fill('go');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.waitForFunction(
    () => /\[Document 1\]|Claude \(AI\)/.test(document.body.innerText),
    { timeout: 240_000 },
  );
  steps.citedAskMs = elapsed();
  const totalMs = elapsed();
  const reply = (await page.locator('main').innerText()).slice(-1500);
  console.log(`B4-STEP citedAskMs=${steps.citedAskMs} totalMs=${totalMs}`);
  console.log(`B4-REPLY ${reply.replace(/\s+/g, ' ').slice(0, 600)}`);
  console.log(`B4-RESULT ${JSON.stringify({ totalMs, steps, email, docUrl: DOC_URL, topic: ASK_TOPIC, cited: true })}`);
  expect(totalMs, 'registration to first cited Ask must take <= 10 minutes').toBeLessThanOrEqual(TEN_MINUTES_MS);
});
