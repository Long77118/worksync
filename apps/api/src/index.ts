import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import type { Context } from 'hono';
import type { Env } from './models';
import { type Actor, authenticate } from './identity';
import { AppError, body, conflict, denied, iso } from './http';
import { Firestore, eq, type Database } from './store';
import { D1Store } from './d1-store';
import { approved, fingerprintOptions, proof, punch, punchOptions, refreshFingerprint, register, registrationOptions, session } from './device';
import { currentActor, audit, datedWork, workState } from './records';
import { matchNetwork, networkPolicy, sourceIp } from './network';
import {
  addEmployee, assignShift, directAdjust, monthlyTimesheet, networkPage, previewNetworkIp, removeAssignment, removeAttendance, removeEmployee, removeNetwork, removeShift,
  rescheduleAssignment, reviewAdjustment, reviewDevice, revokeDevice,
  saveNetwork, saveSettings, saveShift, securityHistory, snapshot, updateEmployee, updateNetworkIp,
} from './admin';
import { cleanup } from './maintenance';
import { notificationRoutes } from './notification-routes';
import { cleanupNotifications, runNotifications } from './notifications';
import { getRotation, previewRotation, rotationCron, runRotations, saveRotation } from './rotations';
import { employeeLeave, requestLeave, reviewLeave } from './leave';
import { resetEmployeePassword } from './password-reset';
import { requireWorkingDay } from './approved-leave';
import type { Assignment, Attendance, AttendanceRequest } from '../../../packages/types';
import { adjustmentBaseVersion, openFirstShift, requestedTimesFit, validForgotCheckout } from '../../../packages/shared/attendance';
import {
  action, employeeAdjustmentForm, adminAdjustmentForm, assertionFinish, assignmentForm, attendanceDeleteForm, dateRange, decisionForm, employeeForm, employeePasswordReset, employeeUpdate, enrollFinish,
  enrollOptions, id, leaveDecisionForm, leaveForm, networkForm, networkIpUpdate, reason, rescheduleForm, rotationSaveForm, scheduleConfig, settingsForm, shiftForm,
} from '../../../packages/validation';
import { z } from 'zod';

