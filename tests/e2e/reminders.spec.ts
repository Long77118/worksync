import { expect, test } from '@playwright/test';

test('nghỉ theo giờ chấm ra, đếm ngược và ẩn ngay khi chấm vào ca giữa', async ({ page }, info) => {
  await page.goto('/');
  const demo = page.getByRole('button', { name: 'Chế độ demo' });
  await demo.click();
  await page.getByRole('button', { name: 'Chấm công ra ca' }).click();
  await expect(page.getByRole('dialog', { name: /Đã ra ca/ })).toBeVisible();
  await page.evaluate(() => {
    const key = 'ws:demo:v1';
    const data = JSON.parse(sessionStorage.getItem(key)!);
    const id = 'emp1~2026-11-27';
    const first = data.assignments.find((r: { id: string }) => r.id === id);
    const second = data.assignments.find((r: { id: string }) => r.id === id + '~2');
    first.flex = { action: 'out', byPunch: true, from: first.startsAt, to: first.endsAt };
    second.flex = { action: 'in', byPunch: true, from: second.startsAt, to: second.endsAt };
    const record = data.attendance.find((r: { id: string }) => r.id === id);
    record.flex = first.flex;
    record.checkOut = '2026-11-27T01:30:00.000Z';
    sessionStorage.setItem(key, JSON.stringify(data));
  });
  await page.reload();
  await demo.click();
  const card = page.getByRole('region', { name: 'Nghỉ giữa ca' });
  await expect(card).toContainText('Quay lại lúc 10:30');
  await expect(card).toHaveAttribute('data-level', 'soon');
  await expect(card.getByRole('timer')).toHaveText(/00:0[56]:\d\d/);
  await expect(card.getByRole('progressbar')).toHaveAttribute('max', '120');
  await page.screenshot({ path: info.outputPath('break.png') });
  await card.getByRole('button', { name: 'Vào ca giữa' }).click();
  await expect(page.getByRole('dialog', { name: /Đã vào ca/ })).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('nhắc giờ vào độc lập với push và tôn trọng tùy chọn trong hồ sơ', async ({ page }) => {
  await page.goto('/');
  const demo = page.getByRole('button', { name: 'Chế độ demo' });
  await demo.click();
  await page.getByRole('button', { name: 'Chấm công ra ca' }).click();
  await expect(page.getByRole('dialog', { name: /Đã ra ca/ })).toBeVisible();
  await page.evaluate(() => {
    const key = 'ws:demo:v1';
    const data = JSON.parse(sessionStorage.getItem(key)!);
    data.attendance = data.attendance.filter((r: { id: string }) => r.id !== 'emp1~2026-11-27');
    sessionStorage.setItem(key, JSON.stringify(data));
  });
  await page.reload();
  await demo.click();
  const reminder = page.getByRole('region', { name: 'Nhắc chấm công' });
  await expect(reminder).toContainText('Bạn chưa chấm vào');
  await page.getByRole('button', { name: 'Hồ sơ', exact: true }).click();
  const toggle = page.getByRole('checkbox', { name: /Nhắc ca và đếm ngược/ });
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await page.getByRole('button', { name: 'Trang chủ', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Chấm công vào ca' })).toBeEnabled();
  await expect(reminder).toHaveCount(0);
});
