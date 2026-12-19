import type { NotificationSettings, NotificationTemplate } from '../../../packages/shared/notifications';
import { UIError, type Call } from './client';

import { taskBadge } from './notification-effects';

const installationKey = 'ws:notification-installation';

function installationId(create = false) {
  try {
    const prior = localStorage.getItem(installationKey);
    if (prior || !create) return prior;
    const id = crypto.randomUUID();
    localStorage.setItem(installationKey, id);
    return id;
  } catch { return null; }
}
export function pushSupported() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
export async function browserRegistration() {
  return pushSupported() ? navigator.serviceWorker.getRegistration('/') : undefined;
}
function vapidBytes(key: string) {
  const value = key.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(value.padEnd(Math.ceil(value.length / 4) * 4, '=')), char => char.charCodeAt(0));
}
export async function pushMatches(settings: NotificationSettings, sub?: PushSubscription | null) {
  const id = installationId();
  if (!id || !sub || !settings.subscriptionDigest || (sub.expirationTime && sub.expirationTime <= Date.now())) return false;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id + '|' + sub.endpoint));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('') === settings.subscriptionDigest;
}

let generation = 0;
export async function syncBrowserPush(call: Call, uid: string, settings: NotificationSettings) {
  if (!settings.preferences.enabled || !settings.publicKey || !pushSupported() || Notification.permission !== 'granted') return;
  const current = generation;
  const registration = await browserRegistration();
  if (!registration?.active || await pushMatches(settings, await registration.pushManager.getSubscription())) return;
  if (current === generation) await enableBrowserPush(call, registration, settings.publicKey, uid);
}

export async function enableBrowserPush(call: Call, registration: ServiceWorkerRegistration | undefined, publicKey: string | null, syncFor?: string) {
  const current = generation;
  if (!pushSupported()) throw new UIError('Trình duyệt này chưa hỗ trợ Web Push.');
  if (!publicKey) throw new UIError('Máy chủ chưa cấu hình Web Push.');
  if (!registration?.active) throw new UIError('PWA đang khởi động. Hãy tải lại rồi thử lại.');
  const installation = installationId(true);
  if (!installation) throw new UIError('Hãy cho phép trang lưu dữ liệu trên thiết bị.');
  if (syncFor && Notification.permission !== 'granted') return;
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') throw new UIError('Thiết bị chưa cấp quyền thông báo.');
  let subscription: PushSubscription;
  try {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidBytes(publicKey) });
  } catch (error) {
    if (!syncFor && error instanceof DOMException && error.name === 'InvalidStateError') {
      const previous = await registration.pushManager.getSubscription();
      if (previous && await previous.unsubscribe()) {
        throw new UIError('Đã gỡ đăng ký cũ. Bấm lại để đăng ký thiết bị bằng cấu hình mới.');
      }
    }
    throw new UIError('Chưa đăng ký được thông báo. Kiểm tra quyền trong cài đặt thiết bị rồi thử lại.');
  }
  if (current !== generation) return;
  const { endpoint, keys, expirationTime } = subscription.toJSON();
  await call('/notifications/subscription', 'PUT', { installation, syncFor, subscription: { endpoint, keys, expirationTime: expirationTime ?? null } });
}
export async function disableBrowserPush(call: Call) {
  generation++;
  const installation = installationId();
  const local = browserRegistration().then(async registration => {
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) await subscription.unsubscribe();
  });
  await Promise.all([local, installation ? call('/notifications/subscription', 'DELETE', { installation }) : undefined]);
}
export async function disconnectBrowserPush(call: Call) {
  void taskBadge(false);
  if (!installationId()) return;
  let timeout = 0;
  try {
    await Promise.race([
      disableBrowserPush(call).catch(() => {}),
      new Promise<void>(resolve => { timeout = window.setTimeout(resolve, 3000); }),
    ]);
  } finally { window.clearTimeout(timeout); }
}
export async function sendBrowserTest(call: Call, content?: Pick<NotificationTemplate, 'title' | 'message'>) {
  const installation = installationId();
  if (!installation) throw new UIError('Hãy bật quyền thông báo trên thiết bị này trước.');
  await call('/notifications/test', 'POST', { installation, content: content && { title: content.title, message: content.message } });
}