type RequestTiming = { family?: string; deviceIssue?: string; networkAllowed?: boolean; rateScope?: string; databaseReadyMs?: number; authMs?: number; d1Retries: number };
type Api = { Bindings: Env; Variables: { db: Database; actor: Actor; ip: string | null; timing?: RequestTiming } };
type RequestContext = Context<Api>;
const param = (c: RequestContext, name = 'id') => {
  const value = id.safeParse(c.req.param(name));
  if (!value.success) throw new AppError(400, 'INPUT', 'Mã bản ghi không hợp lệ.');
  return value.data;
};
const range = (c: RequestContext) => {
  const value = dateRange.safeParse({ from: c.req.query('from'), to: c.req.query('to') });
  if (!value.success) throw new AppError(400, 'INPUT', 'Khoảng ngày phải hợp lệ và tối đa 101 ngày.');
  return value.data;
};
const binding = (c: RequestContext) => proof(c.env, c.req.raw.headers);
const punchInput = z.object({ action }).strict();
const reasonInput = z.object({ reason }).strict();
const maxBody = 100_000;
const timedRoutes = new Set([
  'GET /health', 'GET /v1/session', 'GET /v1/employee/home', 'GET /v1/admin/snapshot', 'GET /v1/admin/timesheet/month',
  'POST /v1/employee/punch/options', 'POST /v1/employee/punch/finish',
  'POST /v1/device/register/options', 'POST /v1/device/register/finish',
  'POST /v1/device/reverify/options', 'POST /v1/device/reverify/finish',
]);
interface Dependencies {
  database(env: Env, onRetry?: () => void): Database | Promise<Database>;
  authenticate(env: Env, db: Database, token: string): Promise<Actor>;
}
async function database(env: Env, onRetry?: () => void): Promise<Database> {
  if (env.WORKSYNC_DATA_MODE !== 'd1') return new Firestore(env);
  if (!env.WORKSYNC_D1) throw new AppError(503, 'CONFIG', 'Hệ thống chưa được cấu hình.');
  const store = new D1Store(env.WORKSYNC_D1, onRetry);
  await store.ready();
  return store;
}
export function createApp(deps: Dependencies = { database, authenticate }) {
  const app = new Hono<Api>();
  app.use('*', async (c, next) => {
    const route = c.req.method + ' ' + c.req.path;
    if (c.env?.APP_ENV !== 'staging' || !timedRoutes.has(route)) return next();
    const start = Date.now();
    const timing: RequestTiming = { d1Retries: 0 };
    c.set('timing', timing);
    await next();
    const totalMs = Date.now() - start;
    const code = c.error instanceof AppError ? c.error.code : c.error ? 'SERVER' : undefined;
    c.header('Server-Timing', 'app;dur=' + totalMs);
    console.info({ event: 'worksync.request', route, status: c.res.status, code, totalMs, ...timing });
  });
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    c.header('Strict-Transport-Security', 'max-age=31536000');
    await next();
  });
  app.use('/v1/*', async (c, next) => {
    const origin = c.req.header('Origin');
    if (origin !== c.env.WEB_ORIGIN) throw denied('Nguồn gửi yêu cầu không được phép.');
    return cors({
      origin: c.env.WEB_ORIGIN, allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type', 'X-Device-ID', 'X-Device-Proof', 'X-Device-Fingerprint'], maxAge: 600,
    })(c, next);
  });
  app.use('/v1/*', bodyLimit({ maxSize: maxBody, onError: () => {
    throw new AppError(413, 'LIMIT', 'Yêu cầu vượt kích thước cho phép.');
  } }));
  app.use('/v1/*', async (c, next) => {
    const ip = sourceIp(c.req.raw, c.env);
    const timing = c.var.timing;
    if (timing) timing.family = !ip ? 'unknown' : ip.includes(':') ? 'IPv6' : 'IPv4';
    if (c.env.APP_ENV !== 'development' && !ip) throw new AppError(403, 'NETWORK_SOURCE', 'Không xác minh được IP nguồn qua Cloudflare. Vui lòng kiểm tra lại kết nối.');
    const token = /^Bearer ([A-Za-z0-9_.-]{30,10000})$/.exec(c.req.header('Authorization') ?? '')?.[1];
    if (!token) throw new AppError(401, 'SIGN_IN', 'Bạn cần đăng nhập.');
    if (c.env.WORKSYNC_DATA_MODE === 'maintenance') {
      throw new AppError(503, 'MAINTENANCE', 'WorkSync đang chuyển dữ liệu. Vui lòng thử lại sau.');
    }
    if (!(await c.env.API_LIMIT.limit({ key: ip ?? 'local' })).success) {
      if (timing) timing.rateScope = 'ip';
      throw new AppError(429, 'LIMIT', 'Mạng này có quá nhiều yêu cầu. Hãy thử lại sau một phút.');
    }
    let db: Database;
    let actor: Actor;
    const dbStart = Date.now();
    try { db = await deps.database(c.env, timing && (() => { timing.d1Retries++; })); }
    finally { if (timing) timing.databaseReadyMs = Date.now() - dbStart; }
    const authStart = Date.now();
    try { actor = await deps.authenticate(c.env, db, token); }
    finally { if (timing) timing.authMs = Date.now() - authStart; }
    if (!(await c.env.USER_LIMIT.limit({ key: actor.user.id })).success) throw new AppError(429, 'LIMIT', 'Quá nhiều yêu cầu. Vui lòng thử lại sau.');
    c.set('db', db);
    c.set('actor', actor);
    c.set('ip', ip);
    if (c.req.method !== 'GET' && !(await c.env.SENSITIVE_LIMIT.limit({ key: actor.user.id })).success) {
      throw new AppError(429, 'LIMIT', 'Quá nhiều thao tác. Vui lòng thử lại sau.');
    }
    await next();
  });
  app.get('/health', async c => {
    const env = c.env;
    if (env?.APP_ENV === 'development') return c.json({ status: 'ok' });
    const web = URL.parse(env?.WEB_ORIGIN ?? '');
    const api = URL.parse(env?.API_ORIGIN ?? '');
    if (!web || !api || web.protocol !== 'https:' || api.protocol !== 'https:' || web.origin !== env.WEB_ORIGIN
      || api.origin !== env.API_ORIGIN || web.hostname !== env.RP_ID || web.hostname === 'worksync.example.com'
      || api.hostname === 'api.worksync.example.com' || !/^[a-z][a-z\d-]{4,28}[a-z\d]$/.test(env.FIREBASE_PROJECT_ID ?? '')
      || env.FIREBASE_PROJECT_ID === 'replace-project-id' || !env.GOOGLE_SERVICE_EMAIL || !env.GOOGLE_PRIVATE_KEY
      || (env.DEVICE_HMAC_KEY?.length ?? 0) < 32 || !env.API_LIMIT || !env.USER_LIMIT || !env.SENSITIVE_LIMIT) {
      return c.json({ status: 'configuration_required' }, 503);
    }
    const mode = env.WORKSYNC_DATA_MODE ?? 'firestore';
    if (mode === 'd1') {
      if (!env.WORKSYNC_D1) return c.json({ status: 'configuration_required' }, 503);
      try { await new D1Store(env.WORKSYNC_D1).ready(); }
      catch { return c.json({ status: 'database_unavailable' }, 503); }
    }
    return c.json(env.APP_ENV === 'staging' ? { status: 'ok', database: mode } : { status: 'ok' });
  });
  app.get('/v1/session', async c => {
    const { db, actor, ip } = c.var;
    const proof = await binding(c);
    if (actor.user.role !== 'admin' || c.req.query('view') !== 'networks') {
      const current = await session(db, actor.user, proof, ip);
      if (c.var.timing) {
        c.var.timing.deviceIssue = current.deviceIssue;
        c.var.timing.networkAllowed = current.networkAllowed;
      }
      return c.json(current);
    }
    const policy = networkPolicy(db);
    const [current, networks] = await Promise.all([
      session(db, actor.user, proof, ip, policy), networkPage(db, ip, policy),
    ]);
    return c.json({ ...current, networkPage: networks });
  });
  app.post('/v1/device/register/options', async c => c.json(await registrationOptions(c.env, c.var.db, c.var.actor, await body(c, enrollOptions))));
  app.post('/v1/device/register/finish', async c => c.json(await register(c.env, c.var.db, c.var.actor, await body(c, enrollFinish)), 201));
  app.post('/v1/device/reverify/options', async c => c.json(await fingerprintOptions(c.env, c.var.db, c.var.actor, await binding(c))));
  app.post('/v1/device/reverify/finish', async c => c.json(await refreshFingerprint(c.env, c.var.db, c.var.actor, await binding(c), await body(c, assertionFinish))));

  app.use('/v1/employee/*', async (c, next) => {
    if (c.var.actor.user.role !== 'employee') throw denied('Thao tác này dành cho nhân viên.');
    await next();
  });
  app.get('/v1/employee/home', async c => {
    await approved(c.var.db, c.var.actor.user, await binding(c));
    const now = iso();
    const uid = c.var.actor.user.id;
    const work = await workState(c.var.db, uid, now);
    const first = openFirstShift(work.assignments, work.records, now);
    if (!first) return c.json(work);
    const request = await c.var.db.get<AttendanceRequest>('attendanceRequests/' + first.shift.id);
    const pendingCheckout = request?.userId === uid && request.status === 'pending'
      ? { id: request.id, checkOut: request.checkOut, forgotCheckout: request.forgotCheckout } : undefined;
    return c.json({ ...work, pendingCheckout });
  });
  app.get('/v1/employee/leave', async c => c.json(await employeeLeave(c.var.db, c.var.actor, await binding(c))));
  app.post('/v1/employee/leave', async c => c.json(await requestLeave(c.var.db, c.var.actor, await binding(c), await body(c, leaveForm)), 201));
  app.get('/v1/employee/history', async c => {
    const { db, actor } = c.var;
    const dates = range(c);
    await approved(db, actor.user, await binding(c));
    const [work, requests] = await Promise.all([
      datedWork(db, dates, actor.user.id),
      db.query<AttendanceRequest>('attendanceRequests', {
        filters: [eq('userId', actor.user.id)], order: { field: 'createdAt', descending: true }, limit: 40,
      }),
    ]);
    return c.json({ ...work, requests });
  });
  app.post('/v1/employee/punch/options', async c => {
    const input = await body(c, punchInput);
    return c.json(await punchOptions(c.env, c.var.db, c.var.actor, await binding(c), c.var.ip, input.action));
  });
  app.post('/v1/employee/punch/finish', async c => c.json(await punch(c.env, c.var.db, c.var.actor, await binding(c), c.var.ip, await body(c, assertionFinish))));
  app.post('/v1/employee/adjustments', async c => {
    const { assignmentId, ...input } = await body(c, employeeAdjustmentForm);
    const { db, actor } = c.var;
    const device = await binding(c);
    const request = await db.transaction(async tx => {
      const user = await currentActor(tx, actor);
      await approved(tx, user, device);
      const path = 'attendanceRequests/' + assignmentId;
      const [shift, prior, pending] = await Promise.all([
        tx.get<Assignment>('shiftAssignments/' + assignmentId), tx.get<Attendance>('attendance/' + assignmentId),
        tx.get<AttendanceRequest>(path),
      ]);
      const now = iso();
      if (!shift || shift.userId !== user.id || !requestedTimesFit(shift, input.checkIn, input.checkOut, now)) {
        throw conflict('Không có ca phù hợp với thời gian yêu cầu.');
      }
      await requireWorkingDay(tx, user.id, shift.date);
      if (pending?.status === 'pending') throw conflict('Ca này đã có yêu cầu đang chờ xử lý.');
      if ('forgotCheckout' in input && !validForgotCheckout(await workState(tx, user.id, now), shift, input.checkIn, input.checkOut, now)) {
        throw conflict('Kiểm tra lại giờ ra thực tế hoặc tải lại bảng công nếu ca đã thay đổi.');
      }
      const row: AttendanceRequest = { ...input, id: assignmentId, date: shift.date, userId: user.id, createdAt: now, status: 'pending',
        baseVersion: adjustmentBaseVersion(shift, prior) };
      tx.set(path, row);
      audit(tx, user.id, 'attendance.requested', assignmentId);
      return row;
    });
    return c.json(request, 201);
  });

  app.use('/v1/admin/*', async (c, next) => {
    if (c.var.actor.user.role !== 'admin') throw denied('Thao tác này cần quyền quản trị.');
    await next();
  });
  app.get('/v1/admin/snapshot', async c => c.json(await snapshot(c.var.db, range(c), c.var.ip)));
  app.get('/v1/admin/timesheet/month', async c => {
    const month = z.iso.date().safeParse((c.req.query('month') ?? '') + '-01');
    if (!month.success || !/^[1-9]\d{3}-/.test(month.data) || month.data.startsWith('9999-12')) {
      throw new AppError(400, 'INPUT', 'Hãy chọn kỳ bảng công theo tháng.');
    }
    return c.json(await monthlyTimesheet(c.var.db, month.data.slice(0, 7)));
  });
  app.get('/v1/admin/audit', async c => c.json(await securityHistory(c.var.db, range(c))));
  app.get('/v1/admin/network/test', async c => c.json({ ip: c.var.ip, match: matchNetwork(c.var.ip, await networkPolicy(c.var.db)) }));
  app.post('/v1/admin/employees', async c => c.json(await addEmployee(c.env, c.var.db, c.var.actor, await body(c, employeeForm)), 201));
  app.put('/v1/admin/employees/:id', async c => c.json(await updateEmployee(c.env, c.var.db, c.var.actor, param(c), await body(c, employeeUpdate))));
  app.post('/v1/admin/employees/:id/reset-password', async c => {
    const { password, operationId } = await body(c, employeePasswordReset);
    const result = await resetEmployeePassword(c.env, c.var.db, c.var.actor, param(c), password, operationId);
    return c.json(result, result.status === 'confirmed' || result.status === 'reconciled' ? 200 : 202);
  });
  app.delete('/v1/admin/employees/:id', async c => c.json(await removeEmployee(c.env, c.var.db, c.var.actor, param(c))));
  app.post('/v1/admin/device-requests/:id', async c => c.json(await reviewDevice(c.var.db, c.var.actor, param(c), await body(c, decisionForm))));
  app.post('/v1/admin/devices/:id/revoke', async c => {
    const input = await body(c, reasonInput);
    return c.json(await revokeDevice(c.var.db, c.var.actor, param(c), input.reason));
  });
  app.get('/v1/admin/networks', async c => c.json(await networkPage(c.var.db, c.var.ip)));
  app.get('/v1/admin/networks/:id/current-ip', async c => c.json(await previewNetworkIp(c.var.db, param(c), c.var.ip)));
  app.put('/v1/admin/networks/:id/current-ip', async c => c.json(await updateNetworkIp(c.var.db, c.var.actor, param(c), await body(c, networkIpUpdate), c.var.ip)));
  app.post('/v1/admin/networks', async c => c.json(await saveNetwork(c.var.db, c.var.actor, await body(c, networkForm), c.var.ip), 201));
  app.put('/v1/admin/networks/:id', async c => c.json(await saveNetwork(c.var.db, c.var.actor, await body(c, networkForm), c.var.ip, param(c))));
  app.delete('/v1/admin/networks/:id', async c => c.json(await removeNetwork(c.var.db, c.var.actor, param(c))));
  app.post('/v1/admin/shifts', async c => c.json(await saveShift(c.var.db, c.var.actor, await body(c, shiftForm)), 201));
  app.put('/v1/admin/shifts/:id', async c => c.json(await saveShift(c.var.db, c.var.actor, await body(c, shiftForm), param(c))));
  app.delete('/v1/admin/shifts/:id', async c => c.json(await removeShift(c.var.db, c.var.actor, param(c))));
  app.get('/v1/admin/rotations/:id', async c => c.json(await getRotation(c.var.db, param(c))));
  app.post('/v1/admin/rotations/:id/preview', async c => c.json(await previewRotation(c.var.db, param(c), await body(c, scheduleConfig))));
  app.put('/v1/admin/rotations/:id', async c => {
    const input = await body(c, rotationSaveForm);
    return c.json(await saveRotation(c.var.db, c.var.actor, param(c), input.config, input.expectedRevision, input.confirmation));
  });
  app.post('/v1/admin/assignments', async c => c.json(await assignShift(c.var.db, c.var.actor, await body(c, assignmentForm)), 201));
  app.post('/v1/admin/assignments/:id/reschedule', async c => c.json(await rescheduleAssignment(c.var.db, c.var.actor, param(c), await body(c, rescheduleForm))));
  app.delete('/v1/admin/assignments/:id', async c => c.json(await removeAssignment(c.var.db, c.var.actor, param(c))));
  app.put('/v1/admin/attendance/:id', async c => c.json(await directAdjust(c.var.db, c.var.actor, param(c), await body(c, adminAdjustmentForm))));
  app.delete('/v1/admin/attendance/:id', async c => c.json(await removeAttendance(c.var.db, c.var.actor, param(c), await body(c, attendanceDeleteForm))));
  app.post('/v1/admin/attendance-requests/:id', async c => c.json(await reviewAdjustment(c.var.db, c.var.actor, param(c), await body(c, decisionForm))));
  app.post('/v1/admin/leave-requests/:id', async c => c.json(await reviewLeave(c.var.db, c.var.actor, param(c), await body(c, leaveDecisionForm))));
  app.put('/v1/admin/settings', async c => c.json(await saveSettings(c.var.db, c.var.actor, await body(c, settingsForm))));
  app.route('/v1', notificationRoutes);
  app.notFound(c => c.json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy chức năng.' } }, 404));
  app.onError(async (error, c) => {
    if (error instanceof AppError) {
      const { db, actor } = c.var;
      if (db && actor && c.req.method !== 'GET' && (error.status === 403 || error.status === 401)) {
        const log = db.transaction(async tx => {
          const scope = c.req.path.split('/')[2] ?? 'api';
          audit(tx, actor.user.id, 'security.denied', scope, error.code);
        }).catch(() => {});
        try { c.executionCtx.waitUntil(log); } catch { await log; }
      }
      return c.json({ error: { code: error.code, message: error.message } }, error.status);
    }
    return c.json({ error: { code: 'SERVER', message: 'Có lỗi hệ thống. Vui lòng thử lại.' } }, 500);
  });
  return app;
}
const api = createApp();
export default {
  fetch: api.fetch,
  scheduled: async (event: { cron: string }, env: Env) => {
    if (env.WORKSYNC_DATA_MODE === 'maintenance') return;
    const db = await database(env);
    const usesD1 = env.WORKSYNC_DATA_MODE === 'd1';
    if (event.cron === '* * * * *') await runNotifications(db, env);
    else if (event.cron === rotationCron) await runRotations(db, undefined, usesD1);
    else {
      // Keep room for the revision reads and commits under Workers Free's D1 query limit.
      const batches = usesD1 ? 2 : undefined;
      await Promise.all([cleanup(db, batches), cleanupNotifications(db, undefined, batches)]);
    }
  },
};

