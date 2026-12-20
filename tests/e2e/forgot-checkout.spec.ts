import { expect, test, type Page } from '@playwright/test';

async function openSplitDay(page: Page, options: { secondOpen?: boolean; allowPending?: boolean } = {}) {
  await page.goto('/');
  const demo = page.getByRole('button', { name: 'Chế độ demo' });
  await demo.click();
  await expect(page.getByRole('region', { name: 'Giờ ra ca đầu' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Chấm công ra ca' }).click();
  await expect(page.getByRole('dialog', { name: /Đã ra ca/ })).toBeVisible();
  await page.evaluate(({ secondOpen, allowPending }) => {
    const key = 'ws:demo:v1';
    const data = JSON.parse(sessionStorage.getItem(key)!);
    const id = 'emp1~2026-11-27';
    const first = data.assignments.find((a: { id: string }) => a.id === id);
    const next = data.assignments.find((a: { id: string }) => a.id === id + '~2');
    first.endsAt = '2026-11-27T03:00:00.000Z';
    if (secondOpen) next.startsAt = '2026-11-27T04:00:00.000Z';
    else {
      first.flex = { action: 'out', byPunch: true, from: first.startsAt, to: first.endsAt };
      next.flex = { action: 'in', byPunch: true, from: next.startsAt, to: next.endsAt };
    }
    const record = data.attendance.find((a: { id: string }) => a.id === id);
    if (allowPending) record.policy = { earlyCheckInMinutes: 60, lateCheckOutMinutes: 240, breakMinutes: 90,
      allowPendingCheckout: true, allowOverlongBreak: true };
    Object.assign(record, { checkOut: null, workedMinutes: 0, endsAt: first.endsAt, flex: first.flex });
    sessionStorage.setItem(key, JSON.stringify(data));
  }, options);
  await page.reload();
  await demo.click();
  const card = page.getByRole('region', { name: 'Giờ ra ca đầu' });
  await expect(card).toBeVisible();
  return card;
}

test('quên chấm ra ca linh hoạt chỉ gửi giờ đề xuất, vẫn có thể chấm ra thật', async ({ page }, info) => {
  const card = await openSplitDay(page);
  await expect(card).toContainText('13:00');
  await page.screenshot({ path: info.outputPath('forgot.png'), scale: 'css' });
  await card.getByRole('button', { name: 'Tôi quên chấm ra' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bổ sung giờ ra ca đầu' });
  await expect(dialog).toContainText('07:54');
  await expect(dialog.locator('input[name=checkIn]')).toHaveCount(0);
  await dialog.getByLabel(/Giờ ra thực tế/).fill('2026-11-27T07:00');
  await dialog.getByLabel('Lý do').fill('Quên chấm khi nghỉ.');
  await dialog.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(dialog.getByRole('alert')).toContainText('sau giờ vào');
  await dialog.getByLabel(/Giờ ra thực tế/).fill('2026-11-27T10:00');
  await dialog.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(card).toContainText('Đề xuất ra 10:00');
  await expect(card.getByRole('button', { name: 'Tôi quên chấm ra' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Nghỉ giữa ca' })).toHaveCount(0);
  await card.getByRole('button', { name: 'Chấm ra ngay' }).click();
  await expect(page.getByRole('dialog', { name: /Đã ra ca/ })).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('chính sách mở sớm yêu cầu gửi đơn đúng ca và chấm vào riêng', async ({ page }) => {
  const card = await openSplitDay(page, { allowPending: true });
  await card.getByRole('button', { name: 'Tôi quên chấm ra' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bổ sung giờ ra ca đầu' });
  await dialog.getByLabel(/Giờ ra thực tế/).fill('2026-11-27T10:00');
  await dialog.getByLabel('Lý do').fill('Tôi quên chấm ra khi nghỉ.');
  await dialog.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(card).toContainText('Bạn có thể chấm vào ca giữa ngay');
  await expect(card.getByRole('button', { name: 'Chấm ra ngay' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Chấm công vào ca' }).click();
  await expect(page.getByRole('dialog', { name: /Đã vào ca/ })).toBeVisible();
  await expect(card).toContainText('Ca đầu đang chờ duyệt');
});

test('khi ca 2 đã mở chỉ cho bổ sung ca 1, không cản nút vào ca 2', async ({ page }) => {
  const card = await openSplitDay(page, { secondOpen: true });
  await expect(card.getByRole('button', { name: 'Chấm ra ngay' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Tôi quên chấm ra' })).toBeEnabled();
  await page.getByRole('button', { name: 'Chấm công vào ca' }).click();
  await expect(page.getByRole('dialog', { name: /Đã vào ca/ })).toBeVisible();
  await expect(card).toContainText('Ca sáng');
});
