import { createECDH } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { allowedPushEndpoint, sendWebPush } from '../../apps/api/src/notification-push';
import { chooseNotification } from '../../apps/api/src/notifications';
import type { Env } from '../../apps/api/src/models';
import { builtInTemplates, notificationGroups } from '../../packages/shared/notifications';

describe('Kho nội dung thông báo', () => {
  it('có 20 mẫu vui nhộn khác nhau cho từng nhóm và mẫu nghiêm túc', () => {
    for (const group of Object.keys(notificationGroups)) {
      const templates = builtInTemplates.filter(row => row.group === group && row.tone === 'fun');
      expect(new Set(templates.map(row => row.title + row.message)).size).toBeGreaterThanOrEqual(20);
      expect(builtInTemplates.some(row => row.group === group && row.tone === 'serious')).toBe(true);
    }
  });
  it('không lặp nội dung trong bảy ngày khi còn lựa chọn và không đổi phong cách tự động', () => {
    const at = '2026-11-27T03:00:00.000Z';
    const first = chooseNotification(builtInTemplates, 'missed-out', 'serious', [], at);
    const second = chooseNotification(builtInTemplates, 'missed-out', 'serious', first!.recent, '2026-12-03T03:00:00.000Z');
    const later = chooseNotification(builtInTemplates, 'missed-out', 'serious', first!.recent, '2026-12-04T03:00:00.000Z');
    expect(first?.template.tone).toBe('serious');
    expect(second?.template.id).not.toBe(first?.template.id);
    expect(later?.template.id).toBe(first?.template.id);
  });
});

describe('Web Push', () => {
  it('chỉ gửi HTTPS đến điểm nhận của các trình duyệt được hỗ trợ', () => {
    expect(allowedPushEndpoint('https://fcm.googleapis.com/fcm/send/test')).toBe(true);
    expect(allowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/test')).toBe(true);
    expect(allowedPushEndpoint('https://web.push.apple.com/test')).toBe(true);
    expect(allowedPushEndpoint('https://example.notify.windows.com/test')).toBe(true);
    for (const url of ['http://fcm.googleapis.com/fcm/send/a', 'https://fcm.googleapis.com@1.1.1.1/a',
      'https://fcm.googleapis.com.attacker.test/fcm/send/a', 'https://fcm.googleapis.com/other', 'https://web.push.apple.com:1234/a']) {
      expect(allowedPushEndpoint(url)).toBe(false);
    }
  });
  it('mã hóa payload, ký VAPID và nhận biết phản hồi yêu cầu gửi lại', async () => {
    const server = createECDH('prime256v1');
    server.generateKeys();
    const browser = createECDH('prime256v1');
    browser.generateKeys();
    const privateKey = server.getPrivateKey();
    const env = { WEB_PUSH_PUBLIC_KEY: server.getPublicKey().toString('base64url'),
      WEB_PUSH_PRIVATE_KEY: Buffer.concat([Buffer.alloc(32 - privateKey.length), privateKey]).toString('base64url'),
      WEB_PUSH_SUBJECT: 'mailto:developer@example.test' } as Env;
    const http = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '80' } }));
    try {
      const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', expirationTime: null,
        keys: { p256dh: browser.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 13).toString('base64url') },
        userId: 'emp', installation: 'test', savedAt: new Date().toISOString() };
      const result = await sendWebPush(env, subscription, { title: 'Thử', message: 'Đây là thông báo thử.', tag: 'test' }, 60);
      expect(result).toEqual({ accepted: false, detail: 'http_429', expired: false, retryAfter: 80 });
      const [endpoint, request] = http.mock.calls[0];
      expect(endpoint).toBe(subscription.endpoint);
      expect(new Request(String(endpoint), request)).toMatchObject({ method: 'POST', redirect: 'manual' });
      const headers = new Headers(request?.headers);
      expect(headers.get('Content-Encoding')).toBe('aes128gcm');
      expect(headers.get('Authorization')).toMatch(/^vapid /);
      expect(headers.get('Topic')).toBe('test');
    } finally { http.mockRestore(); }
  });
  it.each(['foreground', 'background', 'closed'])('service worker hiển thị và mở màn hình chấm công khi %s', async state => {
    const handlers = new Map<string, (event: object) => void>();
    const route = 'https://work.example.test/#home';
    const focus = vi.fn();
    const navigate = vi.fn(async () => ({ focus }));
    const showNotification = vi.fn(async () => {});
    const openWindow = vi.fn();
    const clients = { openWindow, matchAll: vi.fn(async () => state === 'closed' ? [] : [{ url: 'https://work.example.test/#profile', navigate }]) };
    const context = { URL, self: { addEventListener: (name: string, fn: (event: object) => void) => handlers.set(name, fn),
      registration: { showNotification }, clients, location: { origin: 'https://work.example.test' } } };
    runInNewContext(readFileSync(new URL('../../apps/web/public/notification-sw.js', import.meta.url), 'utf8'), context);
    let pending: Promise<unknown> | undefined;
    const waitUntil = (promise: Promise<unknown>) => { pending = promise; };
    handlers.get('push')?.({ data: { json: () => ({ title: 'Chuẩn bị ca', message: 'Sắp vào ca.', tag: 'test' }) }, waitUntil });
    await pending;
    expect(showNotification).toHaveBeenCalledWith('Chuẩn bị ca', expect.objectContaining({ tag: 'test', data: { worksyncAttendance: true } }));
    const close = vi.fn();
    handlers.get('notificationclick')?.({ notification: { close, data: { worksyncAttendance: true } }, waitUntil });
    await pending;
    expect(close).toHaveBeenCalledTimes(1);
    if (state === 'closed') expect(openWindow).toHaveBeenCalledWith(route);
    else {
      expect(navigate).toHaveBeenCalledWith(route);
      expect(focus).toHaveBeenCalledTimes(1);
    }
  });
});
