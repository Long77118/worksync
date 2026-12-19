import { afterEach, expect, it, vi } from 'vitest';
import { syncBrowserPush } from '../../apps/web/src/notification-client';
import { digest } from '../../apps/api/src/crypto';

const settings = { preferences: { enabled: true, inApp: true, tone: 'fun' as const }, publicKey: 'AQID' };
const id = 'device-id';
const endpoint = 'https://example.test/push';
afterEach(() => vi.unstubAllGlobals());

function browser(permission: NotificationPermission) {
  const requestPermission = vi.fn();
  const call = vi.fn().mockResolvedValue({ ok: true });
  const subscription = { endpoint, toJSON: () => ({ endpoint, keys: {} }) };
  const subscribe = vi.fn().mockResolvedValue(subscription);
  const registration = { active: true, pushManager: { subscribe, getSubscription: async () => subscription } };
  vi.stubGlobal('window', { isSecureContext: true, PushManager: {}, Notification: {} });
  vi.stubGlobal('Notification', { permission, requestPermission });
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } });
  vi.stubGlobal('localStorage', { getItem: () => id });
  return { requestPermission, call, subscribe };
}

it.each(['denied', 'default'] as const)('không tự xin quyền khi quyền là %s', async permission => {
  const { requestPermission, call, subscribe } = browser(permission);
  await syncBrowserPush(call, 'emp', settings);
  expect(requestPermission).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
});

it('khôi phục đăng ký khi máy chủ thiếu, bỏ qua khi khớp hoặc đã tắt', async () => {
  const { requestPermission, call, subscribe } = browser('granted');
  await syncBrowserPush(call, 'emp', settings);
  expect(call).toHaveBeenCalledWith('/notifications/subscription', 'PUT', expect.objectContaining({ installation: id, syncFor: 'emp' }));
  await syncBrowserPush(call, 'emp', { ...settings, subscriptionDigest: await digest(id + '|' + endpoint) });
  await syncBrowserPush(call, 'emp', { ...settings, preferences: { ...settings.preferences, enabled: false } });
  expect(requestPermission).not.toHaveBeenCalled();
  expect(subscribe).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledOnce();
});
