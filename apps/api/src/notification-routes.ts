import { Hono } from 'hono';
import { z } from 'zod';
import { inbox, readInbox } from './inbox';
import { id } from '../../../packages/validation';
import { notificationConfigForm, notificationContentForm, notificationPreferencesForm, notificationTemplateForm } from '../../../packages/validation/notifications';
import { builtInTemplates, type NotificationLog } from '../../../packages/shared/notifications';
import { digest } from './crypto';
import { approved, proof } from './device';
import { AppError, body, conflict, iso, must } from './http';
import type { Actor } from './identity';
import type { Env } from './models';
import { audit, currentActor, workState } from './records';
import type { Database } from './store';
import {
  completedNotification, notificationConfig, notificationConfigPath, notificationPreferencePath, notificationPreferences,
  notificationTemplatePath, notificationTemplates, testNotification,
} from './notifications';
import { notificationInstall, notificationSubscriptionPath, pushSubscriptionForm, webPushKey, type StoredSubscription } from './notification-push';

const testForm = notificationInstall.extend({ content: notificationContentForm.optional() });
const testContent = { title: 'Thông báo thử WorkSync', message: 'Bạn đã nhận được thông báo trên thiết bị này.' };

type Api = { Bindings: Env; Variables: { db: Database; actor: Actor; ip: string | null } };
export const notificationRoutes = new Hono<Api>();

notificationRoutes.get('/notifications/settings', async c => {
  const { db, actor } = c.var;
  const [preferences, config] = await Promise.all([notificationPreferences(db, actor.user.id), notificationConfig(db)]);
  let subscriptionDigest: string | null = null;
  if (actor.user.role === 'employee' && preferences.enabled && actor.user.activeDeviceId) {
    const binding = await proof(c.env, c.req.raw.headers);
    if (binding?.deviceId === actor.user.activeDeviceId) {
      const device = await approved(db, actor.user, binding);
      const row = await db.get<StoredSubscription>(notificationSubscriptionPath(actor.user.id, device.id));
      if (row?.userId === actor.user.id && (!row.expirationTime || row.expirationTime > Date.now())) {
        subscriptionDigest = await digest(row.installation + '|' + row.endpoint);
      }
    }
  }
  return c.json({ preferences, config, subscriptionDigest, publicKey: webPushKey(c.env) });
});
notificationRoutes.put('/notifications/preferences', async c => {
  const input = await body(c, notificationPreferencesForm);
  const { db, actor } = c.var;
  await db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    tx.set(notificationPreferencePath(user.id), input);
  });
  return c.json(input);
});
notificationRoutes.put('/notifications/subscription', async c => {
  const input = await body(c, pushSubscriptionForm);
  if (!webPushKey(c.env)) throw new AppError(503, 'PUSH_CONFIG', 'Máy chủ chưa cấu hình Web Push.');
  const binding = await proof(c.env, c.req.raw.headers);
  const { db, actor } = c.var;
  await db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    if (input.syncFor && (user.role !== 'employee' || user.id !== input.syncFor || !(await notificationPreferences(tx, user.id)).enabled)) {
      throw conflict('Trạng thái nhận thông báo đã thay đổi.');
    }
    const key = user.role === 'admin' ? input.installation : (await approved(tx, user, binding)).id;
    const row: StoredSubscription = { ...input.subscription, userId: user.id, installation: input.installation, savedAt: iso() };
    tx.set(notificationSubscriptionPath(user.id, key), row);
  });
  return c.json({ ok: true });
});
notificationRoutes.delete('/notifications/subscription', async c => {
  const { installation } = await body(c, notificationInstall);
  const { db, actor } = c.var;
  await db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    const key = user.role === 'admin' ? installation : user.activeDeviceId;
    if (!key) return;
    const path = notificationSubscriptionPath(user.id, key);
    const subscription = await tx.get<StoredSubscription>(path);
    if (subscription?.installation === installation) tx.delete(path);
  });
  return c.json({ ok: true });
});
notificationRoutes.post('/notifications/test', async c => {
  const { installation, content } = await body(c, testForm);
  const { db, actor } = c.var;
  const user = await currentActor(db, actor);
  if (content && user.role !== 'admin') throw conflict('Nhân viên chỉ có thể gửi mẫu thử mặc định đến thiết bị hiện tại.');
  if (!webPushKey(c.env)) throw new AppError(503, 'PUSH_CONFIG', 'Máy chủ chưa cấu hình Web Push.');
  const key = user.role === 'admin' ? installation : (await approved(db, user, await proof(c.env, c.req.raw.headers))).id;
  const path = notificationSubscriptionPath(user.id, key);
  const subscription = await db.get<StoredSubscription>(path);
  if (subscription?.installation !== installation || subscription.userId !== user.id) {
    throw conflict('Hãy bật quyền thông báo trên thiết bị hiện tại trước.');
  }
  const result = await testNotification(db, c.env, path, subscription, content ?? testContent, user.role === 'employee');
  if (!result.accepted) throw new AppError(503, 'PUSH_FAILED', result.expired
    ? 'Quyền đăng ký này đã hết hạn. Hãy bật lại thông báo trên thiết bị.' : 'Chưa gửi được thông báo thử. Vui lòng thử lại.');
  return c.json({ ok: true });
});
const readForm = z.union([
  z.object({ id: z.string().regex(/^\d{13}_[0-9a-f-]{36}$/) }).strict(),
  z.object({ through: z.iso.datetime({ precision: 3 }) }).strict(),
]);

