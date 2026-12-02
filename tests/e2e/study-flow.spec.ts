import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
});

test('completes the invited participant flow through an idempotent reserved playlist', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Chào mừng bạn đến với nghiên cứu' })).toBeVisible();
  await expect(page.getByText('DEMO MODE')).toBeVisible();
  await page.getByRole('button', { name: /Đọc thông tin đồng thuận/ }).click();

  const accept = page.getByRole('button', { name: 'Đồng ý và tiếp tục' });
  await expect(accept).toBeDisabled();
  for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.check();
  await page.getByLabel(/Họ tên xác nhận/).fill('Nguyễn Minh Anh');
  await expect(accept).toBeEnabled();
  await accept.click();

  await expect(page.getByRole('heading', { name: 'Một vài thông tin về bạn' })).toBeVisible();
  await page.getByLabel(/^Tuổi/).fill('21');
  await page.getByLabel(/Trình độ học vấn/).selectOption('undergraduate');
  await page.getByLabel(/Mức độ quen thuộc/).selectOption('3');
  await page.getByRole('button', { name: 'Lưu và phân bổ playlist' }).click();

  await expect(page.getByRole('heading', { name: 'Sẵn sàng nhận tổ hợp bài giảng' })).toBeVisible();
  await expect(page.getByText('Development selector')).toBeVisible();
  await page.getByRole('button', { name: 'Nhận playlist của tôi' }).click();

  await expect(page.getByRole('heading', { name: 'Playlist của bạn đã được giữ chỗ' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Foundations of Human–Computer Interaction' })).toBeVisible();
  await expect(page.getByText('Introduction to HCI')).toBeVisible();
  await expect(page.getByText('Evaluating Interactive Systems')).toBeVisible();

  const countdownBeforeReload = await page.locator('[aria-live="polite"]').first().textContent();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Playlist của bạn đã được giữ chỗ' })).toBeVisible();
  const countdownAfterReload = await page.locator('[aria-live="polite"]').first().textContent();
  expect(countdownBeforeReload).toMatch(/^\d{2}:\d{2}$/);
  expect(countdownAfterReload).toMatch(/^\d{2}:\d{2}$/);
  expect(Number(countdownAfterReload?.replace(':', ''))).toBeLessThanOrEqual(
    Number(countdownBeforeReload?.replace(':', '')),
  );
});

/**
 * The first test creates the server-side demo participant. If a fresh browser-only
 * fallback is active, prepare the same state through the UI.
 */
async function reachPreparation(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Chào mừng bạn đến với nghiên cứu|Playlist của bạn đã được giữ chỗ/ })).toBeVisible();
  if (await page.getByRole('heading', { name: 'Chào mừng bạn đến với nghiên cứu' }).isVisible()) {
    await page.getByRole('button', { name: /Đọc thông tin đồng thuận/ }).click();
    for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.check();
    await page.getByLabel(/Họ tên xác nhận/).fill('Nguyễn Minh Anh');
    await page.getByRole('button', { name: 'Đồng ý và tiếp tục' }).click();
    await page.getByLabel(/^Tuổi/).fill('21');
    await page.getByLabel(/Trình độ học vấn/).selectOption('undergraduate');
    await page.getByLabel(/Mức độ quen thuộc/).selectOption('3');
    await page.getByRole('button', { name: 'Lưu và phân bổ playlist' }).click();
    await page.getByRole('button', { name: 'Nhận playlist của tôi' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Playlist của bạn đã được giữ chỗ' })).toBeVisible();
}

test('gates preparation until a source is ready and keeps the local package available on a healthy connection', async ({ page }) => {
  await reachPreparation(page);

  const continueLink = page.getByRole('link', { name: /Tiếp tục đến màn hình study/ });
  await expect(continueLink).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: /Streaming từ cloud/ }).click();
  await page.route('**/flower.mp4', async (route) => {
    await route.fulfill({
      status: 206,
      contentType: 'video/mp4',
      headers: { 'content-range': 'bytes 0-1048575/1048576' },
      body: Buffer.alloc(1_048_576),
    });
  });
  await page.getByRole('button', { name: 'Kiểm tra khả năng streaming' }).click();
  await expect(page.getByText(/Streaming sẵn sàng/)).toBeVisible();
  await expect(continueLink).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'Phát âm thử' }).click();
  await page.getByLabel('Tôi nghe rõ âm thử ở mức âm lượng phù hợp.').check();
  await expect(continueLink).toHaveAttribute('aria-disabled', 'false');

  await page.getByRole('button', { name: /Tải về trình duyệt/ }).click();
  await expect(page.getByRole('button', { name: 'Tải video về trình duyệt' })).toBeVisible();
  await expect(page.getByRole('button', { name: /ZIP/ })).toHaveCount(0);
  await expect(page.getByText('Có thể dùng ngay cả khi mạng tốt')).toBeVisible();
  await expect(continueLink).toHaveAttribute('aria-disabled', 'true');
});

