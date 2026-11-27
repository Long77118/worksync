import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

test('quản trị: duyệt một thiết bị và cập nhật trạng thái', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tổng quan' })).toBeVisible();
  if (testInfo.project.name !== 'desktop') await page.getByRole('button', { name: 'Mở menu' }).click();
  await page.getByRole('button', { name: /^Yêu cầu phê duyệt/ }).click();
  await expect(page.getByRole('heading', { name: 'Yêu cầu thiết bị' })).toBeVisible();
  const row = page.getByRole('row', { name: /Phạm Thảo Vy/ });
  await row.getByRole('button', { name: 'Duyệt', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lý do' }).fill('Đã đối chiếu thiết bị với nhân viên.');
  await page.getByRole('dialog').getByRole('button', { name: 'Phê duyệt' }).click();
  await expect(row.getByText('Đã duyệt')).toBeVisible();
});
test('nhân viên: xem ca, xác nhận ra ca và kiểm tra lịch sử', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await expect(page.getByRole('heading', { name: 'Xin chào, Linh!' })).toBeVisible();
  await page.getByRole('button', { name: 'Chấm công ra ca' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Đã ra ca lúc' })).toBeVisible();
  await page.getByRole('button', { name: 'Lịch sử', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Lịch sử chấm công' })).toBeVisible();
  await expect(page.getByText('Ngày đi làm')).toBeVisible();
  await page.getByRole('button', { name: 'Tháng trước' }).click();
  await expect(page.getByRole('heading', { name: 'Tháng 10/2026' })).toBeVisible();
});
test('bản demo tải font và khóa lượt chấm công khi offline', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tổng quan' })).toBeVisible();
  const fonts = await page.evaluate(async () => document.fonts.load('700 20px "Be Vietnam Pro"', 'Tổng quan'));
  expect(fonts.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  const punch = page.getByRole('button', { name: 'Chấm công ra ca' });
  await expect(punch).toBeEnabled();
  await context.setOffline(true);
  await expect(page.getByText('Mất Internet. WorkSync chưa thể xác thực chấm công.')).toBeVisible();
  await expect(punch).toBeDisabled();
});
test('nhân viên xem IP và kiểm tra lại khi mạng chưa được phép', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tổng quan' })).toBeVisible();
  if (testInfo.project.name !== 'desktop') await page.getByRole('button', { name: 'Mở menu' }).click();
  await page.getByRole('button', { name: 'Mạng làm việc', exact: true }).click();
  await page.getByRole('button', { name: 'Sửa mạng Văn phòng chính' }).click();
  await page.getByRole('checkbox', { name: 'Cho phép chấm công từ mạng này' }).uncheck();
  await page.getByRole('dialog').getByRole('button', { name: 'Lưu thay đổi' }).click();
  await expect(page.getByText('Đã tắt', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await expect(page.getByText(/IP hiện tại: 203\.0\.113\.24/)).toBeVisible();
  await page.getByRole('button', { name: 'Kiểm tra lại mạng' }).click();
  await expect(page.getByText('Chưa xác minh', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chấm công ra ca' })).toBeDisabled();
});
test('bảng công: lọc tháng và tải tệp XLSX', async ({ page, browserName }, testInfo) => {
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = object => {
      if (object instanceof Blob && object.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
        Reflect.set(window, 'worksyncWorkbookProbe', object);
      }
      return create(object);
    };
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tổng quan' })).toBeVisible();
  if (testInfo.project.name !== 'desktop') await page.getByRole('button', { name: 'Mở menu' }).click();
  await page.getByRole('button', { name: 'Bảng công', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Bảng công' })).toBeVisible();
  await page.getByLabel('Tháng', { exact: true }).fill('2026-11');
  await page.getByLabel('Lọc theo nhân viên').selectOption('emp1');
  await expect(page.getByRole('row', { name: /Nguyễn Hà Linh/ }).first()).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Xuất Excel' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('worksync-bang-cong.xlsx');
  const bytes = await page.evaluate(async () => {
    const output = Reflect.get(window, 'worksyncWorkbookProbe') as Blob;
    return Array.from(new Uint8Array(await output.arrayBuffer()));
  });
  const xml = strFromU8(unzipSync(new Uint8Array(bytes))['xl/worksheets/sheet1.xml']);
  expect(xml).toContain('Nguyễn Hà Linh');
  expect(xml).not.toContain('Lê Anh Tuấn');
  const expectedSandboxCancel = process.platform === 'win32' && browserName === 'chromium'
    && process.env.WS_ALLOW_BLOCKED_CHROMIUM_DOWNLOAD === '1';
  const failure = await download.failure();
  expect(expectedSandboxCancel ? [null, 'canceled'] : [null]).toContain(failure);
});