notificationRoutes.get('/employee/notifications/inbox', async c => {
  const { db, actor } = c.var;
  await approved(db, actor.user, await proof(c.env, c.req.raw.headers));
  return c.json(await inbox(db, actor.user.id, iso()));
});
notificationRoutes.put('/employee/notifications/read', async c => {
  const { db, actor } = c.var;
  const input = await body(c, readForm);
  const binding = await proof(c.env, c.req.raw.headers);
  await db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    await approved(tx, user, binding);
    await readInbox(tx, user.id, input, iso());
  });
  return c.json({ ok: true });
});

notificationRoutes.get('/employee/notifications/completed', async c => {
  const { db, actor } = c.var;
  const now = iso();
  await approved(db, actor.user, await proof(c.env, c.req.raw.headers));
  const { assignments, records } = await workState(db, actor.user.id, now);
  return c.json(await completedNotification(db, actor.user.id, assignments, records, now));
});

notificationRoutes.get('/admin/notifications', async c => {
  const { db, actor } = c.var;
  await currentActor(db, actor, true);
  const [config, templates, logs] = await Promise.all([
    notificationConfig(db), notificationTemplates(db),
    db.query<NotificationLog>('notificationLogs', { order: { field: 'at', descending: true }, limit: 100 }),
  ]);
  return c.json({ config, templates, logs });
});
notificationRoutes.put('/admin/notifications/config', async c => {
  const config = await body(c, notificationConfigForm);
  const { db, actor } = c.var;
  await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    tx.set(notificationConfigPath, config);
    audit(tx, actor.user.id, 'notification.config_updated', 'main');
  });
  return c.json(config);
});
notificationRoutes.post('/admin/notifications/templates', async c => {
  const input = await body(c, notificationTemplateForm);
  const { db, actor } = c.var;
  const row = { id: crypto.randomUUID(), ...input };
  await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    if ((await notificationTemplates(tx)).length >= 250) throw conflict('Kho mẫu đã đạt giới hạn 250 nội dung.');
    tx.set(notificationTemplatePath(row.id), row, true);
    audit(tx, actor.user.id, 'notification.template_created', row.id);
  });
  return c.json(row, 201);
});
notificationRoutes.put('/admin/notifications/templates/:id', async c => {
  const input = await body(c, notificationTemplateForm);
  const key = id.safeParse(c.req.param('id'));
  if (!key.success) throw new AppError(400, 'INPUT', 'Mã mẫu không hợp lệ.');
  const { db, actor } = c.var;
  const row = { id: key.data, ...input };
  await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    must((await notificationTemplates(tx)).find(t => t.id === row.id), 'Không tìm thấy mẫu.');
    tx.set(notificationTemplatePath(row.id), row);
    audit(tx, actor.user.id, 'notification.template_updated', row.id);
  });
  return c.json(row);
});
notificationRoutes.delete('/admin/notifications/templates/:id', async c => {
  const key = id.safeParse(c.req.param('id'));
  if (!key.success) throw new AppError(400, 'INPUT', 'Mã mẫu không hợp lệ.');
  const { db, actor } = c.var;
  const target = key.data;
  await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    must((await notificationTemplates(tx)).find(t => t.id === target), 'Không tìm thấy mẫu.');
    if (builtInTemplates.some(t => t.id === target)) tx.set(notificationTemplatePath(target), { id: target, removed: true });
    else tx.delete(notificationTemplatePath(target));
    audit(tx, actor.user.id, 'notification.template_deleted', target);
  });
  return c.json({ ok: true });
});
