import { expect, test, type Page } from '@playwright/test';

/** Answers every pre-study v2 question (spec C-20: all required, nothing preselected). */
async function fillPreStudy(page: Page) {
  await page.getByLabel(/^Tuổi/).fill('21');
  await page.getByLabel(/^Giới tính/).selectOption('prefer-not');
  await page.getByLabel(/Trình độ học vấn/).selectOption('undergraduate');
  await page.getByLabel(/Ngành hoặc lĩnh vực học/).fill('Khoa học máy tính');
  await page.getByTestId('familiarity-3').check();
  await page.getByLabel(/Bạn đã học chủ đề này/).selectOption('no');
  await page.getByLabel(/Tần suất học qua video/).selectOption('weekly');
  await page.getByTestId('languageComfort-4').check();
  await page.getByLabel(/Điều gì về nghe, nhìn/).fill('Nghe nhìn bình thường, dùng tai nghe');
}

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
  // C-20: nothing is preselected and every question is required.
  await page.getByRole('button', { name: 'Lưu và phân bổ playlist' }).click();
  await expect(page.getByText('Câu này là bắt buộc.').first()).toBeVisible();
  await expect(page.getByText('Đã trả lời 0/9 câu')).toBeVisible();
  await fillPreStudy(page);
  await expect(page.getByText('Đã trả lời 9/9 câu')).toBeVisible();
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
    await fillPreStudy(page);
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
    // C2: every pre-start checklist item is required.
    const start = page.getByRole('button', { name: /Bắt đầu study/ });
    await page.getByLabel(/Tôi đã đóng các ứng dụng gây xao nhãng/).check();
    await expect(start).toBeDisabled();
    for (const box of await page.getByTestId('ready-checklist').getByRole('checkbox').all()) await box.check();
    await start.click();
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
  // C-09 revised: leaving fullscreen first warns; not recovering within the grace period invalidates.
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByTestId('violation-warning')).toBeVisible();
  await expect(page.getByTestId('violation-fullscreen')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Phiên xem không còn hợp lệ' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('invalid-reason')).toContainText('không khắc phục kịp');
  await expect(page.getByText('Bạn vẫn giữ suất')).toBeVisible();
  await page.getByRole('button', { name: 'Xem lại từ đầu' }).click();
  await expect(page.getByRole('heading', { name: 'Sẵn sàng bắt đầu study?' })).toBeVisible();
  await expect(page.getByText(/Lần xem trước không hợp lệ/)).toBeVisible();
  await startAttempt();

  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByRole('heading', { name: 'Phiên xem không còn hợp lệ' })).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sẵn sàng bắt đầu study?' })).toBeVisible();
  await startAttempt();
  await expect(page.getByText('Video lưu trên trình duyệt')).toBeVisible();
});

test('an admin generates a counterbalanced design from Drive and a participant downloads one group with MD5', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  // Admin: pick A, B, C from the (demo) Drive folder, M = 12, preview 3! = 6 groups, create.
  await page.context().addCookies([{ name: 'studentweb-demo-role', value: 'admin', url: baseURL! }]);
  await page.goto('/admin/combinations');
  await page.getByRole('button', { name: 'Tải danh sách video từ Drive' }).click();
  for (const name of ['Bai giang A.mp4', 'Bai giang B.mp4', 'Bai giang C.mp4']) await page.getByLabel(`Chọn ${name}`).check();
  await page.getByLabel('Số người tham gia dự kiến').fill('12');
  await page.getByLabel('Tên thiết kế').fill('E2E design');
  await expect(page.getByText(/K = 3! = 6/)).toBeVisible();
  await expect(page.getByText(/G2: A→C→B/)).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Tạo 6 combination' }).click();
  await expect(page.getByText('Đã tạo 6 combination, mỗi nhóm quota 2.')).toBeVisible();
  await expect(page.getByText('E2E design · G6: C→B→A')).toBeVisible();

  // A new invited participant is assigned one of the (still empty) generated groups.
  const email = 'counterbalance.e2e@example.com';
  const invited = await page.request.post('/api/admin/invitations', {
    data: { email, idempotencyKey: crypto.randomUUID() },
    headers: { origin: baseURL! },
  });
  expect(invited.ok()).toBeTruthy();
  await page.context().clearCookies();
  // Identify the second demo participant on same-origin API calls only: a custom header on the
  // cross-origin video request would trigger a CORS preflight that the media host rejects.
  await page.route('**/api/**', (route) => route.continue({
    headers: { ...route.request().headers(), 'x-studentweb-demo-email': email },
  }));
  await reachPreparation(page);
  await expect(page.getByRole('heading', { name: /^E2E design · G\d: / })).toBeVisible();
  await page.getByRole('button', { name: /Tải về trình duyệt/ }).click();
  await page.getByRole('button', { name: 'Tải video về trình duyệt' }).click();
  await expect(page.getByText(/Đã tải và xác minh 3 video/)).toBeVisible({ timeout: 60_000 });
});
