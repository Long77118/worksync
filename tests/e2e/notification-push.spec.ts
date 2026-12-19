import { expect, test, type CDPSession, type Page } from '@playwright/test';

test('Chromium hiển thị push khi mở, ở nền và đóng tab WorkSync', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Playwright baseURL is required');
  const origin = new URL(baseURL).origin;
  await context.grantPermissions(['notifications'], { origin });
  const control = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const registration = new Promise<string>(resolve => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', event => {
      const worker = event.registrations.find(row => row.scopeURL === origin + '/' && !row.isDeleted);
      if (worker) resolve(worker.registrationId);
    });
  });
  await cdp.send('ServiceWorker.enable');
  await page.goto(origin);
  expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).active))).toBe(true);
  const registrationId = await registration;
  const title = 'Thông báo thử WorkSync';
  const deliver = (session: CDPSession, tag: string) => session.send('ServiceWorker.deliverPushMessage', {
    origin, registrationId, data: JSON.stringify({ title, message: tag, tag, reminder: true, vibration: true, chime: true }),
  });
  async function expectNotification(tab: Page, tag: string) {
    await tab.waitForFunction(async content => {
      const registration = await navigator.serviceWorker.ready;
      const notifications = await registration.getNotifications({ tag: content.tag });
      return notifications.some(row => row.title === content.title && row.body === content.tag
        && (content.tag !== 'foreground' || row.silent === true));
    }, { title, tag }, { timeout: 8000 });
  }

  await page.bringToFront();
  await page.getByRole('button', { name: 'Chế độ demo' }).click();
  await page.getByRole('button', { name: 'Hồ sơ', exact: true }).click();
  await page.getByRole('checkbox', { name: /Chuông nhẹ/ }).check();
  await page.waitForFunction(() => document.hasFocus());
  await deliver(cdp, 'foreground');
  await expectNotification(page, 'foreground');

  await control.bringToFront();
  await deliver(cdp, 'background');
  await expectNotification(page, 'background');
  await page.close();
  const controlCdp = await context.newCDPSession(control);
  await controlCdp.send('ServiceWorker.enable');
  await deliver(controlCdp, 'closed-tab');
  await control.goto(origin);
  await expectNotification(control, 'closed-tab');
});