test('downloads the playlist into browser storage once and restores it after a reload', async ({ page }) => {
  // The demo playlist uses the real CC0 MDN video, whose bytes match the demo chunk digest.
  await reachPreparation(page);
  await page.getByRole('button', { name: /Tải về trình duyệt/ }).click();
  const download = page.getByRole('button', { name: 'Tải video về trình duyệt' });
  await expect(download).toBeEnabled();
  await download.click();
  await expect(page.getByText(/Đã tải và xác minh 2 video/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Sẵn sàng', { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText(/Video đã được tải về và xác minh trên trình duyệt này/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tải video về trình duyệt' })).toHaveCount(0);
});

test('a fully stored package is reused without downloading it again', async ({ page }) => {
  let videoRequests = 0;
  await page.context().route('**/flower.mp4', async (route) => { videoRequests += 1; await route.continue(); });
  await reachPreparation(page);
  await page.getByRole('button', { name: /Tải về trình duyệt/ }).click();
  await page.getByRole('button', { name: 'Tải video về trình duyệt' }).click();
  await expect(page.getByText(/Đã tải và xác minh 2 video/)).toBeVisible({ timeout: 60_000 });
  const afterDownload = videoRequests;
  expect(afterDownload).toBeGreaterThan(0);

  // Lose the completion record but keep the files in OPFS, as when a tab closes right after a download.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('keyval-store');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction('keyval', 'readwrite');
      transaction.objectStore('keyval').delete('studentweb-local-package');
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    };
  }));
  await page.reload();
  await expect(page.getByText(/Đã dùng lại 2 video lưu trên trình duyệt này/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Sẵn sàng', { exact: true })).toBeVisible();
  expect(videoRequests).toBe(afterDownload);
});

test('an invalidated attempt can be retried from the invalid screen and after a reload', async ({ page }) => {
  // Regression: the study page used to show the invalid screen for good once the latest
  // attempt was invalid, even while the assignment was `retry_required` (BR-9.4).
  async function startAttempt() {
    await page.getByLabel(/Tôi đã đóng các ứng dụng gây xao nhãng/).check();
    await page.getByRole('button', { name: /Bắt đầu study/ }).click();
    await expect(page.getByText(/Bài 1 \/ 2/)).toBeVisible({ timeout: 20_000 });
  }
  await reachPreparation(page);
  await page.getByRole('button', { name: /Tải về trình duyệt/ }).click();
  await page.getByRole('button', { name: 'Tải video về trình duyệt' }).click();
  await expect(page.getByText(/Đã tải và xác minh 2 video/)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Phát âm thử' }).click();
  await page.getByLabel('Tôi nghe rõ âm thử ở mức âm lượng phù hợp.').check();
  await page.getByRole('link', { name: /Tiếp tục đến màn hình study/ }).click();

  await startAttempt();
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByRole('heading', { name: 'Phiên xem không còn hợp lệ' })).toBeVisible();
  await expect(page.getByText('Bạn vẫn giữ suất')).toBeVisible();
  await page.getByRole('button', { name: 'Xem lại từ đầu' }).click();
  await expect(page.getByRole('heading', { name: 'Sẵn sàng bắt đầu study?' })).toBeVisible();
  await expect(page.getByText(/Lần xem trước không hợp lệ/)).toBeVisible();
  await startAttempt();

  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByRole('heading', { name: 'Phiên xem không còn hợp lệ' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sẵn sàng bắt đầu study?' })).toBeVisible();
  await startAttempt();
  await expect(page.getByText('Video lưu trên trình duyệt')).toBeVisible();
});
