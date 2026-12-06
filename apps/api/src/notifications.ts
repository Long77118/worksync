import type { Assignment, Attendance, User } from '../../../packages/types';
import { MINUTE, workDate } from '../../../packages/shared/attendance';
import {
  builtInTemplates, completedWorkDate, defaultNotificationConfig, defaultNotificationPreferences, reminderRules,
  type NotificationConfig, type NotificationGroup, type NotificationLog, type NotificationPreferences,
  type NotificationTemplate, type ReminderRule,
} from '../../../packages/shared/notifications';
import type { Device, Env } from './models';
import { digest } from './crypto';
import { iso } from './http';
import { between, lt, type Database, type Reader, type Transaction } from './store';
import { notificationSubscriptionPath, sendWebPush, webPushKey, type PushResult, type StoredSubscription } from './notification-push';
import { leaveApproved, leavePath, type LeaveStatus } from './approved-leave';

export const notificationConfigPath = 'notificationConfig/main';
export const notificationPreferencePath = (uid: string) => 'notificationPreferences/' + uid;
export const notificationTemplatePath = (id: string) => 'notificationTemplates/' + id;
const attendancePath = (id: string) => 'attendance/' + id;
const assignmentPath = (id: string) => 'shiftAssignments/' + id;
const userPath = (uid: string) => 'users/' + uid;
const devicePath = (id: string) => 'devices/' + id;
const historyPath = (uid: string) => 'notificationHistory/' + uid;
const jobPath = (id: string) => 'notificationJobs/' + id;
const retryWindow = 4 * MINUTE;
const unresolvedWindow = 2 * MINUTE;
const week = 7 * 24 * 60 * MINUTE;
const maxSends = 24;
type TemplateOverride = NotificationTemplate | { id: string; removed: true };
type Usage = { content: string; at: string };
interface Candidate {
  id: string; assignmentId: string; userId: string; date: string;
  ruleId: ReminderRule['id']; anchor: string; dueAt: string;
}
interface Job extends Candidate {
  state: 'sending' | 'retry' | 'done'; attempt: number; nextAt?: string; template: NotificationTemplate;
}
interface Completed { template: NotificationTemplate }
interface Delivery { job: Job; subscription: StoredSubscription; subscriptionPath: string; ttl: number }
type DeliveryResult = PushResult & { skipped?: boolean };
const timestamp = (ms: number) => new Date(ms).toISOString();
const dueTime = (anchor: string, rule: ReminderRule, config: NotificationConfig) =>
  Date.parse(anchor) + rule.direction * config.offsets[rule.id] * MINUTE;
const active = (user: User | null): user is User =>
  Boolean(user?.enabled && user.role === 'employee' && !user.provisioning && !user.deletionRequestedAt && !user.deletedAt);

export async function notificationConfig(db: Reader) {
  return await db.get<NotificationConfig>(notificationConfigPath) ?? defaultNotificationConfig;
}
export async function notificationPreferences(db: Reader, uid: string): Promise<NotificationPreferences> {
  return { ...defaultNotificationPreferences, ...await db.get<NotificationPreferences>(notificationPreferencePath(uid)) };
}
export async function notificationTemplates(db: Reader) {
  const overrides = await db.query<TemplateOverride>('notificationTemplates');
  const templates = new Map(builtInTemplates.map(row => [row.id, row]));
  for (const row of overrides) {
    if ('removed' in row) templates.delete(row.id);
    else templates.set(row.id, row);
  }
  return [...templates.values()];
}

const contentKey = (row: NotificationTemplate) => row.title.trim().toLowerCase() + '\n' + row.message.trim().toLowerCase();
export function chooseNotification(
  templates: NotificationTemplate[], group: NotificationGroup, tone: NotificationPreferences['tone'], history: Usage[], now: string,
) {
  const recent = history.filter(row => Date.parse(row.at) > Date.parse(now) - week);
  const last = new Map(recent.map(row => [row.content, row.at]));
  const eligible = templates.filter(row => row.group === group && row.tone === tone);
  const template = eligible.find(row => !last.has(contentKey(row)))
    ?? eligible.sort((a, b) => (last.get(contentKey(a)) ?? '').localeCompare(last.get(contentKey(b)) ?? ''))[0];
  if (!template) return null;
  const content = contentKey(template);
  return { template, recent: [...recent.filter(row => row.content !== content), { content, at: now }].slice(-150) };
}
export function reminderStillApplies(rule: ReminderRule, shift: Assignment, row: Attendance | null, now: string) {
  if (shift.flex?.action === 'in' && rule.field === 'startsAt' || shift.flex?.action === 'out' && rule.field === 'endsAt') return false;
  if (rule.group === 'before-in') return now < shift.startsAt && !row?.checkIn;
  if (rule.group === 'missed-in') return now < shift.endsAt && !row?.checkIn;
  if (rule.group === 'before-out') return now < shift.endsAt && Boolean(row?.checkIn && !row.checkOut);
  return Boolean(row?.checkIn && !row.checkOut);
}

