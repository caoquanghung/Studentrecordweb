import { expect, test, type Page } from '@playwright/test';

/**
 * Developer debug mode smoke test (document/dev-mode.md). Runs only against a demo-mode server
 * started with STUDENTWEB_DEV_MODE=true, for example:
 *   env -u DATABASE_URL STUDENTWEB_DEV_MODE=true npx playwright test tests/e2e/dev-mode.spec.ts
 * The tests share the single demo participant, so they run in order on a fresh server.
 */
test.skip(process.env.STUDENTWEB_DEV_MODE !== 'true', 'Needs a dev-mode demo server.');
test.describe.configure({ mode: 'serial', timeout: 300_000 });

async function toRuntime(page: Page, bypass: string) {
  await page.goto('/');
  const skip = page.getByTestId('dev-skip-to-preparation');
  const prepared = page.getByRole('heading', { name: 'Playlist của bạn đã được giữ chỗ' });
  await expect(skip.or(prepared)).toBeVisible();
  if (await skip.isVisible()) await skip.click();
  await expect(page.getByRole('heading', { name: 'Playlist của bạn đã được giữ chỗ' })).toBeVisible();
  await page.getByRole('button', { name: /Tải về trình duyệt/ }).click();
  await page.getByRole('button', { name: 'Tải video về trình duyệt' }).click();
  await expect(page.getByText(/Đã tải và xác minh 2 video/)).toBeVisible({ timeout: 60_000 });
  await page.goto(`/study/run?source=zip&devMute=1&devPerspective=developer&devBypass=${bypass}`);
  await expect(page.getByTestId('dev-panel-open')).toBeVisible();
  await expect(page.getByTestId('ready-checklist')).toBeVisible();
  for (const box of await page.getByTestId('ready-checklist').getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Bắt đầu study' }).click();
  await expect(page.getByTestId('dev-phase')).toHaveText('watching');
}

test('a rule that is not bypassed warns once, then invalidates on the repeat', async ({ page }) => {
  await toRuntime(page, 'fullscreen,small-screen');
  // The synthetic blur leaves the page focused, so the incident recovers on the next tick.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.getByTestId('dev-violation-log')).toContainText('recovered:focus');
  await expect(page.getByTestId('violation-warning')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.getByRole('heading', { name: 'Phiên xem không còn hợp lệ' })).toBeVisible();
  await expect(page.getByTestId('invalid-reason')).toContainText('lần thứ hai');
  // Rendered only from the server's invalidation response.
  await expect(page.getByText('Bạn vẫn giữ suất')).toBeVisible();
  await page.getByTestId('dev-panel-open').click();
  await expect(page.getByTestId('dev-phase')).toHaveText('invalid');
});

test('simulate invalidates even when every rule is bypassed', async ({ page }) => {
  await toRuntime(page, 'all');
  await page.getByTestId('dev-simulate-reason').selectOption('seeking-detected');
  await page.getByTestId('dev-simulate').click();
  await expect(page.getByRole('heading', { name: 'Phiên xem không còn hợp lệ' })).toBeVisible();
  // Rendered only from the server's invalidation response.
  await expect(page.getByText('Bạn vẫn giữ suất')).toBeVisible();
});

test('bypassed violations are logged, the playlist completes and post-study autofills', async ({ page }) => {
  await toRuntime(page, 'all');
  await page.getByTestId('dev-toggle-pause').click();
  await expect(page.getByTestId('dev-violation-log')).toContainText('unexpected-pause');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.getByTestId('dev-violation-log')).toContainText('window-blurred');
  await page.getByTestId('dev-toggle-pause').click();
  await expect(page.getByTestId('dev-phase')).toHaveText('watching');
  await expect(page.getByTestId('dev-post-study-autofill')).toBeVisible({ timeout: 90_000 });
  await page.getByTestId('dev-post-study-autofill').click();
  await expect(page).toHaveURL(/\/study\/complete/, { timeout: 30_000 });
});

