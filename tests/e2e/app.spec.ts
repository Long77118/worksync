import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

test('quản trị: chỉnh lịch nhắc, xem trước, thử gửi và xóa mẫu', async ({ page }) => {
  await page.goto('/#notifications');
  await page.getByRole('button', { name: 'Chỉnh lịch nhắc' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('spinbutton', { name: 'Trước giờ vào ca (phút)' }).fill('12');
  await dialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await expect(page.getByText('12 phút', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Thêm mẫu' }).click();
  await dialog.getByLabel('Tiêu đề').fill('Ca mới sắp bắt đầu');
  await dialog.getByLabel('Nội dung').fill('Thử mẫu nhắc chấm công tiếng Việt.');
  await dialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await page.getByRole('button', { name: 'Xem trước Ca mới sắp bắt đầu', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Xem trước thông báo' })).toContainText('Thử mẫu nhắc chấm công tiếng Việt.');
  await page.getByRole('button', { name: 'Gửi thông báo thử' }).click();
  await expect(page.getByRole('row', { name: /Ca mới sắp bắt đầu.*Dịch vụ đã nhận/ })).toBeVisible();
  await page.getByRole('button', { name: 'Xóa mẫu Ca mới sắp bắt đầu', exact: true }).click();
  await dialog.getByRole('button', { name: 'Xóa mẫu', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Xem trước Ca mới sắp bắt đầu', exact: true })).toHaveCount(0);
});

test('nhân viên: lưu tùy chọn thông báo trong hồ sơ', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await page.getByRole('button', { name: 'Hồ sơ', exact: true }).click();
  const push = page.getByRole('checkbox', { name: 'Nhắc chấm công bằng push' });
  await expect(push).not.toBeChecked();
  await push.check();
  await expect(push).toBeChecked();
  const tone = page.getByRole('combobox', { name: 'Phong cách thông báo' });
  await tone.selectOption('serious');
  await expect(tone).toHaveValue('serious');
  await page.getByRole('button', { name: 'Kiểm tra quyền' }).click();
  await expect(page.getByText('Quyền trên thiết bị · Bản demo')).toBeVisible();
});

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
  await expect(page.getByRole('status').filter({ hasText: 'Đã duyệt yêu cầu.' })).toBeVisible();
  await page.getByRole('button', { name: 'Tất cả', exact: true }).click();
  await expect(row.getByText('Đã duyệt')).toBeVisible();
});
test('nhân viên: xem ca, xác nhận ra ca và kiểm tra lịch sử', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await expect(page.getByRole('heading', { name: 'Xin chào, Linh!' })).toBeVisible();
  await page.getByRole('button', { name: 'Chấm công ra ca' }).click();
  await expect(page.getByRole('status', { name: 'Lượt chấm gần nhất' })).toContainText('Đã ra ca lúc');
  await page.getByRole('button', { name: 'Lịch sử', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Lịch sử chấm công' })).toBeVisible();
  await expect(page.getByText('Ngày đi làm')).toBeVisible();
  await page.getByRole('button', { name: 'Tháng trước' }).click();
  await expect(page.getByRole('heading', { name: 'Tháng 10/2026' })).toBeVisible();
});
test('quản trị: chọn thứ tự ca 2 và 3 cho cùng một nhân viên', async ({ page }) => {
  await page.goto('/#shifts');
  await expect(page.getByRole('heading', { name: 'Ca làm việc', exact: true })).toBeVisible();
  const afternoon = page.getByRole('row', { name: /Nguyễn Hà Linh.*Ca 2 · Ca chiều/ });
  await afternoon.getByRole('button', { name: 'Gỡ ca' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Gỡ ca' }).click();
  await expect(afternoon).toHaveCount(0);
  for (const [slot, template] of [['2', 'afternoon'], ['3', 'overnight']]) {
    await page.getByRole('button', { name: 'Phân ca', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox', { name: 'Nhân viên', exact: true }).selectOption('emp1');
    await dialog.getByRole('combobox', { name: 'Thứ tự ca', exact: true }).selectOption(slot);
    await dialog.getByRole('combobox', { name: 'Mẫu ca', exact: true }).selectOption(template);
    await dialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(afternoon).toBeVisible();
  await expect(page.getByRole('row', { name: /Nguyễn Hà Linh.*Ca 3 · Ca đêm/ })).toBeVisible();
});
test('quản trị: tạo, đặt lại mật khẩu và xóa tài khoản số điện thoại', async ({ page }) => {
  await page.goto('/#employees');
  await page.getByRole('button', { name: 'Thêm nhân viên' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Họ và tên').fill('Nhân viên điện thoại');
  await dialog.getByLabel('Bộ phận').fill('Vận hành');
  await dialog.getByLabel('Số điện thoại').fill('+1 202 555 0199');
  const password = dialog.getByLabel('Mật khẩu ban đầu');
  await expect(password).toHaveAttribute('minlength', '7');
  await password.fill('abcdefg');
  await dialog.getByRole('button', { name: 'Tạo tài khoản' }).click();
  await expect(dialog).toBeHidden();
  const employee = page.getByRole('row', { name: /Nhân viên điện thoại.*\+12025550199/ });
  await employee.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
  await dialog.getByLabel('Mật khẩu mới', { exact: true }).fill('Mật khẩu tạm 123');
  const confirmation = dialog.getByLabel('Nhập lại mật khẩu mới', { exact: true });
  await confirmation.fill('Không khớp 123');
  await dialog.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Hai mật khẩu chưa khớp.');
  await confirmation.fill('Mật khẩu tạm 123');
  await dialog.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Đã đặt lại mật khẩu cho Nhân viên điện thoại.', { exact: true })).toBeVisible();
  const remove = employee.getByRole('button', { name: 'Xóa nhân viên Nhân viên điện thoại' });
  await remove.click();
  await dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
  await expect(employee).toBeVisible();
  await remove.click();
  await dialog.getByRole('button', { name: 'Xóa nhân viên', exact: true }).click();
  await expect(employee).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Danh sách nhân viên' })).toBeVisible();
  await expect(employee).toHaveCount(0);
});
test('quản trị: xóa mẫu ca và giữ lịch đã phân', async ({ page }) => {
  await page.goto('/#shifts');
  const remove = page.getByRole('button', { name: 'Xóa mẫu ca Ca hành chính' });
  await remove.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Xóa mẫu ca', exact: true }).click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole('row', { name: /Lê Anh Tuấn.*Ca 1 · Ca hành chính/ })).toBeVisible();
});
test('quản trị: xóa mạng và xem nhật ký', async ({ page }) => {
  await page.goto('/#networks');
  const remove = page.getByRole('button', { name: 'Xóa mạng Văn phòng chính' });
  await remove.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Xóa mạng', exact: true }).click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByText('Đã xóa Văn phòng chính (203.0.113.24/32).')).toBeVisible();
  await expect(page.getByText('203.0.113.24 · Chưa được cấp quyền')).toBeVisible();
});
test('mạng làm việc: đăng ký IPv6 hiện tại và kiểm tra từ góc nhìn nhân viên', async ({ page }) => {
  await page.goto('/#networks');
  await expect(page.getByText('203.0.113.24 · Văn phòng chính')).toBeVisible();
  await page.getByRole('button', { name: 'Sửa mạng Văn phòng chính' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Lưu thay đổi' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => {
    const key = 'ws:demo:v1';
    const data = JSON.parse(sessionStorage.getItem(key)!);
    data.sourceIp = '2001:db8:51:2:abcd::22';
    sessionStorage.setItem(key, JSON.stringify(data));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Kiểm tra kết nối' }).click();
  await expect(page.getByText('2001:db8:51:2:abcd::22 · Chưa được cấp quyền')).toBeVisible();
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await expect(page.getByText('2001:db8:51:2:abcd::22', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chấm công ra ca' })).toBeDisabled();
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await page.goto('/#networks');
  await page.getByRole('button', { name: 'Đăng ký IP hiện tại' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Dải dự kiến 2001:db8:51:2::/64.', { exact: false })).toBeVisible();
  await dialog.getByLabel('Tên mạng').fill('Wi-Fi IPv6');
  await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect(page.getByText('2001:db8:51:2:abcd::22 · Wi-Fi IPv6')).toBeVisible();
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await expect(page.getByRole('button', { name: 'Chấm công ra ca' })).toBeEnabled();
});
test('nhân viên: xem tổng giờ và chọn điều chỉnh đúng ca trong cùng ngày', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await page.getByRole('button', { name: 'Lịch sử', exact: true }).click();
  await page.getByRole('button', { name: '26/11/2026, đã vào 2 ca' }).click();
  await expect(page.getByText('Tổng giờ đã làm · 12g 0p')).toBeVisible();
  await expect(page.getByRole('article', { name: /Ca 1 · Ca sáng/ })).toBeVisible();
  const afternoon = page.getByRole('article', { name: /Ca 2 · Ca chiều/ });
  await afternoon.getByRole('button', { name: 'Điều chỉnh' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Ca làm việc')).toHaveValue('emp1~2026-11-26~2');
  await dialog.getByRole('textbox', { name: 'Lý do' }).fill('Xin kiểm tra giờ ra ca chiều.');
  await dialog.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(page.getByRole('article', { name: /Ca 2 · Ca chiều/ }).filter({ hasText: 'Xin kiểm tra giờ ra ca chiều.' })).toBeVisible();
});
test('nhân viên: nút chấm công bấm được ngay ở 360 px và giữ biên nhận giữa các ca', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  const punch = page.getByRole('button', { name: 'Chấm công ra ca' });
  await expect(punch).toBeVisible();
  expect(await punch.evaluate(button => {
    const rect = button.getBoundingClientRect();
    const middle = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return Boolean(middle && button.contains(middle) && rect.bottom <= innerHeight);
  })).toBe(true);
  await punch.click();
  await expect(page.getByRole('heading', { name: 'Nghỉ giữa hai ca' })).toBeVisible();
  await expect(page.getByText('Có thể chấm vào từ 12:00.', { exact: false })).toBeVisible();
  const receipt = page.getByRole('status', { name: 'Lượt chấm gần nhất' });
  await expect(receipt).toContainText('Đã ra ca lúc');
  await expect(receipt).toContainText('Ca sáng');
  await page.getByRole('button', { name: 'Lịch sử', exact: true }).click();
  await page.getByRole('button', { name: 'Chấm công', exact: true }).click();
  await expect(receipt).toContainText('Đã ra ca lúc');
});
test('quản trị: menu và hộp thoại điều hướng được bằng bàn phím', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#employees');
  const trigger = page.getByRole('button', { name: 'Mở menu', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Menu quản trị' });
  await expect(drawer.getByRole('button', { name: 'Nhân viên', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(trigger).toBeFocused();
  const add = page.getByRole('button', { name: 'Thêm nhân viên' });
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').getByLabel('Họ và tên')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
});
test('quản trị: bảng công phân trang và chỉ áp dụng một kỳ lọc', async ({ page }) => {
  await page.goto('/#timesheet');
  const table = page.getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(21);
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByText('Trang 2/', { exact: false })).toBeVisible();
  await page.getByLabel('Tháng', { exact: true }).fill('2026-11');
  await page.getByLabel('Ngày', { exact: true }).fill('2026-11-26');
  await expect(page.getByLabel('Tháng', { exact: true })).toHaveValue('');
  await expect(page.getByText('Trang 1/', { exact: false })).toBeVisible();
});
test('quản trị: sửa và xóa giờ trong màn hình Chấm công', async ({ page }) => {
  await page.goto('/#attendance');
  await page.getByLabel('Ngày', { exact: true }).fill('2026-11-26');
  const shift = page.getByRole('row').filter({ hasText: 'Nguyễn Hà Linh' }).filter({ hasText: 'Ca sáng' });
  await shift.getByRole('button', { name: 'Sửa giờ' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Giờ vào ca (giờ Việt Nam)').fill('2026-11-26T08:12');
  await dialog.getByLabel('Lý do').fill('Sửa giờ theo xác nhận.');
  await dialog.getByRole('button', { name: 'Ghi điều chỉnh' }).click();
  await expect(dialog).toBeHidden();
  await expect(shift.getByText('08:12', { exact: true })).toBeVisible();
  await shift.getByRole('button', { name: 'Xóa bản ghi' }).click();
  await dialog.getByRole('button', { name: 'Hủy' }).click();
  await expect(shift.getByText('08:12', { exact: true })).toBeVisible();
  await shift.getByRole('button', { name: 'Xóa bản ghi' }).click();
  await dialog.getByLabel('Lý do').fill('Xóa lượt ghi trùng.');
  await dialog.getByRole('button', { name: 'Xóa bản ghi' }).click();
  await expect(shift.getByRole('button', { name: 'Ghi giờ' })).toBeVisible();
  await expect(shift.getByRole('button', { name: 'Xóa bản ghi' })).toHaveCount(0);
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
  await expect(page.getByText('203.0.113.24', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Kiểm tra lại kết nối' }).click();
  await expect(page.getByText('Mạng chưa xác minh', { exact: true })).toBeVisible();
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
  expect(xml).toContain('Ca 1 · Ca sáng');
  expect(xml).toContain('Ca 2 · Ca chiều');
  expect(xml).toMatch(/<c r="K\d+"><v>720<\/v>/);
  expect(xml).not.toContain('Lê Anh Tuấn');
  const expectedSandboxCancel = process.platform === 'win32' && browserName === 'chromium'
    && process.env.WS_ALLOW_BLOCKED_CHROMIUM_DOWNLOAD === '1';
  const failure = await download.failure();
  expect(expectedSandboxCancel ? [null, 'canceled'] : [null]).toContain(failure);
});

