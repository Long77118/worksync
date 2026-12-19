import { buildPushPayload, type PushSubscription } from '@block65/webcrypto-web-push';
import { z } from 'zod';
import type { Env } from './models';

export const notificationSubscriptionPath = (uid: string, key: string) => 'notificationSubscriptions/' + uid + '~' + key;
export const notificationInstall = z.object({ installation: z.uuid() }).strict();
export function allowedPushEndpoint(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/') return false;
  const host = url.hostname;
  return (host === 'fcm.googleapis.com' && /^\/(fcm\/send|wp)\//.test(url.pathname))
    || host.endsWith('.push.services.mozilla.com') || host === 'web.push.apple.com' || host.endsWith('.push.apple.com')
    || host.endsWith('.notify.windows.com');
}
export const pushSubscriptionForm = notificationInstall.extend({
  syncFor: z.string().min(1).max(128).optional(),
  subscription: z.object({
    endpoint: z.string().max(2048).refine(allowedPushEndpoint),
    expirationTime: z.number().int().positive().nullable(),
    keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }).strict(),
  }).strict(),
});
export interface StoredSubscription extends PushSubscription { userId: string; installation: string; savedAt: string }
export interface PushContent { reminder?: boolean; chime?: boolean; vibration?: boolean; title: string; message: string; tag: string }
export interface PushResult { accepted: boolean; expired?: boolean; retryAfter?: number; detail: string }
export const webPushKey = (env: Env) => env.WEB_PUSH_PUBLIC_KEY && env.WEB_PUSH_PRIVATE_KEY && env.WEB_PUSH_SUBJECT
  ? env.WEB_PUSH_PUBLIC_KEY : null;

export async function sendWebPush(env: Env, subscription: StoredSubscription, content: PushContent, ttl: number): Promise<PushResult> {
  if (!allowedPushEndpoint(subscription.endpoint)) return { accepted: false, expired: true, detail: 'endpoint_invalid' };
  if (subscription.expirationTime && subscription.expirationTime <= Date.now()) {
    return { accepted: false, expired: true, detail: 'subscription_expired' };
  }
  if (!env.WEB_PUSH_PUBLIC_KEY || !env.WEB_PUSH_PRIVATE_KEY || !env.WEB_PUSH_SUBJECT) {
    return { accepted: false, detail: 'vapid_missing' };
  }
  let request;
  try {
    request = await buildPushPayload({ data: JSON.stringify(content), options: { ttl } }, subscription, {
      publicKey: env.WEB_PUSH_PUBLIC_KEY, privateKey: env.WEB_PUSH_PRIVATE_KEY, subject: env.WEB_PUSH_SUBJECT,
    });
  } catch {
    return { accepted: false, detail: 'payload_invalid' };
  }
  try {
    const headers = new Headers(request.headers);
    headers.set('Topic', content.tag.replaceAll('-', '').slice(0, 32));
    const response = await fetch(subscription.endpoint, { ...request, headers, redirect: 'manual', signal: AbortSignal.timeout(8000) });
    await response.body?.cancel().catch(() => {});
    const after = response.headers.get('Retry-After');
    const seconds = after && /^\d+$/.test(after) ? Number(after) : after ? (Date.parse(after) - Date.now()) / 1000 : 0;
    return { accepted: response.ok, expired: response.status === 404 || response.status === 410,
      retryAfter: [429, 502, 503, 504].includes(response.status) ? Math.max(60, seconds || 0) : undefined,
      detail: 'http_' + response.status };
  } catch {
    // An unconfirmed POST may already have reached the push service.
    return { accepted: false, detail: 'delivery_unconfirmed' };
  }
}