async function readDocuments(db: Reader, paths: string[]) {
  const unique = [...new Set(paths)];
  const entries = await db.getMany<unknown>(unique);
  const documents = new Map(unique.map((path, i) => [path, entries[i]]));
  return <T>(path: string) => (documents.get(path) ?? null) as T | null;
}

async function dueCandidates(db: Reader, policy: NotificationConfig, now: string) {
  const end = Date.parse(now);
  const due = await Promise.all(reminderRules.map(async rule => {
    const offset = rule.direction * policy.offsets[rule.id] * MINUTE;
    const shifts = await db.query<Assignment>('shiftAssignments', {
      filters: between(rule.field, timestamp(end - offset - retryWindow), timestamp(end - offset)),
      order: { field: rule.field },
    });
    return Promise.all(shifts.map(async shift => {
      const anchor = shift[rule.field];
      const id = await digest([shift.id, rule.id, anchor].join('|'));
      return { id, assignmentId: shift.id, userId: shift.userId, date: shift.date, ruleId: rule.id,
        anchor, dueAt: timestamp(dueTime(anchor, rule, policy)) };
    }));
  }));
  return due.flat().sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

function recordPush(tx: Transaction, log: NotificationLog) {
  tx.set('notificationLogs/' + log.id, log, true);
}
function writeJobLog(tx: Transaction, job: Job, now: string, outcome: NotificationLog['outcome'], detail: string) {
  recordPush(tx, { id: job.id + '~' + job.attempt, userId: job.userId, at: now, title: job.template.title,
    kind: 'reminder', attempt: job.attempt, outcome, detail });
}

async function claimDeliveries(db: Database, candidates: Candidate[], templates: NotificationTemplate[], now: string) {
  const epoch = Date.parse(now);
  const today = workDate(now);
  return db.transaction(async tx => {
    const docs = await readDocuments(tx, [notificationConfigPath, ...candidates.flatMap(c => [
      jobPath(c.id), userPath(c.userId), notificationPreferencePath(c.userId), assignmentPath(c.assignmentId),
      attendancePath(c.assignmentId), leavePath(c.userId, c.date), leavePath(c.userId, today), historyPath(c.userId),
    ])]);
    const config = docs<NotificationConfig>(notificationConfigPath) ?? defaultNotificationConfig;
    const pending = candidates.filter(c => {
      const job = docs<Job>(jobPath(c.id));
      return !job || (job.nextAt && job.nextAt <= now);
    });
    const devices = await readDocuments(tx, pending.flatMap(c => {
      const device = docs<User>(userPath(c.userId))?.activeDeviceId;
      return device ? [devicePath(device), notificationSubscriptionPath(c.userId, device)] : [];
    }));
    const histories = new Map<string, Usage[]>();
    const deliveries: Delivery[] = [];
    for (const candidate of pending) {
      const previous = docs<Job>(jobPath(candidate.id));
      if (previous?.state === 'sending') {
        tx.set(jobPath(previous.id), { ...previous, state: 'done', nextAt: undefined });
        writeJobLog(tx, previous, now, 'failed', 'delivery_unconfirmed');
        continue;
      }
      if (deliveries.length >= maxSends) continue;
      const rule = reminderRules.find(row => row.id === candidate.ruleId);
      const shift = docs<Assignment>(assignmentPath(candidate.assignmentId));
      const user = docs<User>(userPath(candidate.userId));
      const prefs = docs<NotificationPreferences>(notificationPreferencePath(candidate.userId));
      const key = user?.activeDeviceId ? notificationSubscriptionPath(user.id, user.activeDeviceId) : '';
      const subscription = devices<StoredSubscription>(key);
      const device = user?.activeDeviceId ? devices<Device>(devicePath(user.activeDeviceId)) : null;
      const scheduledAt = rule ? dueTime(candidate.anchor, rule, config) : 0;
      if (!config.enabled || !rule || !shift || shift.userId !== candidate.userId || shift[rule.field] !== candidate.anchor
        || !active(user) || !prefs?.enabled || !subscription || subscription.userId !== user.id || device?.state !== 'active' || device.userId !== user.id
        || leaveApproved(docs<LeaveStatus>(leavePath(user.id, candidate.date))) || leaveApproved(docs<LeaveStatus>(leavePath(user.id, today)))
        || scheduledAt > epoch || scheduledAt + retryWindow <= epoch
        || !reminderStillApplies(rule, shift, docs<Attendance>(attendancePath(shift.id)), now)) {
        if (previous) tx.set(jobPath(previous.id), { ...previous, state: 'done', nextAt: undefined });
        continue;
      }
      const history = histories.get(user.id) ?? docs<{ recent: Usage[] }>(historyPath(user.id))?.recent ?? [];
      const chosen = previous ? null : chooseNotification(templates, rule.group, prefs.tone, history, now);
      const template = previous?.template ?? chosen?.template;
      if (!template) continue;
      if (chosen) histories.set(user.id, chosen.recent);
      const job: Job = { ...candidate, dueAt: timestamp(scheduledAt), state: 'sending', nextAt: timestamp(epoch + unresolvedWindow),
        template, attempt: (previous?.attempt ?? 0) + 1 };
      tx.set(jobPath(job.id), job, !previous);
      deliveries.push({ job, subscription, subscriptionPath: key, ttl: Math.ceil((scheduledAt + retryWindow - epoch) / 1000) });
    }
    for (const [uid, recent] of histories) tx.set(historyPath(uid), { id: uid, recent, updatedAt: now });
    return deliveries;
  });
}

async function finishDeliveries(db: Database, attempts: { delivery: Delivery; result: DeliveryResult }[], now: string) {
  if (!attempts.length) return;
  await db.transaction(async tx => {
    const docs = await readDocuments(tx, attempts.flatMap(({ delivery: d, result }) =>
      result.expired ? [jobPath(d.job.id), d.subscriptionPath] : [jobPath(d.job.id)]));
    for (const { delivery, result } of attempts) {
      const { job, subscriptionPath: path, subscription } = delivery;
      const live = docs<Job>(jobPath(job.id));
      if (live?.state !== 'sending' || live.attempt !== job.attempt) continue;
      const saved = docs<StoredSubscription>(path);
      if (result.expired && saved?.savedAt === subscription.savedAt && saved.endpoint === subscription.endpoint) tx.delete(path);
      const retryAt = Date.parse(now) + (result.retryAfter ?? 0) * 1000;
      const retry = !result.accepted && result.retryAfter !== undefined && job.attempt < 3 && retryAt < Date.parse(job.dueAt) + retryWindow;
      tx.set(jobPath(job.id), { ...job, state: retry ? 'retry' : 'done', nextAt: retry ? timestamp(retryAt) : undefined });
      if (!result.skipped) writeJobLog(tx, job, now, result.accepted ? 'accepted' : retry ? 'retry' : 'failed', result.detail);
    }
  });
}

async function eligibleToSend(db: Reader, deliveries: Delivery[], now: string) {
  const today = workDate(now);
  const docs = await readDocuments(db, [notificationConfigPath, ...deliveries.flatMap(({ job, subscriptionPath: path }) => [
    assignmentPath(job.assignmentId), attendancePath(job.assignmentId), userPath(job.userId), path,
    notificationPreferencePath(job.userId), leavePath(job.userId, job.date), leavePath(job.userId, today),
  ])]);
  const config = docs<NotificationConfig>(notificationConfigPath) ?? defaultNotificationConfig;
  return deliveries.map(({ job, subscription, subscriptionPath: path }) => {
    const rule = reminderRules.find(row => row.id === job.ruleId);
    const shift = docs<Assignment>(assignmentPath(job.assignmentId));
    const row = docs<Attendance>(attendancePath(job.assignmentId));
    const user = docs<User>(userPath(job.userId));
    const saved = docs<StoredSubscription>(path);
    return Boolean(config.enabled && rule && shift?.[rule.field] === job.anchor && shift.userId === job.userId
      && active(user) && user.activeDeviceId && notificationSubscriptionPath(user.id, user.activeDeviceId) === path
      && saved?.endpoint === subscription.endpoint && saved.savedAt === subscription.savedAt
      && docs<NotificationPreferences>(notificationPreferencePath(user.id))?.enabled
      && !leaveApproved(docs<LeaveStatus>(leavePath(user.id, job.date))) && !leaveApproved(docs<LeaveStatus>(leavePath(user.id, today)))
      && dueTime(job.anchor, rule, config) === Date.parse(job.dueAt) && reminderStillApplies(rule, shift, row, now));
  });
}

export async function runNotifications(db: Database, env: Env, now = iso(), send = sendWebPush, clock = iso) {
  if (!webPushKey(env)) return;
  const config = await notificationConfig(db);
  const [retries, due] = await Promise.all([
    db.query<Job>('notificationJobs', { filters: [{ field: 'nextAt', op: 'LESS_THAN_OR_EQUAL', value: now }],
      order: { field: 'nextAt' }, limit: 100 }),
    config.enabled ? dueCandidates(db, config, now) : [],
  ]);
  const candidates = [...new Map([...retries, ...due].map(row => [row.id, row])).values()];
  if (!candidates.length) return;
  const templates = config.enabled ? await notificationTemplates(db) : [];
  const deliveries = await claimDeliveries(db, candidates, templates, clock());
  const attempts: { delivery: Delivery; result: DeliveryResult }[] = [];
  for (let i = 0; i < deliveries.length; i += 4) {
    const batch = deliveries.slice(i, i + 4);
    const eligible = await eligibleToSend(db, batch, clock());
    attempts.push(...await Promise.all(batch.map(async (delivery, index) => {
      const { job, subscription } = delivery;
      if (!eligible[index]) return { delivery, result: { accepted: false, skipped: true, detail: 'no_longer_eligible' } };
      const ttl = Math.min(delivery.ttl, Math.ceil((Date.parse(job.dueAt) + retryWindow - Date.parse(clock())) / 1000));
      const result = ttl > 0 ? await send(env, subscription, { title: job.template.title, message: job.template.message, tag: job.id }, ttl)
        : { accepted: false, detail: 'stale' };
      return { delivery, result };
    })));
  }
  await finishDeliveries(db, attempts, clock());
}

export async function completedNotification(db: Database, uid: string, assignments: Assignment[], records: Attendance[], now: string) {
  const day = completedWorkDate(assignments, records, now);
  if (!day) return null;
  const id = 'completed~' + uid + '~' + day;
  return db.transaction(async tx => {
    const docs = await readDocuments(tx, [notificationConfigPath, jobPath(id), notificationPreferencePath(uid),
      leavePath(uid, day), leavePath(uid, workDate(now)), historyPath(uid)]);
    const config = docs<NotificationConfig>(notificationConfigPath) ?? defaultNotificationConfig;
    const prefs = { ...defaultNotificationPreferences, ...docs<NotificationPreferences>(notificationPreferencePath(uid)) };
    if (!config.enabled || !prefs.inApp || leaveApproved(docs<LeaveStatus>(leavePath(uid, day)))
      || leaveApproved(docs<LeaveStatus>(leavePath(uid, workDate(now))))) return null;
    const existing = docs<Completed>(jobPath(id));
    if (existing?.template.tone === prefs.tone) return { template: existing.template, date: day };
    const history = docs<{ recent: Usage[] }>(historyPath(uid))?.recent ?? [];
    const chosen = chooseNotification(await notificationTemplates(tx), 'completed', prefs.tone, history, now);
    if (!chosen) return null;
    tx.set(jobPath(id), { id, template: chosen.template, at: now }, !existing);
    tx.set(historyPath(uid), { id: uid, recent: chosen.recent, updatedAt: now });
    return { template: chosen.template, date: day };
  });
}

export async function cleanupNotifications(db: Database, now = iso(), maxBatches = 4) {
  const cutoff = (days: number) => timestamp(Date.parse(now) - days * 24 * 60 * MINUTE);
  for (const [collection, field, before] of [
    ['notificationJobs', 'dueAt', cutoff(14)], ['notificationJobs', 'at', cutoff(14)],
    ['notificationHistory', 'updatedAt', cutoff(14)], ['notificationLogs', 'at', cutoff(90)],
  ]) {
    for (let batch = 0; batch < maxBatches; batch++) {
      const rows = await db.query<{ id: string }>(collection, {
        filters: [lt(field, before)], order: { field }, limit: 100,
      });
      if (!rows.length) break;
      const paths = rows.map(row => collection + '/' + row.id);
      await db.transaction(async tx => {
        const docs = await readDocuments(tx, paths);
        for (const path of paths) {
          const record = docs<Record<string, string>>(path);
          if (record?.[field] && record[field] < before) tx.delete(path);
        }
      });
      if (rows.length < 100) break;
    }
  }
}

export async function testNotification(db: Database, env: Env, path: string, subscription: StoredSubscription, template: Pick<NotificationTemplate, 'title' | 'message'>) {
  const id = crypto.randomUUID();
  const result = await sendWebPush(env, subscription, { ...template, tag: id }, 60);
  const at = iso();
  await db.transaction(async tx => {
    const saved = result.expired ? await tx.get<StoredSubscription>(path) : null;
    if (saved?.savedAt === subscription.savedAt && saved.endpoint === subscription.endpoint) tx.delete(path);
    recordPush(tx, { id, userId: subscription.userId, at, title: template.title, kind: 'test', attempt: 1,
      outcome: result.accepted ? 'accepted' : 'failed', detail: result.detail });
  });
  return result;
}
