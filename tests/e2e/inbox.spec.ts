import { expect, test } from '@playwright/test';

test('hộp thư cá nhân, đọc từng tin và đọc hết, nghe thử và giữ tùy chọn', async ({ page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  const bell = page.getByRole('button', { name: /^Thông báo,/ });
  await bell.click();
  const box = page.getByRole('dialog', { name: 'Thông báo cá nhân' });
  await expect(box).toContainText('Đã chấm vào ca');
  await expect(box).toBeVisible();
  await expect.poll(() => box.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('inbox.png'), scale: 'css' });
  const rows = box.getByRole('button', { name: 'Đánh dấu đã đọc' });
  const count = await rows.count();
  await rows.first().click();
  await expect(rows).toHaveCount(count - 1);
  if (count > 1) await box.getByRole('button', { name: 'Đọc tất cả' }).click();
  await expect(rows).toHaveCount(0);
  await box.getByRole('button', { name: 'Đóng thông báo' }).click();
  await page.getByRole('button', { name: 'Hồ sơ', exact: true }).click();
  const chime = page.getByRole('checkbox', { name: /Chuông nhẹ/ });
  const vibration = page.getByRole('checkbox', { name: /Rung khi/ });
  await expect(chime).not.toBeChecked();
  await chime.check();
  await vibration.check();
  await page.getByRole('button', { name: 'Nghe thử' }).click();
  await page.getByRole('button', { name: 'Gửi thông báo thử' }).click();
  await expect(bell).toHaveAccessibleName('Thông báo, 1 chưa đọc');
  await bell.click();
  await expect(box).toContainText('Thông báo thử WorkSync');
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
  await page.getByRole('button', { name: 'Trang chủ', exact: true }).click();
  await page.getByRole('button', { name: 'Hồ sơ', exact: true }).click();
  await expect(chime).toBeChecked();
  await expect(vibration).toBeChecked();
});

test('số trên biểu tượng PWA chỉ hết khi chấm xong dù đã đọc tất cả', async ({ page }) => {
  await page.addInitScript(() => {
    const media = window.matchMedia.bind(window);
    window.matchMedia = query => media(query === '(display-mode: standalone)' ? 'all' : query);
    Object.defineProperties(navigator, {
      setAppBadge: { value: async (n: number) => sessionStorage.setItem('test:badge', String(n)) },
      clearAppBadge: { value: async () => sessionStorage.setItem('test:badge', '0') },
    });
    const items = ['a', 'b'].map(id => ({
      id, assignmentId: 'emp1~2026-11-27', kind: 'out', at: '2026-11-27T03:23:00.000Z',
      title: 'Sắp tan ca', message: 'Nhớ chấm ra nhé!', read: false,
    }));
    sessionStorage.setItem('ws:demo-notifications:v1', JSON.stringify({
      inbox: { emp1: items }, preferences: {}, config: { enabled: false }, templates: [], logs: [],
    }));
  });
  const badge = () => page.evaluate(() => sessionStorage.getItem('test:badge'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await expect.poll(badge).toBe('1');
  await page.getByRole('button', { name: /^Thông báo,/ }).click();
  await page.getByRole('button', { name: 'Đọc tất cả' }).click();
  await expect(page.getByText('30 ngày gần đây · 0 chưa đọc')).toBeVisible();
  await expect.poll(badge).toBe('1');
  await page.getByRole('button', { name: /Bạn còn lượt chấm ra ca/ }).click();
  await page.getByRole('button', { name: 'Chấm công ra ca' }).click();
  await expect(page.getByRole('dialog', { name: /Đã ra ca/ })).toBeVisible();
  await expect.poll(badge).toBe('0');
});
