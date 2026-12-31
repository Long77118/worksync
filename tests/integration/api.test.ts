import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { createApp } from '../../apps/api/src/index';
import { changeAccount, checkActor, createAccount, lookupAccount, resetAccountPassword } from '../../apps/api/src/identity';
import { AppError } from '../../apps/api/src/http';
import { digest, hmac, verifyFirebase } from '../../apps/api/src/crypto';
import type { Device, Credential, Env } from '../../apps/api/src/models';
import type { Database, Query, Transaction } from '../../apps/api/src/store';
import { adjustmentBaseVersion, assignmentFor, assignmentKey, calculate, dayOffset, flexibleBreakAfter, instant } from '../../packages/shared/attendance';
import { defaultAttendancePolicy as defaults } from '../../packages/shared/attendance-policy';
import { employeeAuthEmail } from '../../packages/shared/accounts';
import { builtInTemplates, defaultNotificationConfig, type NotificationLog } from '../../packages/shared/notifications';
import { runNotifications } from '../../apps/api/src/notifications';
import { runRotations } from '../../apps/api/src/rotations';
import { notificationSubscriptionPath, type StoredSubscription } from '../../apps/api/src/notification-push';
import type { Action, Assignment, Attendance, AttendanceRequest, CheckedRotationPreview, FixedScheduleConfig, LeaveRequest, RotationConfig, RotationPreview, ScheduleConfig, Shift, ShiftRotation, User } from '../../packages/types';

vi.mock('../../apps/api/src/identity', async importOriginal => {
  const identity = await importOriginal<typeof import('../../apps/api/src/identity')>();
  return { ...identity, changeAccount: vi.fn<typeof identity.changeAccount>(), createAccount: vi.fn<typeof identity.createAccount>(),
    lookupAccount: vi.fn<typeof identity.lookupAccount>(), resetAccountPassword: vi.fn<typeof identity.resetAccountPassword>() };
});

vi.mock('@simplewebauthn/server', async importOriginal => {
  const lib = await importOriginal<typeof import('@simplewebauthn/server')>();
  return { ...lib,
    verifyRegistrationResponse: vi.fn(async () => ({ verified: true, registrationInfo: {
      credential: { id: 'Q1JFRA', publicKey: new Uint8Array([1, 2]), counter: 0 },
      credentialDeviceType: 'multiDevice', credentialBackedUp: true,
    } })),
    verifyAuthenticationResponse: vi.fn(async () => ({ verified: true, authenticationInfo: {
      credentialDeviceType: 'multiDevice', credentialBackedUp: true, newCounter: 1,
    } })),
  };
});

class MemoryDb implements Database {
  data = new Map<string, object>();
  private queue: Promise<unknown> = Promise.resolve();
  async get<T>(path: string) { return structuredClone(this.data.get(path) ?? null) as T | null; }
  async getMany<T>(paths: string[]) { return Promise.all(paths.map(path => this.get<T>(path))); }
  async query<T>(collection: string, options: Query = {}) {
    const range = options.documentIdRange;
    let rows = [...this.data].flatMap(([key, row]) => {
      const [name, id] = key.split('/');
      if (name !== collection || (range && (id < range.from || id > range.to))) return [];
      return [structuredClone(range ? { ...row, id } : row) as Record<string, string>];
    });
    for (const { field, op, value } of options.filters ?? []) rows = rows.filter(row => {
      if (op === 'EQUAL') return row[field] === value;
      if (op === 'LESS_THAN') return row[field] < String(value);
      if (op === 'LESS_THAN_OR_EQUAL') return row[field] <= String(value);
      return row[field] >= String(value);
    });
    const order = options.order;
    if (order) rows.sort((a, b) => String(a[order.field]).localeCompare(String(b[order.field])) * (order.descending ? -1 : 1));
    return (options.limit ? rows.slice(0, options.limit) : rows) as T[];
  }
  transaction<T>(run: (tx: Transaction) => Promise<T>) {
    const result = this.queue.then(async () => {
      const staged = new Map(this.data);
      const value = await run({
        get: this.get.bind(this), getMany: this.getMany.bind(this), query: this.query.bind(this),
        set: (path, data, onlyNew) => {
          if (onlyNew && staged.has(path)) throw new Error('Duplicate fixture document');
          staged.set(path, structuredClone(data));
        },
        delete: path => { staged.delete(path); },
      });
      this.data = staged;
      return value;
    });
    this.queue = result.catch(() => {});
    return result;
  }
}

const day = '2026-11-27';
const now = instant(day, '10:35');
const fingerprint = 'known-browser123';
const fixtureSecret = '2'.repeat(64);
const employee: User = { id: 'emp', enabled: true, role: 'employee', name: 'Linh', email: 'linh@example.test', team: 'Ca A',
  createdAt: now, activeDeviceId: 'dev' };
const admin: User = { ...employee, id: 'adm', role: 'admin', activeDeviceId: undefined, name: 'Minh' };
const assignment = assignmentFor({ id: 'day', name: 'Ca ngày', start: '08:00', end: '17:00', graceMinutes: 5 }, employee.id, day);
let db: MemoryDb;
let env: Env;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  vi.setSystemTime(new Date(now));
  vi.mocked(changeAccount).mockReset().mockResolvedValue(undefined);
  vi.mocked(createAccount).mockReset().mockResolvedValue(undefined);
  vi.mocked(lookupAccount).mockReset().mockResolvedValue(null);
  vi.mocked(resetAccountPassword).mockReset().mockResolvedValue(undefined);
  db = new MemoryDb();
  env = { APP_ENV: 'development', WEB_ORIGIN: 'http://localhost:5173', API_ORIGIN: 'http://localhost:8787', RP_ID: 'localhost',
    FIREBASE_PROJECT_ID: 'dev-test', GOOGLE_SERVICE_EMAIL: '', GOOGLE_PRIVATE_KEY: '',
    DEVICE_HMAC_KEY: 'fixture-not-for-deployment'.repeat(2), DEV_SOURCE_IP: '203.0.113.15',
    API_LIMIT: { limit: async () => ({ success: true }) }, USER_LIMIT: { limit: async () => ({ success: true }) },
    SENSITIVE_LIMIT: { limit: async () => ({ success: true }) },
  };
  const key = await digest('b2xk');
  const device: Device = { id: 'dev', userId: 'emp', label: 'Điện thoại', state: 'active', createdAt: now,
    secretHash: await hmac(env, 'device', fixtureSecret), fingerprintHash: await hmac(env, 'fingerprint', fingerprint),
    fingerprintUntil: '2027-02-01T00:00:00.000Z', credentialKey: key, credentialType: 'multiDevice', backedUp: true, collision: false };
  const credential: Credential = { id: key, credentialId: 'b2xk', userId: 'emp', deviceId: 'dev', publicKey: 'AQI=', counter: 0 };
  db.data.set('users/emp', employee);
  db.data.set('users/adm', admin);
  db.data.set('devices/dev', device);
  db.data.set('webauthnCredentials/' + key, credential);
  db.data.set('shiftAssignments/' + assignment.id, assignment);
  db.data.set('networkPolicies/workplace', { networks: [{ id: 'office', name: 'Văn phòng', cidr: '203.0.113.0/24', enabled: true, updatedAt: now }] });
  app = createApp({ database: () => db, authenticate: async (_env, store, token) => {
    const match = [employee, admin].find(u => token === u.id.padEnd(40, 'X'));
    if (!match) throw new AppError(401, 'SIGN_IN', 'Bạn cần đăng nhập.');
    const actor = { user: match, authTime: Math.floor(Date.parse(now) / 1000) };
    return { ...actor, user: checkActor(await store.get<User>('users/' + match.id), actor) };
  } });
});
type RequestOptions = { as?: 'emp' | 'adm' | 'anonymous'; method?: string; data?: object; fingerprint?: string | null; proof?: string | null; deviceId?: string; origin?: string };
function api(path: string, opts: RequestOptions = {}) {
  const headers = new Headers({ Origin: opts.origin ?? env.WEB_ORIGIN });
  if (opts.proof !== null) {
    headers.set('X-Device-ID', opts.deviceId ?? 'dev');
    headers.set('X-Device-Proof', opts.proof ?? fixtureSecret);
    if (opts.fingerprint !== null) headers.set('X-Device-Fingerprint', opts.fingerprint ?? fingerprint);
  }
  if (opts.as !== 'anonymous') headers.set('Authorization', 'Bearer ' + (opts.as ?? 'emp').padEnd(40, 'X'));
  if (opts.data) headers.set('Content-Type', 'application/json');
  return app.request('/v1' + path, { headers, method: opts.method ?? (opts.data ? 'POST' : 'GET'), body: opts.data && JSON.stringify(opts.data) }, env);
}
const webauthn = { id: 'b2xk', rawId: 'b2xk', type: 'public-key', clientExtensionResults: {} };
const assertion = { ...webauthn, response: { clientDataJSON: 'YQ', authenticatorData: 'Yg', signature: 'Yw' } };
async function makeChallenge(action: Action = 'in') {
  const r = await api('/employee/punch/options', { data: { action } });
  expect(r.status).toBe(200);
  return (await r.json() as { challengeId: string }).challengeId;
}
const finish = (challengeId: string) => api('/employee/punch/finish', { data: { challengeId, response: assertion } });
describe('Xác thực và phân quyền API', () => {
  it('kiểm tra cấu hình staging và production tại health', async () => {
    const configured: Env = { ...env, APP_ENV: 'staging', WEB_ORIGIN: 'https://worksync.example.test',
      API_ORIGIN: 'https://api.example.test', RP_ID: 'worksync.example.test', FIREBASE_PROJECT_ID: 'worksync-stage',
      GOOGLE_SERVICE_EMAIL: 'worker@example.test', GOOGLE_PRIVATE_KEY: 'fixture' };
    expect((await app.request('/health', {}, configured)).status).toBe(200);
    expect((await app.request('/health', {}, { ...configured, RP_ID: 'other.example.test' })).status).toBe(503);
    expect((await app.request('/health', {}, { ...configured, APP_ENV: 'production', FIREBASE_PROJECT_ID: 'replace-project-id' })).status).toBe(503);
    expect((await app.request('/health', {}, { ...configured, APP_ENV: 'production', GOOGLE_PRIVATE_KEY: '' })).status).toBe(503);
  });
  it('giới hạn theo tài khoản đã xác thực và dùng IP chung cho lớp bảo vệ trước xác thực', async () => {
    const edge = vi.spyOn(env.API_LIMIT, 'limit');
    const user = vi.spyOn(env.USER_LIMIT, 'limit').mockImplementation(async ({ key }) => ({ success: key !== 'emp' }));
    expect((await api('/session')).status).toBe(429);
    expect((await api('/session', { as: 'adm' })).status).toBe(200);
    expect(edge.mock.calls).toEqual([[{ key: '203.0.113.15' }], [{ key: '203.0.113.15' }]]);
    expect(user.mock.calls).toEqual([[{ key: 'emp' }], [{ key: 'adm' }]]);
    edge.mockResolvedValueOnce({ success: false });
    expect((await api('/session', { as: 'adm' })).status).toBe(429);
    expect(user).toHaveBeenCalledTimes(2);
  });
  it('cho phép đọc phiên và trạng thái ca của thiết bị được duyệt', async () => {
    const response = await api('/session');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deviceAccess: true, networkAllowed: true, sourceIp: env.DEV_SOURCE_IP });
    expect((await api('/employee/home')).status).toBe(200);
  });
  it('từ chối token sai định dạng khi dùng bộ xác thực thật', async () => {
    await expect(verifyFirebase('malformed-token', 'dev-test')).rejects.toMatchObject({ status: 401 });
  });
  it('từ chối phiên ẩn danh và origin ngoài danh sách', async () => {
    expect((await api('/session', { as: 'anonymous' })).status).toBe(401);
    expect((await api('/session', { origin: 'https://other.example.test' })).status).toBe(403);
  });
  it('từ chối người dùng bị vô hiệu hóa', async () => {
    db.data.set('users/emp', { ...employee, enabled: false });
    expect((await api('/employee/home')).status).toBe(403);
  });
  it('thiết bị pending và revoked không xem được lịch sử', async () => {
    const original = await db.get<Device>('devices/dev');
    for (const state of ['pending', 'revoked']) {
      db.data.set('devices/dev', { ...original, state });
      const session = await api('/session');
      const result = await session.json();
      expect(result).toMatchObject({ deviceAccess: false, sourceIp: null });
      expect((await api('/employee/history?from=' + day + '&to=' + day)).status).toBe(403);
    }
  });
  it('chấp nhận thay đổi tín hiệu của trình duyệt đã duyệt, vẫn chặn khi thiếu hoặc sai liên kết', async () => {
    const session = await api('/session', { fingerprint: 'changed-browser-123' });
    expect(await session.json()).toMatchObject({ hasApprovedDevice: true, hasPendingDevice: false,
      deviceAccess: true, device: { id: 'dev', state: 'active' } });
    const missing = await api('/session', { proof: null });
    expect(await missing.json()).toMatchObject({ hasApprovedDevice: true, device: null, deviceAccess: false, deviceIssue: 'binding_missing' });
    const invalid = await api('/session', { proof: '3'.repeat(64) });
    expect(await invalid.json()).toMatchObject({ device: null, deviceAccess: false, deviceIssue: 'binding_invalid' });
    expect((await api('/employee/punch/options', { data: { action: 'in' }, proof: '3'.repeat(64) })).status).toBe(403);
    db.data.set('users/emp', { ...employee, activeDeviceId: undefined });
    expect(await (await api('/session', { proof: null })).json()).toMatchObject({ hasApprovedDevice: false, hasPendingDevice: false,
      deviceAccess: false, deviceIssue: 'device_required' });
  });
  it('nhân viên không chỉnh sửa bảng công với API quản trị', async () => {
    const request = await api('/admin/attendance/emp', { method: 'PUT', data: { assignmentId: assignment.id, checkIn: now, checkOut: null, reason: 'Có lỗi giờ vào.' } });
    expect(request.status).toBe(403);
    expect(await db.query('attendance')).toHaveLength(0);
  });
});
describe('Bảng công tháng', () => {
  it('chỉ quản trị sửa chức vụ, giữ dữ liệu thiết bị và tương thích với biểu mẫu cũ', async () => {
    const edit = { name: employee.name, team: employee.team, enabled: true };
    const update = (data: typeof edit & { jobTitle?: string }, as: 'emp' | 'adm' = 'adm') =>
      api('/admin/employees/emp', { method: 'PUT', as, data });
    const titled = { ...edit, jobTitle: '  Quản lý kho  ' };
    expect((await update(titled, 'emp')).status).toBe(403);
    expect((await update({ ...edit, jobTitle: 'a'.repeat(101) })).status).toBe(400);
    expect((await update(titled)).status).toBe(200);
    const expected = { id: employee.id, team: employee.team, jobTitle: 'Quản lý kho' };
    expect(await (await update(edit)).json()).toMatchObject(expected);
    expect(await db.get('users/emp')).toMatchObject({ ...expected, activeDeviceId: 'dev', role: 'employee' });
    expect(await (await api('/session')).json()).toMatchObject({ user: expected });
    const snapshot = await api('/admin/snapshot?from=' + day + '&to=' + day, { as: 'adm' });
    expect(await snapshot.json()).toMatchObject({ staff: [expected] });
    const month = await api('/admin/timesheet/month?month=2026-11', { as: 'adm' });
    expect(await month.json()).toMatchObject({ staff: [expected] });
    expect(changeAccount).not.toHaveBeenCalled();
    expect(await (await update({ ...edit, jobTitle: ' ' })).json()).toMatchObject({ jobTitle: '' });
    expect(await db.get('users/emp')).toMatchObject({ ...employee, jobTitle: '' });
  });

  it('chỉ cho quản trị đọc cả kỳ, gồm ca đêm cuối tháng, đơn nghỉ và điều chỉnh chờ duyệt', async () => {
    const path = '/admin/timesheet/month?month=2026-11';
    expect((await api(path)).status).toBe(403);
    expect((await api('/admin/timesheet/month?month=2026-13', { as: 'adm' })).status).toBe(400);
    const night = assignmentFor({ id: 'night', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 0 }, employee.id, '2026-11-30', 2);
    const december = { ...assignment, id: 'december', date: '2026-12-01' };
    db.data.set('shiftAssignments/' + night.id, night);
    db.data.set('shiftAssignments/' + december.id, december);
    db.data.set('attendance/' + night.id, calculate(night, night.startsAt, night.endsAt));
    db.data.set('attendanceRequests/' + night.id, { id: night.id, userId: employee.id, date: night.date, status: 'pending', reason: 'private note' });
    db.data.set('leaveRequests/leave1', { id: 'leave1', userId: employee.id, date: '2026-11-01', status: 'approved', reason: 'private note' });
    db.data.set('leaveRequests/leave2', { id: 'leave2', userId: employee.id, date: '2026-11-02', status: 'pending' });
    db.data.set('leaveRequests/leave3', { id: 'leave3', userId: employee.id, date: '2026-12-01', status: 'approved' });
    const result = await api(path, { as: 'adm' });
    expect(result.status).toBe(200);
    const data = await result.json();
    expect(data).toMatchObject({ month: '2026-11', staff: [{ id: employee.id }],
      assignments: [{ id: assignment.id }, { id: night.id }], records: [{ assignmentId: night.id, checkOut: night.endsAt, workedMinutes: 480 }],
      pendingAdjustments: [{ id: night.id, userId: employee.id, date: night.date }],
      approvedLeave: [{ userId: employee.id, date: '2026-11-01' }] });
    expect(JSON.stringify(data)).not.toContain('private note');
    expect(JSON.stringify(data)).not.toContain(employee.email);
  });
});

describe('Cấp tài khoản nhân viên bằng số điện thoại', () => {
  const resetPath = '/admin/employees/emp/reset-password';
  const resetInput = { password: 'Mật khẩu mẫu 123', operationId: '8d84096a-4e88-4609-bffd-e62dab1c695f' };
  const draft = { name: 'Nhân viên mới', team: 'Vận hành', phone: '0912345678', password: 'abcdefg' };
  it('chỉ quản trị viên cấp được tài khoản và lưu số thay cho định danh Firebase', async () => {
    expect((await api('/admin/employees', { data: draft })).status).toBe(403);
    expect((await api('/admin/employees', { as: 'adm', data: { ...draft, password: 'abcdef' } })).status).toBe(400);
    expect(createAccount).not.toHaveBeenCalled();
    const created = await api('/admin/employees', { as: 'adm', data: { ...draft, jobTitle: 'Thu ngân' } });
    expect(created.status).toBe(201);
    const user = await created.json() as User;
    expect(user).toMatchObject({ phone: '+84912345678', role: 'employee', enabled: true, jobTitle: 'Thu ngân' });
    expect(user).not.toHaveProperty('email');
    expect(await db.get('users/' + user.id)).not.toHaveProperty('password');
    expect(createAccount).toHaveBeenCalledExactlyOnceWith(env, expect.objectContaining({ id: user.id }), await employeeAuthEmail(user.phone!), draft.password);
    expect((await api('/admin/employees', { as: 'adm', data: { ...draft, phone: '+84 912 345 678' } })).status).toBe(409);
    expect(createAccount).toHaveBeenCalledTimes(1);
  });
  it('đưa số điện thoại vào hồ sơ phiên và tên tài khoản passkey', async () => {
    db.data.set('users/emp', { ...employee, email: undefined, phone: '+84912345678' });
    expect(await (await api('/session')).json()).toMatchObject({ user: { phone: '+84912345678' } });
    const response = await api('/device/register/options', { data: { label: 'Điện thoại mới', reason: 'Đổi thiết bị làm việc.', fingerprint } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ options: { user: { name: '+84912345678' } } });
  });
  it('chỉ quản trị viên được đặt lại mật khẩu theo số điện thoại và thu hồi phiên cũ', async () => {
    const path = resetPath;
    const data = resetInput;
    expect((await api(path, { as: 'adm', data })).status).toBe(409);
    db.data.set('users/emp', { ...employee, email: undefined, phone: '+84912345678' });
    expect((await api(path, { data })).status).toBe(403);
    expect((await api(path, { as: 'adm', data: { ...data, password: 'abc' } })).status).toBe(400);
    expect(resetAccountPassword).not.toHaveBeenCalled();

    const validAfter = Math.floor(Date.parse(now) / 1000) + 1;
    expect((await api(path, { as: 'adm', data })).status).toBe(200);
    expect((await api(path, { as: 'adm', data })).status).toBe(200);
    expect(resetAccountPassword).toHaveBeenCalledExactlyOnceWith(env, employee.id, data.password, validAfter);
    expect(await db.get('users/emp')).toMatchObject({ activeDeviceId: 'dev', validAfter });
    expect(await db.get('users/emp')).not.toHaveProperty('password');
    const resets = await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'employee.password_reset' }] });
    expect(resets).toEqual([expect.objectContaining({
      action: 'employee.password_reset', actor: admin.id, target: employee.id, detail: '',
    })]);
    expect((await api('/session')).status).toBe(401);
  });
  it('giữ nguyên hồ sơ khi Firebase từ chối mật khẩu mới', async () => {
    const user = { ...employee, email: undefined, phone: '+84912345678' };
    db.data.set('users/emp', user);
    vi.mocked(resetAccountPassword).mockRejectedValueOnce(new AppError(400, 'PASSWORD', 'Mật khẩu không đáp ứng chính sách Firebase.'));
    const response = await api(resetPath, { as: 'adm', data: { ...resetInput, password: 'abcdefg' } });
    expect(response.status).toBe(400);
    expect(await db.get('users/emp')).toEqual(user);
    expect(await db.query('auditLogs')).toMatchObject([
      { action: 'employee.password_reset_started' }, { action: 'employee.password_reset_unconfirmed' },
    ]);
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'employee.password_reset' }] })).toHaveLength(0);
  });
  it('xác nhận Firebase đã đổi khi Firestore lỗi và ghi nhật ký đúng một lần sau khi thử lại', async () => {
    db.data.set('users/emp', { ...employee, email: undefined, phone: '+84912345678' });
    const transact = db.transaction.bind(db);
    const transactions = vi.spyOn(db, 'transaction').mockImplementationOnce(transact)
      .mockRejectedValueOnce(new Error('Firestore completion unavailable'));
    const send = (data = resetInput) => api(resetPath, { as: 'adm', data });
    expect(await (await send()).json()).toEqual({ status: 'audit_pending' });
    expect(await (await send()).json()).toEqual({ status: 'checking' });
    const stored = await db.get('users/emp');
    expect(JSON.stringify(stored)).not.toContain(resetInput.password);
    const cutoff = Math.floor(Date.parse(now) / 1000) + 1;
    vi.mocked(lookupAccount).mockResolvedValue({ localId: employee.id, validSince: String(cutoff), passwordUpdatedAt: Date.parse(now) + 10 });
    vi.setSystemTime(new Date(Date.parse(now) + 31_000));
    expect(await (await send({ password: 'Mật khẩu khác', operationId: '39e15fe3-84cb-42c7-a643-9a5a32829563' })).json())
      .toEqual({ status: 'previous_confirmed' });
    expect(await (await send()).json()).toEqual({ status: 'confirmed' });
    expect(resetAccountPassword).toHaveBeenCalledOnce();
    expect(await db.get('users/emp')).toMatchObject({ validAfter: cutoff });
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'employee.password_reset' }] })).toHaveLength(1);
    transactions.mockRestore();
  });
  it('giữ một lượt đổi mật khẩu khi gửi lặp đồng thời và xác nhận lại lỗi mạng', async () => {
    db.data.set('users/emp', { ...employee, email: undefined, phone: '+84912345678' });
    vi.mocked(resetAccountPassword).mockRejectedValueOnce(new Error('Firebase response lost'));
    const send = () => api(resetPath, { as: 'adm', data: resetInput });
    const responses = await Promise.all([send(), send()]);
    expect(responses.map(response => response.status)).toEqual([202, 202]);
    expect(resetAccountPassword).toHaveBeenCalledOnce();
    const cutoff = Math.floor(Date.parse(now) / 1000) + 1;
    vi.mocked(lookupAccount).mockResolvedValue({ localId: employee.id, validSince: String(cutoff), passwordUpdatedAt: Date.parse(now) + 10 });
    vi.setSystemTime(new Date(Date.parse(now) + 31_000));
    expect(await (await send()).json()).toEqual({ status: 'reconciled' });
    expect(resetAccountPassword).toHaveBeenCalledOnce();
  });
});
describe('Xóa dữ liệu quản trị', () => {
  const remove = (path: string) => api('/admin/' + path, { as: 'adm', method: 'DELETE' });
  const snapshotPath = '/admin/snapshot?from=' + day + '&to=' + day;
  it('chỉ quản trị viên được xóa và tài khoản quản trị không thể bị xóa qua luồng nhân viên', async () => {
    for (const path of ['employees/emp', 'networks/office', 'shifts/day']) {
      expect((await api('/admin/' + path, { method: 'DELETE' })).status).toBe(403);
    }
    expect((await remove('employees/adm')).status).toBe(409);
    expect(changeAccount).not.toHaveBeenCalled();
  });
  it('ẩn nhân viên, khóa đăng nhập và thiết bị, đồng thời giữ lịch sử', async () => {
    vi.mocked(lookupAccount).mockResolvedValue({ localId: employee.id });
    db.data.set('attendance/' + assignment.id, calculate(assignment, assignment.startsAt, null));
    db.data.set('users/emp', { ...employee, pendingDeviceId: 'pending' });
    const device = await db.get<Device>('devices/dev');
    db.data.set('devices/pending', { ...device, id: 'pending', state: 'pending', credentialKey: 'pending-credential' });
    db.data.set('webauthnCredentials/pending-credential', { id: 'pending-credential' });
    db.data.set('deviceRequests/pending', { id: 'pending', deviceId: 'pending', userId: 'emp', status: 'pending' });
    expect((await remove('employees/emp')).status).toBe(200);
    expect(changeAccount).toHaveBeenCalledExactlyOnceWith(env, employee.id, true, Math.floor(Date.parse(now) / 1000) + 1);
    expect(await db.get('users/emp')).toMatchObject({ enabled: false, deletedAt: now, activeDeviceId: undefined, pendingDeviceId: undefined });
    expect(await db.get('devices/dev')).toMatchObject({ state: 'revoked', secretHash: '' });
    expect(await db.get('devices/pending')).toMatchObject({ state: 'rejected', secretHash: '' });
    expect(await db.query('webauthnCredentials')).toHaveLength(0);
    expect(await db.get('deviceRequests/pending')).toMatchObject({ status: 'rejected', decidedAt: now });
    expect((await api('/session')).status).toBe(403);
    const snapshot = await api(snapshotPath, { as: 'adm' });
    expect(await snapshot.json()).toMatchObject({
      staff: [{ id: 'emp', deletedAt: now, name: employee.name }],
      assignments: [{ id: assignment.id }], attendance: [{ id: assignment.id }],
      audits: expect.arrayContaining([expect.objectContaining({ action: 'employee.deleted', target: employee.id })]),
    });
    expect((await remove('employees/emp')).status).toBe(200);
    expect(changeAccount).toHaveBeenCalledTimes(1);
  });
  it('thử lại được khi Firebase lỗi và chặn bật tài khoản trong lúc xóa', async () => {
    vi.mocked(lookupAccount).mockResolvedValue({ localId: employee.id });
    vi.mocked(changeAccount).mockRejectedValueOnce(new Error('Firebase unavailable'));
    expect((await remove('employees/emp')).status).toBe(503);
    expect(await db.get('users/emp')).toMatchObject({ enabled: false, deletionRequestedAt: now });
    const edit = { as: 'adm', method: 'PUT', data: { name: employee.name, team: employee.team, enabled: true } } as const;
    expect((await api('/admin/employees/emp', edit)).status).toBe(409);
    expect((await remove('employees/emp')).status).toBe(200);
    expect((await api('/admin/employees/emp', edit)).status).toBe(409);
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'employee.deleted' }] })).toHaveLength(1);
  });
  it('gỡ mạng khỏi danh sách chấm công và giữ lịch sử xóa', async () => {
    expect((await remove('networks/office')).status).toBe(200);
    expect(await (await api('/session')).json()).toMatchObject({ networkAllowed: false });
    expect((await api('/admin/networks/office', { as: 'adm', method: 'PUT',
      data: { name: 'Văn phòng', cidr: '203.0.113.0/24', enabled: true } })).status).toBe(404);
    expect(await (await api(snapshotPath, { as: 'adm' })).json()).toMatchObject({
      networks: [], networkHistory: [{ action: 'network.deleted', target: 'office' }],
    });
  });
  it('xóa mẫu ca và giữ ảnh chụp của ca đã phân', async () => {
    const template = { name: 'Ca ngày', start: '08:00', end: '17:00', graceMinutes: 5 };
    db.data.set('shifts/day', { ...template, id: 'day' });
    expect((await remove('shifts/day')).status).toBe(200);
    expect((await api('/admin/shifts/day', { as: 'adm', method: 'PUT', data: template })).status).toBe(404);
    expect((await api('/admin/assignments', { as: 'adm',
      data: { userId: 'emp', date: dayOffset(day, 1), shiftId: 'day' } })).status).toBe(404);
    expect(await (await api('/employee/home')).json()).toMatchObject({ assignments: [assignment], action: 'in' });
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'shift.deleted' }] }))
      .toMatchObject([{ target: 'day' }]);
  });
});
describe('Đăng ký IP hiện tại', () => {
  it.each([
    ['203.0.113.15', '203.0.113.15/32'],
    ['2001:db8:51:2:abcd::22', '2001:db8:51:2::/64'],
  ])('chuẩn hóa %s thành %s', async (ip, cidr) => {
    env.DEV_SOURCE_IP = ip;
    const response = await api('/admin/networks', { as: 'adm', data: { name: 'Mạng hiện tại', enabled: true, cidr: '' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ network: { cidr }, currentNetwork: { cidr } });
  });
  it('giữ /128 khi quản trị viên tự nhập một địa chỉ IPv6', async () => {
    const response = await api('/admin/networks', { as: 'adm', data: { name: 'IP cố định', enabled: true, cidr: '2001:db8:51:2::22' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ network: { cidr: '2001:db8:51:2::22/128' } });
  });
  it('không vô tình đăng ký dải mới khi đổi mạng sau khi đã xem trước', async () => {
    const data = { name: 'IPv6 điểm làm việc', enabled: true, cidr: '', expectedCidr: '2001:db8:51:2::/64' };
    env.DEV_SOURCE_IP = '2001:db8:51:3::22';
    expect((await api('/admin/networks', { as: 'adm', data })).status).toBe(409);
    expect(await db.get('networkPolicies/workplace')).toMatchObject({ networks: [{ id: 'office' }] });
    env.DEV_SOURCE_IP = '2001:db8:51:2:abcd::66';
    expect((await api('/admin/networks', { as: 'adm', data })).status).toBe(201);
  });
  it('chỉ cho phép IPv6 cùng /64 và áp dụng chính sách mới cả khi challenge đã được cấp', async () => {
    env.DEV_SOURCE_IP = '2001:db8:51:2:abcd::22';
    const add = await api('/admin/networks', { as: 'adm', data: { name: 'IPv6 văn phòng', enabled: true, cidr: '' } });
    expect(add.status).toBe(201);
    const { network } = await add.json() as { network: { id: string; cidr: string } };
    env.DEV_SOURCE_IP = '2001:db8:51:2:1234::66';
    expect(await (await api('/admin/network/test', { as: 'adm' })).json())
      .toMatchObject({ ip: env.DEV_SOURCE_IP, match: { id: network.id } });
    const key = await makeChallenge();
    env.DEV_SOURCE_IP = '2001:db8:51:3::66';
    expect(await (await api('/session')).json()).toMatchObject({ sourceIp: env.DEV_SOURCE_IP, networkAllowed: false });
    expect(await (await finish(key)).json()).toMatchObject({ error: { code: 'NETWORK_REQUIRED' } });
    env.DEV_SOURCE_IP = '2001:db8:51:2:1234::66';
    expect((await api('/admin/networks/' + network.id, { as: 'adm', method: 'PUT',
      data: { name: 'IPv6 văn phòng', cidr: network.cidr, enabled: false } })).status).toBe(200);
    expect((await finish(key)).status).toBe(403);
    expect(await db.query('attendance')).toHaveLength(0);
    expect(await db.get('authChallenges/' + key)).not.toHaveProperty('usedAt');
  });
});
describe('Cập nhật IP cho mạng đã đăng ký', () => {
  const endpoint = '/admin/networks/office/current-ip';
  const update = (expectedCidr: string, expectedUpdatedAt = now) =>
    api(endpoint, { as: 'adm', method: 'PUT', data: { expectedCidr, expectedUpdatedAt } });

  it('tải phiên và dữ liệu mạng trong một yêu cầu, chỉ đọc chính sách mạng một lần', async () => {
    const get = vi.spyOn(db, 'get');
    const response = await api('/session?view=networks', { as: 'adm' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user: { role: 'admin' }, networkAllowed: true, networkPage: {
        networks: [{ id: 'office' }], sourceIp: env.DEV_SOURCE_IP, networkHistory: [], actors: [],
      },
    });
    expect(get.mock.calls.filter(([path]) => path === 'networkPolicies/workplace')).toHaveLength(1);
    expect(await (await api('/session?view=networks')).json()).not.toHaveProperty('networkPage');
    expect(await (await api('/session', { as: 'adm' })).json()).not.toHaveProperty('networkPage');
  });

  it('giữ nguyên subnet, không cho thay IPv4 bằng IPv6 và cho thêm riêng cùng tên', async () => {
    expect(await (await api(endpoint, { as: 'adm' })).json()).toMatchObject({ cidr: '203.0.113.0/24' });
    env.DEV_SOURCE_IP = '198.51.100.25';
    expect((await update('198.51.100.25/32')).status).toBe(409);
    env.DEV_SOURCE_IP = '2001:db8:51:2::22';
    expect((await update('2001:db8:51:2::/64')).status).toBe(409);
    expect(await db.query('auditLogs')).toHaveLength(0);
    const add = (expectedUpdatedAt: string) => api(endpoint, { as: 'adm', method: 'PUT',
      data: { add: true, expectedCidr: '2001:db8:51:2::/64', expectedUpdatedAt } });
    expect((await add('2020-01-01T00:00:00.000Z')).status).toBe(409);
    expect((await add(now)).status).toBe(200);
    expect((await add(now)).status).toBe(409);
    expect(await db.query('auditLogs')).toHaveLength(1);
    for (const ip of ['203.0.113.17', '2001:db8:51:2::55']) {
      env.DEV_SOURCE_IP = ip;
      expect(await (await api('/session')).json()).toMatchObject({ networkAllowed: true });
    }
  });

  it('thay IPv4 trên cùng mục, giữ thứ tự và chỉ tải dữ liệu mạng khi mở trang', async () => {
    db.data.set('networkPolicies/workplace', { networks: [
      { id: 'office', name: 'Văn phòng', cidr: '203.0.113.15/32', enabled: true, updatedAt: now },
      { id: 'backup', name: 'Dự phòng', cidr: '198.51.100.0/24', enabled: true, updatedAt: now },
    ] });
    env.DEV_SOURCE_IP = '198.51.100.25';
    const response = await api(endpoint, { as: 'adm' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ network: { id: 'office', cidr: '203.0.113.15/32', updatedAt: now }, cidr: '198.51.100.25/32' });
    expect(await db.query('auditLogs')).toHaveLength(0);
    expect((await update('198.51.100.25/32')).status).toBe(200);
    const query = vi.spyOn(db, 'query');
    const page = await api('/admin/networks', { as: 'adm' });
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      networks: [{ id: 'office', name: 'Văn phòng', cidr: '198.51.100.25/32', enabled: true }, { id: 'backup' }],
      sourceIp: env.DEV_SOURCE_IP,
      networkHistory: [{ actor: 'adm', target: 'office', detail: 'Văn phòng 203.0.113.15/32 bật → Văn phòng 198.51.100.25/32 bật' }],
      actors: [{ id: 'adm', name: 'Minh' }],
    });
    expect(query.mock.calls.map(([collection]) => collection)).toEqual(['auditLogs', 'auditLogs']);
    expect(await (await api('/admin/network/test', { as: 'adm' })).json()).toMatchObject({ match: { id: 'office' } });
  });

  it('giữ tiền tố IPv6 và trạng thái tắt, bỏ qua ghi trùng IP', async () => {
    db.data.set('networkPolicies/workplace', { networks: [
      { id: 'office', name: 'Văn phòng', cidr: '2001:db8:51:1::55/128', enabled: false, updatedAt: now },
    ] });
    env.DEV_SOURCE_IP = '2001:db8:51:2:abcd::22';
    expect(await (await api(endpoint, { as: 'adm' })).json()).toMatchObject({ cidr: '2001:db8:51:2:abcd::22/128' });
    const saved = await (await update('2001:db8:51:2:abcd::22/128')).json();
    expect(saved).toMatchObject({ changed: true, network: { enabled: false, cidr: '2001:db8:51:2:abcd::22/128' } });
    expect(await (await update(saved.network.cidr, saved.network.updatedAt)).json()).toEqual({ changed: false, network: saved.network });
    expect(await db.query('auditLogs')).toHaveLength(1);
  });

  it('từ chối kết nối đổi dải, mục đã sửa và yêu cầu của nhân viên', async () => {
    expect((await api('/admin/networks')).status).toBe(403);
    expect((await api(endpoint)).status).toBe(403);
    expect((await api(endpoint, { method: 'PUT', data: { expectedCidr: '203.0.113.15/32', expectedUpdatedAt: now } })).status).toBe(403);
    expect((await update('203.0.113.18/32')).status).toBe(409);
    env.DEV_SOURCE_IP = '';
    expect((await api(endpoint, { as: 'adm' })).status).toBe(400);
    env.DEV_SOURCE_IP = '203.0.113.15';
    const edit = await api('/admin/networks/office', { as: 'adm', method: 'PUT',
      data: { name: 'Cơ sở mới', cidr: '203.0.113.0/24', enabled: false, expectedUpdatedAt: now } });
    expect(edit.status).toBe(200);
    expect((await update('203.0.113.15/32')).status).toBe(409);
    expect(await db.get('networkPolicies/workplace')).toMatchObject({ networks: [{ name: 'Cơ sở mới', cidr: '203.0.113.0/24', enabled: false }] });
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'network.updated' }] })).toHaveLength(1);
  });

  it('từ chối dải đã được một mục khác bật', async () => {
    db.data.set('networkPolicies/workplace', { networks: [
      { id: 'office', name: 'Văn phòng', cidr: '203.0.113.11/32', enabled: true, updatedAt: now },
    ] });
    const add = await api('/admin/networks', { as: 'adm', data: { name: 'Mạng thứ hai', enabled: true, cidr: '203.0.113.15' } });
    expect(add.status).toBe(201);
    const response = await update('203.0.113.15/32');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { message: 'Mạng này đã có trong danh sách được phép.' } });
    expect(await db.query('auditLogs')).toHaveLength(1);
  });
});
describe('Thông báo nhắc chấm công', () => {
  const installation = '2a43b7eb-ec5d-44de-8521-06196d3c1fef';
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', expirationTime: null,
    keys: { p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) } };
  const path = notificationSubscriptionPath(employee.id, 'dev');
  const mockSend = vi.fn<typeof import('../../apps/api/src/notification-push').sendWebPush>();
  function clock(time: string, date = day) {
    const at = instant(date, time);
    vi.setSystemTime(new Date(at));
    return at;
  }
  function sendAt(time: string, date = day) {
    const at = clock(time, date);
    return runNotifications(db, env, at, mockSend, () => at);
  }
  beforeEach(() => {
    env.WEB_PUSH_PUBLIC_KEY = 'fixture-public';
    env.WEB_PUSH_PRIVATE_KEY = 'fixture-private';
    env.WEB_PUSH_SUBJECT = 'mailto:test@example.test';
    mockSend.mockReset().mockResolvedValue({ accepted: true, detail: 'http_201' });
    db.data.set(path, { ...subscription, installation, userId: employee.id, savedAt: now } satisfies StoredSubscription);
    db.data.set('notificationPreferences/emp', { enabled: true, inApp: true, tone: 'fun' });
  });
  const inboxRoute = '/employee/notifications/inbox';
  const readRoute = '/employee/notifications/read';
  const feed = async () => (await (await api(inboxRoute)).json()) as import('../../packages/shared/inbox').Inbox;
  it('chỉ thiết bị đã duyệt được truy cập hộp thư cá nhân, không thể chọn tài khoản khác', async () => {
    await sendAt('07:50');
    const snapshot = await feed();
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]).toMatchObject({ read: false, kind: 'in', assignmentId: assignment.id });
    expect((await api(inboxRoute, { as: 'adm' })).status).toBe(403);
    expect((await api(inboxRoute, { proof: null })).status).toBe(403);
    const read = (data: object) => api(readRoute, { method: 'PUT', data });
    const id = snapshot.items[0].id;
    expect((await api(readRoute, { proof: null, method: 'PUT', data: { id } })).status).toBe(403);
    expect((await read({ userId: 'adm', id })).status).toBe(400);
    expect((await read({ id: id.slice(0, 14) + crypto.randomUUID() })).status).toBe(409);
    expect((await read({ id })).status).toBe(200);
    expect((await feed()).items[0].read).toBe(true);
  });
  it('đọc hết theo thời điểm mở hộp thư, giữ tin mới và không lặp biên nhận khi gửi lại', async () => {
    await Promise.all([sendAt('07:50'), sendAt('07:50')]);
    const first = await feed();
    await sendAt('08:05');
    expect((await api(readRoute, { method: 'PUT', data: { through: first.now } })).status).toBe(200);
    expect((await feed()).items.map(row => row.read)).toEqual([false, true]);
    clock('08:06');
    const challenge = await makeChallenge();
    expect((await finish(challenge)).status).toBe(200);
    await finish(challenge);
    expect((await feed()).items.map(row => row.kind)).toEqual(['receipt', 'in', 'in']);
    vi.setSystemTime(Date.now() + 31 * 86400000);
    expect((await feed()).items).toEqual([]);
  });
  it('giữ nhắc trong app khi thiếu push, tôn trọng tùy chọn và gửi tín hiệu cho thiết bị', async () => {
    db.data.delete(path);
    await sendAt('07:50');
    await sendAt('07:51');
    expect(mockSend).not.toHaveBeenCalled();
    expect((await feed()).items).toHaveLength(1);
    db.data.set('notificationPreferences/emp', { enabled: false, reminders: false, tone: 'serious' });
    await sendAt('08:05');
    expect((await feed()).items).toHaveLength(1);
    db.data.set(path, { ...subscription, installation, userId: employee.id, savedAt: now });
    db.data.set('notificationPreferences/emp', { enabled: true, chime: true, vibration: true, tone: 'fun' });
    await sendAt('08:15');
    expect(mockSend.mock.calls[0][2]).toMatchObject({ reminder: true, chime: true, vibration: true });
  });
  async function takeBreak(breakMinutes?: number) {
    const early = assignmentFor({ id: 'early', name: 'Sáng', start: '07:00', end: '11:00', graceMinutes: 0,
      flex: { action: 'out', from: '07:00', to: '11:00', byPunch: true } }, employee.id, day);
    const middle = assignmentFor({ id: 'middle', name: 'Chiều', start: '13:00', end: '17:00', graceMinutes: 0,
      flex: { action: 'in', from: '13:00', to: '17:00', byPunch: true } }, employee.id, day, 2);
    db.data.set('shiftAssignments/' + early.id, early);
    db.data.set('shiftAssignments/' + middle.id, middle);
    const shift = breakMinutes ? { ...early, policy: { ...defaults, breakMinutes } } : early;
    db.data.set('attendance/' + early.id, calculate(shift, early.startsAt, null));
    clock('11:30');
    expect((await finish(await makeChallenge('out'))).status).toBe(200);
    return { early, middle };
  }
  it('dùng hạn nghỉ 90 phút của ngày làm cho cả ba thông báo dù cài đặt hiện tại là 120 phút', async () => {
    await takeBreak(90);
    for (const time of ['12:45', '12:55', '13:00', '13:15', '13:30']) await sendAt(time);
    expect(mockSend.mock.calls.map(call => call[2].title)).toEqual([
      'Còn 15 phút nghỉ · 13:00', 'Còn 5 phút nghỉ · 13:00', 'Đã hết 90 phút nghỉ',
    ]);
  });
  it('nhắc theo giờ ra thực tế, chống trùng, dùng giờ Việt Nam và đúng ca giữa', async () => {
    await takeBreak();
    await sendAt('13:14');
    expect(mockSend).not.toHaveBeenCalled();
    await Promise.all([sendAt('13:15'), sendAt('13:15')]);
    await sendAt('13:16');
    await sendAt('13:25');
    await sendAt('13:30');
    expect(mockSend.mock.calls.map(c => c[2].title)).toEqual([
      'Còn 15 phút nghỉ · 13:30', 'Còn 5 phút nghỉ · 13:30', 'Đã hết 120 phút nghỉ',
    ]);
    expect(new Set(mockSend.mock.calls.map(c => c[2].tag)).size).toBe(3);
  });
  it('điều chỉnh giờ ra qua API dời cả mốc nghỉ và bỏ lịch cũ', async () => {
    const { early } = await takeBreak();
    clock('12:05');
    const result = await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: {
      assignmentId: early.id, checkIn: early.startsAt, checkOut: instant(day, '11:40'),
      expected: { checkIn: early.startsAt, checkOut: instant(day, '11:30') }, reason: 'Đối chiếu lại giờ nghỉ.',
    } });
    expect(result.status).toBe(200);
    expect(await db.get('notificationBreaks/' + early.id)).toMatchObject({ dueAt: instant(day, '13:40') });
    await sendAt('13:15');
    expect(mockSend).not.toHaveBeenCalled();
    await sendAt('13:25');
    expect(mockSend.mock.calls[0][2].title).toBe('Còn 15 phút nghỉ · 13:40');
  });
  it('không gửi nhắc nghỉ khi tắt cấu hình hoặc khi nhân viên vừa chấm vào trước lúc gửi', async () => {
    const { middle } = await takeBreak();
    db.data.set('notificationConfig/main', { ...defaultNotificationConfig, enabled: false });
    await sendAt('13:15');
    db.data.delete('notificationConfig/main');
    const original = db.getMany.bind(db);
    const spy = vi.spyOn(db, 'getMany').mockImplementation(async paths => {
      if (paths.includes('notificationConfig/main') && !paths.some(p => p.startsWith('notificationJobs/'))) {
        db.data.set('attendance/' + middle.id, calculate(middle, instant(day, '13:25'), null));
      }
      return original(paths);
    });
    await sendAt('13:25');
    spy.mockRestore();
    expect(mockSend).not.toHaveBeenCalled();
    expect(await db.query('notificationJobs')).toHaveLength(1);
  });
  it('bỏ nhắc khi đổi ca, nghỉ phép, đã vào ca hoặc đã sửa giờ chấm ra', async () => {
    const { early, middle } = await takeBreak();
    db.data.delete('shiftAssignments/' + middle.id);
    await sendAt('13:15');
    db.data.set('shiftAssignments/' + middle.id, middle);
    db.data.set('notificationDaysOff/emp~' + day, { status: 'approved' });
    await sendAt('13:16');
    db.data.delete('notificationDaysOff/emp~' + day);
    db.data.set('attendance/' + early.id, calculate(early, early.startsAt, instant(day, '11:31')));
    await sendAt('13:25');
    db.data.set('attendance/' + early.id, calculate(early, early.startsAt, instant(day, '11:30')));
    clock('13:26');
    expect((await finish(await makeChallenge('in'))).status).toBe(200);
    await sendAt('13:30');
    expect(mockSend).not.toHaveBeenCalled();
  });
  it('xác nhận đăng ký push theo đúng trình duyệt và không tự bật lại sau khi tắt', async () => {
    const settings = await (await api('/notifications/settings')).json();
    expect(settings.subscriptionDigest).toBe(await digest(installation + '|' + subscription.endpoint));
    expect((await (await api('/notifications/settings', { proof: null })).json()).subscriptionDigest).toBeNull();
    const sync = (syncFor: string) => api('/notifications/subscription', { method: 'PUT', data: { installation, subscription, syncFor } });
    expect((await sync('someone')).status).toBe(409);
    expect((await sync(employee.id)).status).toBe(200);
    db.data.set('notificationPreferences/emp', { enabled: false, inApp: true, tone: 'fun' });
    expect((await sync(employee.id)).status).toBe(409);
  });
  it('chống trùng khi nhiều lượt Cron chạy đồng thời và đổi mẫu sau đó', async () => {
    await Promise.all([sendAt('07:50'), sendAt('07:50')]);
    await sendAt('07:51');
    await sendAt('08:05');
    await sendAt('08:15');
    expect(mockSend).toHaveBeenCalledTimes(3);
    expect(new Set(mockSend.mock.calls.map(args => args[2].title)).size).toBe(3);
    expect(mockSend.mock.calls[0][2].title).toContain('08:00');
    expect(mockSend.mock.calls[1][2].message).not.toBe(mockSend.mock.calls[2][2].message);
    expect(await db.query<NotificationLog>('notificationLogs')).toHaveLength(3);
  });
  it('đọc giờ nhắc do admin chỉnh và bỏ qua khi đã chấm hoặc đang nghỉ phép', async () => {
    db.data.set('notificationConfig/main', { ...defaultNotificationConfig, offsets: { ...defaultNotificationConfig.offsets, startBefore: 20 } });
    await sendAt('07:40');
    db.data.set('attendance/' + assignment.id, calculate(assignment, instant(day, '07:45'), null));
    await sendAt('08:05');
    db.data.set('notificationDaysOff/emp~' + day, { status: 'approved' });
    await sendAt('16:55');
    db.data.delete('notificationDaysOff/emp~' + day);
    db.data.set('attendance/' + assignment.id, calculate(assignment, instant(day, '07:45'), instant(day, '17:00')));
    await sendAt('17:10');
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
  it('kiểm tra chấm công ngay trước khi gọi push', async () => {
    const original = db.getMany.bind(db);
    const beforeSend = vi.spyOn(db, 'getMany').mockImplementation(async paths => {
      if (paths.includes('notificationConfig/main') && !paths.some(path => path.startsWith('notificationJobs/'))) {
        db.data.set('attendance/' + assignment.id, calculate(assignment, instant(day, '07:55'), null));
      }
      return original(paths);
    });
    await sendAt('08:05');
    expect(beforeSend.mock.calls.some(([paths]) => paths.includes('notificationConfig/main')
      && !paths.some(path => path.startsWith('notificationJobs/')))).toBe(true);
    beforeSend.mockRestore();
    expect(mockSend).not.toHaveBeenCalled();
  });
  it('nhắc chấm ra cho ca qua đêm theo giờ Việt Nam và dừng khi sai ngày nghỉ', async () => {
    const next = dayOffset(day, 1);
    const night = assignmentFor({ id: 'night', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 5 }, 'emp', day, 2);
    db.data.set('shiftAssignments/' + night.id, night);
    db.data.set('attendance/' + night.id, calculate(night, night.startsAt, null));
    await sendAt('05:55', next);
    db.data.set('notificationDaysOff/emp~' + next, { status: 'approved' });
    await sendAt('06:10', next);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect((await db.query<NotificationLog>('notificationLogs'))[0]).toMatchObject({ at: instant(next, '05:55') });
  });
  it('thử lại có giới hạn, bỏ subscription 410 và không phát lại kết quả không xác nhận', async () => {
    mockSend.mockResolvedValueOnce({ accepted: false, retryAfter: 60, detail: 'http_429' })
      .mockResolvedValueOnce({ accepted: false, expired: true, detail: 'http_410' });
    await sendAt('07:50');
    await sendAt('07:51');
    await sendAt('07:52');
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(await db.get(path)).toBeNull();
    expect((await db.query<NotificationLog>('notificationLogs')).map(row => row.outcome)).toEqual(['retry', 'failed']);
    db.data.set(path, { ...subscription, installation, userId: employee.id, savedAt: now });
    mockSend.mockResolvedValueOnce({ accepted: false, detail: 'delivery_unconfirmed' });
    await sendAt('08:05');
    await sendAt('08:06');
    expect(mockSend).toHaveBeenCalledTimes(3);
  });
  it('cấp quyền cho đúng thiết bị đã duyệt, không cho gửi đến tài khoản khác và xóa khi đăng xuất', async () => {
    const settings = await api('/notifications/settings');
    expect(await settings.json()).toMatchObject({ publicKey: 'fixture-public', preferences: { enabled: true } });
    const register = { method: 'PUT', data: { installation, subscription } };
    expect((await api('/notifications/subscription', { ...register, proof: null })).status).toBe(403);
    expect((await api('/notifications/subscription', { ...register, fingerprint: 'changed-fingerprint' })).status).toBe(200);
    expect((await api('/notifications/test', { data: { installation, userId: admin.id } })).status).toBe(400);
    expect((await api('/notifications/test', { data: { installation, content: { title: 'Thử', message: 'Thử gửi' } } })).status).toBe(409);
    expect((await api('/notifications/subscription', { method: 'DELETE', data: { installation } })).status).toBe(200);
    expect(await db.get(path)).toBeNull();
  });
  it('thu hồi subscription cùng với thiết bị đã duyệt', async () => {
    expect((await api('/admin/devices/dev/revoke', { as: 'adm', data: { reason: 'Thu hồi thiết bị cũ.' } })).status).toBe(200);
    expect(await db.get(path)).toBeNull();
    await sendAt('07:50');
    expect(mockSend).not.toHaveBeenCalled();
  });
  it('quản trị mẫu và lượt nhắc, chặn API quản trị cho nhân viên', async () => {
    const root = '/admin/notifications';
    expect((await api(root)).status).toBe(403);
    const defaults = await api(root, { as: 'adm' });
    expect(await defaults.json()).toMatchObject({ templates: expect.arrayContaining([builtInTemplates[0]]), config: defaultNotificationConfig });
    const template = { group: 'before-in', tone: 'fun', title: 'Chào ca mới', message: 'Mở bảng công nha.' };
    const created = await api(root + '/templates', { as: 'adm', data: template });
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    expect((await api(root + '/templates/' + id, { as: 'adm', method: 'PUT', data: { ...template, title: 'Đã cập nhật' } })).status).toBe(200);
    expect((await api(root + '/templates/' + id, { as: 'adm', method: 'DELETE' })).status).toBe(200);
    expect((await api(root + '/templates/' + builtInTemplates[0].id, { as: 'adm', method: 'DELETE' })).status).toBe(200);
    expect((await api(root + '/config', { as: 'adm', method: 'PUT', data: { ...defaultNotificationConfig, enabled: false } })).status).toBe(200);
    await sendAt('07:50');
    expect(mockSend).not.toHaveBeenCalled();
  });
  it('chúc mừng trong app sau đủ các ca và dùng lại cùng thông báo khi tải lại', async () => {
    const slotTwo = assignmentFor({ id: 'night', name: 'Ca tối', start: '19:00', end: '21:00', graceMinutes: 5 }, 'emp', day, 2);
    db.data.set('shiftAssignments/' + slotTwo.id, slotTwo);
    db.data.set('attendance/' + assignment.id, calculate(assignment, assignment.startsAt, assignment.endsAt));
    clock('21:10');
    const completed = '/employee/notifications/completed';
    expect(await (await api(completed)).json()).toBeNull();
    db.data.set('attendance/' + slotTwo.id, calculate(slotTwo, slotTwo.startsAt, slotTwo.endsAt));
    const first = await (await api(completed)).json();
    expect(first).toMatchObject({ date: day, template: { group: 'completed' } });
    expect(await (await api(completed)).json()).toEqual(first);
    expect(await db.query('notificationLogs')).toHaveLength(0);
  });
});
async function confirmSchedule(path: string, config: ScheduleConfig, expectedRevision: string | null, confirmation?: string) {
  if (!confirmation) {
    const preview = await api(path + '/preview', { as: 'adm', data: config });
    if (!preview.ok) return preview;
    confirmation = (await preview.json() as CheckedRotationPreview).confirmation;
  }
  return api(path, { as: 'adm', method: 'PUT', data: { config, expectedRevision, confirmation } });
}

describe('Lịch lặp A/B', () => {
  const start = dayOffset(day, 1);
  const sunday = dayOffset(day, 2);
  const dayOff = dayOffset(day, 3);
  const nextWorkday = dayOffset(day, 4);
  const config: RotationConfig = { startDate: start, endDate: null, first: 'A', enabled: true,
    a: ['a1', 'a2'], b: ['b1', 'b2'], weekdaysOff: [0], daysOff: [dayOff] };
  const templates = [
    { id: 'a1', name: 'A sáng', start: '07:30', end: '11:30', graceMinutes: 5 },
    { id: 'a2', name: 'A chiều', start: '13:30', end: '17:30', graceMinutes: 5 },
    { id: 'b1', name: 'B sáng', start: '09:00', end: '13:00', graceMinutes: 5 },
    { id: 'b2', name: 'B chiều', start: '15:00', end: '19:00', graceMinutes: 5 },
  ] satisfies Shift[];
  const base = '/admin/rotations/emp';
  beforeEach(() => {
    for (const shift of templates) db.data.set('shifts/' + shift.id, shift);
  });
  const apply = (draft = config, expectedRevision: string | null = null) =>
    confirmSchedule(base, draft, expectedRevision);
  const at = (date: string, slot: number) => 'shiftAssignments/' + assignmentKey(employee.id, date, slot);

  it('xem trước hai ca theo lượt đi làm và tự gia hạn 30 ngày đúng một lần', async () => {
    expect((await api(base + '/preview', { data: config })).status).toBe(403);
    expect((await api(base + '/preview', { as: 'adm', data: { ...config, a: ['a1', 'a1'] } })).status).toBe(409);
    const result = await api(base + '/preview', { as: 'adm', data: config });
    expect(result.status).toBe(200);
    const preview = await result.json() as RotationPreview;
    expect(preview.days.slice(0, 4).map(row => [row.date, row.phase, row.shifts.length])).toEqual([
      [start, 'A', 2], [sunday, null, 0], [dayOff, null, 0], [nextWorkday, 'B', 2],
    ]);
    expect(await db.get(at(start, 1))).toBeNull();
    const saved = await apply();
    expect(saved.status).toBe(200);
    expect(await db.get(at(start, 2))).toMatchObject({ shiftId: 'a2', rotationId: employee.id });
    expect(await db.get(at(dayOff, 1))).toBeNull();
    expect(await db.get(at(nextWorkday, 1))).toMatchObject({ shiftId: 'b1' });
    const extended = dayOffset(start, 30);
    expect(await db.get(at(extended, 1))).toBeNull();
    await runRotations(db, instant(start, '02:00'));
    expect(await db.get(at(extended, 1))).toMatchObject({ rotationId: employee.id });
    expect(await db.get(at(extended, 2))).toMatchObject({ rotationId: employee.id });
    await runRotations(db, instant(start, '02:10'));
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'shift.rotation_generated' }] })).toHaveLength(1);
  });

  it('đổi lượt vào thứ Hai, giữ lượt khi duyệt nghỉ và tự gia hạn lịch theo tuần', async () => {
    const monday = dayOffset(start, 2);
    const tuesday = dayOffset(monday, 1);
    const wednesday = dayOffset(monday, 2);
    const thursday = dayOffset(monday, 3);
    const nextMonday = dayOffset(monday, 7);
    const wholeWeekOff = dayOffset(monday, 14);
    const afterWeekOff = dayOffset(monday, 21);
    const weekly: RotationConfig = { ...config, first: 'B', cadence: 'week', daysOff: [tuesday,
      ...Array.from({ length: 7 }, (_, index) => dayOffset(wholeWeekOff, index))] };
    const saved = await apply(weekly);
    expect(saved.status).toBe(200);
    const { rotation, preview } = await saved.json() as { rotation: ShiftRotation; preview: RotationPreview };
    expect(rotation.config).toMatchObject({ cadence: 'week' });
    const phase = (date: string) => preview.days.find(row => row.date === date)?.phase;
    expect([start, sunday, monday, tuesday, wednesday, thursday, nextMonday, wholeWeekOff, afterWeekOff].map(phase))
      .toEqual(['B', null, 'A', null, 'A', 'A', 'B', null, 'B']);

    const submitted = await api('/employee/leave', { data: { date: wednesday, reason: 'Xin nghỉ để giải quyết việc riêng.' } });
    expect(submitted.status).toBe(201);
    const leave = await submitted.json() as LeaveRequest;
    expect((await api('/admin/leave-requests/' + leave.id, { as: 'adm', data: {
      approve: true, reason: 'Đã xác nhận lịch nghỉ.', expectedCreatedAt: leave.createdAt,
    } })).status).toBe(200);
    expect(await db.get(at(wednesday, 1))).toBeNull();
    expect(await db.get(at(wednesday, 2))).toBeNull();
    expect(await db.get(at(thursday, 1))).toMatchObject({ shiftId: 'a1' });
    expect(await db.get(at(nextMonday, 1))).toMatchObject({ shiftId: 'b1' });

    const updated = await apply({ ...weekly, cadence: undefined }, rotation.revision);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ rotation: { config: { cadence: 'week' } } });
    const extended = dayOffset(start, 30);
    expect(await db.get(at(extended, 1))).toBeNull();
    await runRotations(db, instant(start, '02:00'));
    expect(await db.get(at(extended, 1))).toMatchObject({ shiftId: 'a1' });
  });

  it('tính lại ngày nghỉ, giữ lịch phân tay và không mọc lại ca đã gỡ', async () => {
    const manualDay = dayOffset(day, 5);
    const manual = assignmentFor(templates[0], employee.id, manualDay);
    db.data.set(at(manualDay, 1), manual);
    const first = await apply();
    expect(first.status).toBe(200);
    const { rotation, preview } = await first.json() as { rotation: ShiftRotation; preview: RotationPreview };
    expect(preview.days.find(row => row.date === manualDay)?.issue).toMatch(/phân tay/);
    expect(await db.get(at(manualDay, 1))).toEqual(manual);
    expect(await db.get(at(manualDay, 2))).toMatchObject({ rotationId: employee.id });
    const id = assignmentKey(employee.id, dayOffset(day, 6), 1);
    expect((await api('/admin/assignments/' + id, { as: 'adm', method: 'DELETE' })).status).toBe(200);
    const update = await apply({ ...config, daysOff: [dayOff, start] }, rotation.revision);
    expect(update.status).toBe(200);
    expect(await db.get(at(start, 1))).toBeNull();
    expect(await db.get(at(nextWorkday, 1))).toMatchObject({ shiftId: 'a1' });
    expect(await db.get('shiftAssignments/' + id)).toBeNull();
    expect((await apply(config, rotation.revision)).status).toBe(409);
  });

  it('duyệt đơn nghỉ và dịch lượt A/B trong cùng lần ghi, kể cả khi chạy lịch lại', async () => {
    expect((await apply()).status).toBe(200);
    expect(await db.get(at(start, 1))).toMatchObject({ shiftId: 'a1' });
    expect(await db.get(at(nextWorkday, 1))).toMatchObject({ shiftId: 'b1' });
    const draft = { date: start, reason: 'Xin nghỉ để giải quyết việc riêng.' };
    expect((await api('/employee/leave', { data: draft, proof: '3'.repeat(64) })).status).toBe(403);
    const submitted = await api('/employee/leave', { data: draft });
    expect(submitted.status).toBe(201);
    const leave = await submitted.json() as LeaveRequest;
    expect(leave).toMatchObject({ userId: employee.id, status: 'pending' });
    expect((await api('/employee/leave', { data: draft })).status).toBe(409);
    expect(await db.get(at(start, 2))).toMatchObject({ shiftId: 'a2' });
    const decision = { approve: true, reason: 'Đã xác nhận lịch nghỉ.', expectedCreatedAt: leave.createdAt };
    const review = '/admin/leave-requests/' + leave.id;
    expect((await api(review, { data: decision })).status).toBe(403);
    expect((await api(review, { as: 'adm', data: { ...decision, expectedCreatedAt: instant(day, '08:00') } })).status).toBe(409);
    expect((await api(review, { as: 'adm', data: decision })).status).toBe(200);
    expect(await (await api('/employee/leave')).json()).toMatchObject([{ id: leave.id, status: 'approved', decisionReason: decision.reason }]);
    expect(await db.get('notificationDaysOff/' + leave.id)).toMatchObject({ date: start, userId: employee.id, status: 'approved' });
    expect(await db.get(at(start, 1))).toBeNull();
    expect(await db.get(at(start, 2))).toBeNull();
    expect(await db.get(at(nextWorkday, 1))).toMatchObject({ shiftId: 'a1' });
    expect(await db.get(at(nextWorkday, 2))).toMatchObject({ shiftId: 'a2' });
    await runRotations(db, instant(start, '02:00'));
    expect(await db.get(at(start, 1))).toBeNull();
    expect(await db.get(at(nextWorkday, 1))).toMatchObject({ shiftId: 'a1' });
  });

  it('giữ bản ghi đã chấm và cập nhật trạng thái từ chối mà không đổi ca', async () => {
    const submitted = await api('/employee/leave', { data: { date: day, reason: 'Có việc cá nhân hôm nay.' } });
    expect(submitted.status).toBe(201);
    const leave = await submitted.json() as LeaveRequest;
    const record = calculate(assignment, now, null);
    db.data.set('attendance/' + assignment.id, record);
    const review = '/admin/leave-requests/' + leave.id;
    const data = { approve: true, reason: 'Đã xem lịch làm việc.', expectedCreatedAt: leave.createdAt };
    expect((await api(review, { as: 'adm', data })).status).toBe(409);
    expect(await db.get('leaveRequests/' + leave.id)).toMatchObject({ status: 'pending' });
    expect((await api(review, { as: 'adm', data: { ...data, approve: false } })).status).toBe(200);
    expect(await db.get('leaveRequests/' + leave.id)).toMatchObject({ status: 'rejected' });
    expect(await db.get('notificationDaysOff/' + leave.id)).toBeNull();
    expect(await db.get('attendance/' + assignment.id)).toEqual(record);
  });

  it('gỡ ca phân tay chưa bắt đầu và từ chối lượt chấm đã mở trước khi duyệt nghỉ', async () => {
    vi.setSystemTime(new Date(instant(day, '07:45')));
    const manual = assignmentFor(templates[1], employee.id, day, 2);
    db.data.set(at(day, 2), manual);
    const challenge = await makeChallenge();
    const submitted = await api('/employee/leave', { data: { date: day, reason: 'Xin nghỉ vì có việc cá nhân.' } });
    expect(submitted.status).toBe(201);
    const leave = await submitted.json() as LeaveRequest;
    const approved = await api('/admin/leave-requests/' + leave.id, { as: 'adm', data: {
      approve: true, reason: 'Đã xác nhận lịch nghỉ.', expectedCreatedAt: leave.createdAt,
    } });
    expect(approved.status).toBe(200);
    expect(await db.get(at(day, 1))).toBeNull();
    expect(await db.get(at(day, 2))).toBeNull();
    expect((await finish(challenge)).status).toBe(409);
    expect((await api('/employee/punch/options', { data: { action: 'in' } })).status).toBe(409);
    expect(await db.query('attendance')).toHaveLength(0);
    const manualAssignment = { userId: employee.id, date: day, shiftId: templates[1].id, slot: 2 };
    expect((await api('/admin/assignments', { as: 'adm', data: manualAssignment })).status).toBe(409);
    const source = assignmentFor(templates[1], employee.id, start);
    db.data.set(at(start, 1), source);
    expect((await api('/admin/assignments/' + source.id + '/reschedule', { as: 'adm', data: {
      date: day, expected: adjustmentBaseVersion(source, null),
    } })).status).toBe(409);
  });

  it('đọc ngày nghỉ chỉ có status theo khóa và giữ đúng lượt A/B từ ngày bắt đầu cũ', async () => {
    const oldStart = dayOffset(day, -1);
    const datedLeave = (uid: string, date: string) => 'notificationDaysOff/' + assignmentKey(uid, date);
    db.data.set(datedLeave(employee.id, oldStart), { status: 'approved' });
    db.data.set(datedLeave(employee.id, start), { status: 'approved' });
    db.data.set(datedLeave('emp2', nextWorkday), { status: 'approved' });
    const updated = await apply({ ...config, startDate: oldStart });
    expect(updated.status).toBe(200);
    const { preview } = await updated.json() as { preview: RotationPreview };
    expect(preview.days.slice(0, 5).map(row => [row.date, row.phase])).toEqual([
      [day, 'A'], [start, null], [sunday, null], [dayOff, null], [nextWorkday, 'B'],
    ]);
    expect(await db.get(at(oldStart, 1))).toBeNull();
    expect(await db.get(at(start, 1))).toBeNull();
    expect(await db.get(at(nextWorkday, 1))).toMatchObject({ shiftId: 'b1' });
  });
});
describe('Lịch ca cố định', () => {
  const start = dayOffset(day, 3);
  const tuesday = dayOffset(start, 1);
  const wednesday = dayOffset(start, 2);
  const thursday = dayOffset(start, 3);
  const friday = dayOffset(start, 4);
  const shift: Shift = { id: 'fixed-day', name: 'Ca cố định', start: '08:00', end: '17:00', graceMinutes: 5 };
  const night: Shift = { id: 'night', name: 'Ca tối', start: '22:00', end: '09:00', graceMinutes: 5 };
  const config: FixedScheduleConfig = {
    mode: 'fixed', startDate: start, endDate: null, enabled: true, shiftId: shift.id, slot: 2,
    weekdaysOff: [0, 2, 4, 6], daysOff: [],
  };
  const path = '/admin/rotations/emp';
  const preview = (data: ScheduleConfig) => api(path + '/preview', { as: 'adm', data });
  const save = (draft: ScheduleConfig = config, expectedRevision: string | null = null, confirmation?: string) =>
    confirmSchedule(path, draft, expectedRevision, confirmation);
  const at = (date: string, slot = config.slot) => 'shiftAssignments/' + assignmentKey(employee.id, date, slot);
  const result = async (response: Response) => {
    expect(response.status).toBe(200);
    return await response.json() as { rotation: ShiftRotation; preview: RotationPreview };
  };
  beforeEach(() => {
    db.data.set('shifts/' + shift.id, shift);
    db.data.set('shifts/' + night.id, night);
  });

  it('xem trước rồi ghi một ca vào đúng thứ và đúng thứ tự trong khoảng ngày đã chọn', async () => {
    const draft = { ...config, endDate: wednesday };
    const planned = await (await preview(draft)).json() as RotationPreview;
    expect(planned.days.map(row => [row.date, row.shifts.length])).toEqual([[start, 1], [tuesday, 0], [wednesday, 1]]);
    expect(await db.get(at(start))).toBeNull();
    expect((await save({ ...draft, weekdaysOff: [0, 1, 2, 3, 4, 5, 6] })).status).toBe(400);
    expect((await save({ ...draft, endDate: day })).status).toBe(400);
    expect((await save({ ...draft, slot: 4 })).status).toBe(400);
    const applied = await result(await save(draft));
    expect(applied.preview).toEqual(planned);
    expect(await db.get(at(start))).toMatchObject({ slot: 2, shiftId: shift.id, rotationId: employee.id });
    expect(await db.get(at(start, 1))).toBeNull();
    expect(await db.get(at(tuesday))).toBeNull();
    expect(await db.get(at(friday))).toBeNull();
    const history = await api('/employee/history?from=' + start + '&to=' + friday);
    expect(await history.json()).toMatchObject({ assignments: [{ date: start, slot: 2 }, { date: wednesday, slot: 2 }] });
  });

  it('giữ ca tay, ca đã chấm và ca gỡ tay khi chỉnh lịch hoặc chạy Cron lại', async () => {
    const draft = { ...config, weekdaysOff: [] };
    const manual = assignmentFor(shift, employee.id, start, 1);
    db.data.set(at(start, 1), manual);
    const { rotation } = await result(await save(draft));
    const locked = assignmentFor(shift, employee.id, tuesday, config.slot);
    db.data.set('attendance/' + locked.id, calculate(locked, locked.startsAt, locked.endsAt));
    const requested = assignmentKey(employee.id, wednesday, config.slot);
    db.data.set('attendanceRequests/' + requested, { status: 'pending' });
    expect((await api('/admin/assignments/' + assignmentKey(employee.id, thursday, config.slot), { method: 'DELETE', as: 'adm' })).status).toBe(200);
    const updated = await result(await save({ ...draft, shiftId: night.id }, rotation.revision));
    expect(updated.preview.days.find(row => row.date === start)?.issue).toMatch(/phân tay/);
    expect(updated.preview.days.find(row => row.date === start)?.issue).toMatch(/ca qua đêm/);
    expect(updated.preview.days.find(row => row.date === tuesday)?.issue).toMatch(/chấm công/);
    expect(await db.get(at(start, 1))).toEqual(manual);
    expect(await db.get(at(start))).toBeNull();
    expect(await db.get(at(tuesday))).toMatchObject({ shiftId: shift.id });
    expect(await db.get(at(wednesday))).toMatchObject({ shiftId: shift.id });
    expect(await db.get(at(thursday))).toBeNull();
    await runRotations(db, instant(start, '02:00'), true);
    expect(await db.get(at(thursday))).toBeNull();
  });

  it('bỏ qua nghỉ đã duyệt và gỡ ca khi có đơn nghỉ duyệt sau khi phân', async () => {
    db.data.set('notificationDaysOff/' + assignmentKey(employee.id, start), { status: 'approved' });
    await result(await save());
    expect(await db.get(at(start))).toBeNull();
    expect(await db.get(at(wednesday))).toMatchObject({ shiftId: shift.id });
    const request = await api('/employee/leave', { data: { date: wednesday, reason: 'Xin nghỉ để giải quyết việc riêng.' } });
    expect(request.status).toBe(201);
    const leave = await request.json() as LeaveRequest;
    expect((await api('/admin/leave-requests/' + leave.id, { as: 'adm', data: {
      approve: true, reason: 'Đã xác nhận lịch nghỉ.', expectedCreatedAt: leave.createdAt,
    } })).status).toBe(200);
    await runRotations(db, instant(start, '02:00'), true);
    expect(await db.get(at(wednesday))).toBeNull();
    expect(await db.get(at(friday))).toMatchObject({ shiftId: shift.id });
  });

  it('bổ sung 30 ngày tới khi Cron chạy và gỡ ca tương lai khi tắt lịch', async () => {
    const draft = { ...config, weekdaysOff: [] };
    const first = await result(await save(draft));
    const extended = dayOffset(day, 31);
    expect(await db.get(at(extended))).toBeNull();
    const afterMidnight = instant(dayOffset(day, 1), '00:05');
    await runRotations(db, afterMidnight, true);
    await runRotations(db, afterMidnight, true);
    expect(await db.get(at(extended))).toMatchObject({ shiftId: shift.id });
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'shift.fixed_schedule_generated' }] })).toHaveLength(1);
    vi.setSystemTime(new Date(instant(start, '09:00')));
    const disabled = await result(await save({ ...draft, enabled: false }, first.rotation.revision));
    expect(disabled.rotation.nextRunOn).toBeUndefined();
    expect(await db.get(at(start))).toMatchObject({ shiftId: shift.id });
    expect(await db.get(at(tuesday))).toBeNull();
    expect((await save(draft, first.rotation.revision)).status).toBe(409);
    await runRotations(db, instant(wednesday, '02:00'), true);
    expect(await db.get(at(extended))).toBeNull();
  });

  it('báo xung đột ca qua đêm và đối chiếu lại khi lưu sau bước xem trước', async () => {
    const plan = await (await preview(config)).json() as CheckedRotationPreview;
    expect(plan.days.find(row => row.date === start)?.shifts).toHaveLength(1);
    const adjacentNight = assignmentFor(night, employee.id, dayOffset(start, -1), 3);
    db.data.set('shiftAssignments/' + adjacentNight.id, adjacentNight);
    const stale = await save(config, null, plan.confirmation);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: 'SCHEDULE_PREVIEW_CHANGED' } });
    expect(await db.get('shiftRotations/' + employee.id)).toBeNull();
    expect(await db.get(at(wednesday))).toBeNull();
    const applied = await result(await save());
    expect(applied.preview.days.find(row => row.date === start)?.issue).toMatch(/ca qua đêm/);
    expect(await db.get(at(start))).toBeNull();
    expect(await db.get('shiftAssignments/' + adjacentNight.id)).toEqual(adjacentNight);
    const overnight = await result(await save({ ...config, shiftId: night.id }, applied.rotation.revision));
    expect(overnight.preview.days.find(row => row.date === wednesday)?.shifts[0]).toMatchObject({
      startsAt: instant(wednesday, night.start), endsAt: instant(thursday, night.end),
    });
  });

  it('nâng lịch cũ một ca thành nhiều ca và giữ ngoại lệ đúng phạm vi', async () => {
    const morning: Shift = { ...shift, id: 'morning', start: '06:00', end: '07:30' };
    const evening: Shift = { ...shift, id: 'evening', start: '18:00', end: '21:00' };
    db.data.set('shifts/' + morning.id, morning);
    db.data.set('shifts/' + evening.id, evening);
    const initial = await result(await save(config));
    const firstSlot = assignmentFor(morning, employee.id, start);
    db.data.set(at(start, 1), firstSlot);
    db.data.set('shiftRotationOverrides/' + assignmentKey(employee.id, friday), { date: friday });
    expect((await api('/admin/assignments/' + assignmentKey(employee.id, start, 2), { method: 'DELETE', as: 'adm' })).status).toBe(200);
    const draft: FixedScheduleConfig = {
      mode: 'fixed', startDate: start, endDate: friday, enabled: true, weekdaysOff: [0, 6], daysOff: [],
      slots: [{ slot: 1, shiftId: morning.id }, { slot: 2, shiftId: shift.id }, { slot: 3, shiftId: evening.id }],
    };
    const overlap: FixedScheduleConfig = { ...draft, slots: [{ slot: 1, shiftId: shift.id }, { slot: 2, shiftId: shift.id }] };
    expect((await preview(overlap)).status).toBe(409);
    expect((await preview({ ...draft, slots: [{ slot: 1, shiftId: morning.id }, { slot: 1, shiftId: shift.id }] })).status).toBe(400);
    vi.setSystemTime(new Date(instant(start, '09:00')));
    const saved = await result(await save(draft, initial.rotation.revision));
    expect(saved.preview.days.find(row => row.date === start)?.changes.map(change => change.action)).toEqual(['keep', 'skip', 'add']);
    expect(await db.get(at(start, 1))).toEqual(firstSlot);
    expect(await db.get(at(start))).toBeNull();
    expect(await db.get(at(start, 3))).toMatchObject({ shiftId: evening.id });
    expect(await db.get(at(wednesday, 1))).toMatchObject({ shiftId: morning.id });
    expect(await db.get(at(wednesday, 2))).toMatchObject({ shiftId: shift.id });
    expect(await db.get(at(wednesday, 3))).toMatchObject({ shiftId: evening.id });
    expect(await db.get(at(friday, 1))).toBeNull();
    expect(await db.get(at(friday, 2))).toMatchObject({ shiftId: shift.id });
    expect(await db.get(at(friday, 3))).toBeNull();
  });

  it('yêu cầu tắt lịch đang áp dụng trước khi chuyển giữa ca cố định và A/B', async () => {
    const { rotation } = await result(await save());
    const ab: RotationConfig = { startDate: start, endDate: null, enabled: true, first: 'A',
      a: [shift.id, night.id], b: [shift.id, night.id], weekdaysOff: [0], daysOff: [] };
    expect((await preview(ab)).status).toBe(409);
    expect((await save(ab, rotation.revision)).status).toBe(409);
    const paused = await result(await save({ ...config, enabled: false }, rotation.revision));
    const changed = await result(await save(ab, paused.rotation.revision));
    expect(changed.rotation.config).toMatchObject({ first: 'A' });
    expect((await save(config, changed.rotation.revision)).status).toBe(409);
  });
});

describe('Đổi ngày ca đã phân', () => {
  const tomorrow = dayOffset(day, 1);
  const move = (path: string, date: string, expected: string, as: 'adm' | 'emp' = 'adm') =>
    api('/admin/assignments/' + path + '/reschedule', { as, data: { date, expected } });

  it('dịch ca qua đêm theo ngày Việt Nam và dùng thứ tự còn trống', async () => {
    const night = { id: 'night', name: 'Ca đêm đã phân', start: '22:00', end: '06:00', graceMinutes: 7 };
    const source = assignmentFor(night, employee.id, day, 2);
    const occupied = assignmentFor({ ...night, id: 'day', start: '10:00', end: '12:00' }, employee.id, tomorrow, 2);
    db.data.set('shiftAssignments/' + source.id, source);
    db.data.set('shiftAssignments/' + occupied.id, occupied);
    const expected = adjustmentBaseVersion(source, null);
    expect((await move(source.id, tomorrow, expected, 'emp')).status).toBe(403);
    const result = await move(source.id, tomorrow, expected);
    expect(result.status).toBe(200);
    const id = assignmentKey(employee.id, tomorrow);
    expect(await result.json()).toMatchObject({ id, date: tomorrow, slot: 1, name: source.name, graceMinutes: 7,
      startsAt: instant(tomorrow, '22:00'), endsAt: instant(dayOffset(tomorrow, 1), '06:00') });
    expect(await db.get('shiftAssignments/' + source.id)).toBeNull();
    expect(await db.get('shiftAssignments/' + occupied.id)).toEqual(occupied);
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'shift.rescheduled' }] }))
      .toMatchObject([{ actor: admin.id, target: id }]);
  });

  it('giữ ca cũ khi trùng ca qua nửa đêm, có giờ chấm hoặc có yêu cầu chờ', async () => {
    const night = { id: 'night', name: 'Ca đêm', start: '22:00', end: '09:00', graceMinutes: 0 };
    const overlapping = assignmentFor(night, employee.id, day, 2);
    db.data.set('shiftAssignments/' + overlapping.id, overlapping);
    const expected = adjustmentBaseVersion(assignment, null);
    expect((await move(assignment.id, tomorrow, 'outdated')).status).toBe(409);
    expect((await move(assignment.id, tomorrow, expected)).status).toBe(409);
    db.data.delete('shiftAssignments/' + overlapping.id);
    db.data.set('attendance/' + assignment.id, calculate(assignment, now, null));
    expect((await move(assignment.id, tomorrow, expected)).status).toBe(409);
    db.data.delete('attendance/' + assignment.id);
    const request = { assignmentId: assignment.id, checkIn: now, checkOut: null, reason: 'Chờ đối chiếu giờ vào.' };
    expect((await api('/employee/adjustments', { data: request })).status).toBe(201);
    expect((await move(assignment.id, tomorrow, expected)).status).toBe(409);
    expect(await db.get('shiftAssignments/' + assignment.id)).toEqual(assignment);
    expect(await db.get('shiftAssignments/' + assignmentKey(employee.id, tomorrow))).toBeNull();
  });
});
const setPolicy = (values: Partial<typeof defaults>, expectedPolicy = defaults) =>
  api('/admin/settings', { as: 'adm', method: 'PUT', data: { attendancePolicy: { ...defaults, ...values }, expectedPolicy } });

describe('Chính sách chấm công', () => {
  it('chỉ admin được lưu, kiểm tra toàn bộ giới hạn và chống ghi đè cấu hình cũ', async () => {
    expect((await api('/admin/settings', { method: 'PUT', data: { attendancePolicy: defaults, expectedPolicy: defaults } })).status).toBe(403);
    for (const values of [{ earlyCheckInMinutes: -1 }, { earlyCheckInMinutes: 241 }, { breakMinutes: 0 },
      { breakMinutes: 90.5 }, { lateCheckOutMinutes: 481 }]) expect((await setPolicy(values)).status).toBe(400);
    const policy = { ...defaults, earlyCheckInMinutes: 15, lateCheckOutMinutes: 30 };
    expect((await setPolicy(policy)).status).toBe(200);
    expect((await setPolicy({ breakMinutes: 90 })).status).toBe(409);
    expect((await api('/admin/settings', { as: 'adm', method: 'PUT', data: { flexibleBreakEnabled: true } })).status).toBe(200);
    expect(await db.get('workplaces/main')).toMatchObject({ attendancePolicy: policy, flexibleBreakEnabled: true });
    expect(await db.get('workplaces/main')).not.toHaveProperty('expectedPolicy');
    expect((await setPolicy(defaults, policy)).status).toBe(200);
  });
  it('áp dụng mốc vào và ra ở cả bước cấp challenge và ghi công, giữ chính sách ngày đang làm', async () => {
    const policy = { ...defaults, earlyCheckInMinutes: 15, lateCheckOutMinutes: 30 };
    expect((await setPolicy(policy)).status).toBe(200);
    const at = (time: string) => vi.setSystemTime(new Date(instant(day, time)));
    at('07:44');
    expect((await api('/employee/punch/options', { data: { action: 'in' } })).status).toBe(409);
    at('07:45');
    expect((await finish(await makeChallenge())).status).toBe(200);
    expect((await setPolicy(defaults, policy)).status).toBe(200);
    at('17:30');
    const challenge = await makeChallenge('out');
    at('17:31');
    expect((await finish(challenge)).status).toBe(409);
    expect(await db.get('attendance/' + assignment.id)).toMatchObject({ checkOut: null, policy });
  });
});
describe('Chấm công nhiều ca', () => {
  const morning: Shift = { id: 'morning', name: 'Ca sáng', start: '08:00', end: '12:00', graceMinutes: 5 };
  const afternoon: Shift = { id: 'afternoon', name: 'Ca chiều', start: '14:00', end: '18:00', graceMinutes: 5 };
  const night: Shift = { id: 'night', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 5 };
  const afternoonKey = assignmentKey(employee.id, day, 2);
  const tomorrow = dayOffset(day, 1);
  const assign = (shiftId: string, slot?: number, date = day) =>
    api('/admin/assignments', { as: 'adm', data: { userId: employee.id, date, shiftId, slot } });
  const clock = (time: string, date = day) => vi.setSystemTime(new Date(instant(date, time)));
  async function punchAt(action: Action, time: string, date = day) {
    clock(time, date);
    const response = await finish(await makeChallenge(action));
    expect(response.status).toBe(200);
    return (await response.json() as { record: Attendance }).record;
  }
  beforeEach(async () => {
    for (const shift of [morning, afternoon, night]) db.data.set('shifts/' + shift.id, shift);
    expect((await assign(morning.id)).status).toBe(201);
    expect((await assign(afternoon.id, 2)).status).toBe(201);
  });
  it('ghi đủ bốn lượt cho hai ca và lấy toàn bộ khóa trong một batch', async () => {
    const batch = vi.spyOn(db, 'getMany');
    const home = await api('/employee/home');
    expect(await home.json()).toMatchObject({ assignments: [{ id: assignment.id, slot: 1 }, { id: afternoonKey, slot: 2 }] });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][0]).toHaveLength(29);
    expect(batch.mock.calls[0][0]).toContain('workplaces/main');
    expect(batch.mock.calls[0][0]).toContain('notificationDaysOff/emp~' + day);
    expect(await punchAt('in', '07:50')).toMatchObject({ id: assignment.id, assignmentId: assignment.id, checkOut: null });
    expect(await punchAt('out', '12:00')).toMatchObject({ id: assignment.id, workedMinutes: 240 });
    expect(await punchAt('in', '13:10')).toMatchObject({ id: afternoonKey, assignmentId: afternoonKey, checkOut: null });
    expect(await punchAt('out', '18:00')).toMatchObject({ id: afternoonKey, workedMinutes: 240 });
    expect(await db.query('attendance')).toHaveLength(2);
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'attendance.in' }] })).toHaveLength(2);
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'attendance.out' }] })).toHaveLength(2);
    expect((await assign(afternoon.id, 2)).status).toBe(409);
    expect((await api('/admin/assignments/' + afternoonKey, { as: 'adm', method: 'DELETE' })).status).toBe(409);
  });

  it('chặn ca còn sót trong ngày nghỉ cũ và vẫn cho chấm ra ca đêm của ngày trước', async () => {
    const late = { ...afternoon, start: '08:00', end: '12:00' };
    expect((await assign(night.id, 3)).status).toBe(201);
    const tomorrowShift = assignmentFor(late, employee.id, tomorrow);
    db.data.set('shiftAssignments/' + tomorrowShift.id, tomorrowShift);
    db.data.set('notificationDaysOff/' + tomorrowShift.id, { status: 'approved' });
    await punchAt('in', '22:00');
    expect(await punchAt('out', '06:00', tomorrow)).toMatchObject({ date: day, workedMinutes: 480 });
    clock('07:45', tomorrow);
    expect((await api('/employee/punch/options', { data: { action: 'in' } })).status).toBe(409);
    expect(await (await api('/employee/home')).json()).toMatchObject({ action: null, currentAssignment: null });
    clock('12:15', tomorrow);
    const adjustment = { assignmentId: tomorrowShift.id, checkIn: instant(tomorrow, '08:00'),
      checkOut: instant(tomorrow, '12:00'), reason: 'Cần đối chiếu giờ công.' };
    expect((await api('/employee/adjustments', { data: adjustment })).status).toBe(409);
    expect((await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: { ...adjustment, expected: null } })).status).toBe(409);
    expect(await db.get('attendance/' + tomorrowShift.id)).toBeNull();
  });
  it('từ chối ca trùng giờ cùng ngày và theo cả hai hướng qua nửa đêm', async () => {
    const early = { ...morning, id: 'early', start: '05:00', end: '07:00' };
    db.data.set('shifts/' + early.id, early);
    expect((await assign(afternoon.id, 3)).status).toBe(409);
    expect((await assign(early.id, 2, tomorrow)).status).toBe(201);
    expect((await assign(night.id, 3)).status).toBe(409);
    expect((await api('/admin/assignments/' + assignmentKey(employee.id, tomorrow, 2), { as: 'adm', method: 'DELETE' })).status).toBe(200);
    expect(await (await assign(night.id, 3)).json()).toMatchObject({ id: assignmentKey(employee.id, day, 3), slot: 3 });
    expect((await assign(early.id, 3, tomorrow)).status).toBe(409);
    expect((await assign(early.id, 4, tomorrow)).status).toBe(400);
  });
  it('không ghi đè ô ca đã có khi hai lượt tạo cạnh tranh', async () => {
    const data = { userId: employee.id, date: day, shiftId: night.id, slot: 3, createOnly: true };
    const responses = await Promise.all([1, 2].map(() => api('/admin/assignments', { as: 'adm', data })));
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    expect((await assign(night.id, 3)).status).toBe(201);
  });
  it('hết ưu tiên ca sáng khi mở chấm vào ca chiều và lưu quên ra cùng lượt vào', async () => {
    await punchAt('in', '08:00');
    clock('12:59');
    expect(await (await api('/employee/home')).json()).toMatchObject({ action: 'out', currentAssignment: { id: assignment.id } });
    const oldChallenge = await makeChallenge('out');
    clock('13:00');
    expect((await finish(oldChallenge)).status).toBe(409);
    const historyPath = '/employee/history?from=' + day + '&to=' + day;
    expect(await (await api(historyPath)).json()).toMatchObject({ records: [{ id: assignment.id, checkOut: null, missingOut: true }] });
    expect(await db.get('attendance/' + assignment.id)).not.toHaveProperty('missingOut');
    expect(await punchAt('in', '13:00')).toMatchObject({ id: afternoonKey, checkOut: null });
    expect(await db.get('attendance/' + assignment.id)).toMatchObject({ checkOut: null, missingOut: true, workedMinutes: 0 });
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'attendance.missing_out' }] }))
      .toMatchObject([{ target: assignment.id, detail: afternoonKey }]);
    expect(await punchAt('out', '14:30')).toMatchObject({ id: afternoonKey, workedMinutes: 30 });
    expect((await api('/employee/punch/options', { data: { action: 'out' } })).status).toBe(409);
  });
  const forgot = (checkIn: string, checkOut: string | null = instant(day, '12:00')) => ({
    assignmentId: assignment.id, checkIn, checkOut, reason: 'Tôi nghỉ lúc 12 giờ.', forgotCheckout: true,
  });
  const reviewForgot = (approve = true) => api('/admin/attendance-requests/' + assignment.id,
    { as: 'adm', data: { approve, reason: 'Đã kiểm tra giờ nghỉ.' } });
  it('báo quên ra không tự ghi công, chuyển ca vẫn duyệt được đúng ca đầu', async () => {
    const morning = await punchAt('in', '08:00');
    clock('12:25');
    const data = forgot(morning.checkIn);
    expect((await api('/employee/adjustments', { data })).status).toBe(201);
    expect((await api('/employee/adjustments', { data })).status).toBe(409);
    expect(await db.get('attendance/' + assignment.id)).toEqual(morning);
    expect(await (await api('/employee/home')).json()).toMatchObject({
      action: 'out', pendingCheckout: { id: assignment.id, checkOut: data.checkOut, forgotCheckout: true },
    });
    const afternoon = await punchAt('in', '13:00');
    expect(await db.get('attendance/' + morning.id)).toMatchObject({ missingOut: true, checkOut: null, workedMinutes: 0 });
    expect((await reviewForgot()).status).toBe(200);
    expect(await db.get('attendance/' + morning.id)).toMatchObject({ checkOut: data.checkOut, workedMinutes: 240, adjusted: true });
    expect(await db.get('attendance/' + afternoon.id)).toEqual(afternoon);
    expect(await (await api('/employee/home')).json()).not.toHaveProperty('pendingCheckout');
    expect((await reviewForgot()).status).toBe(409);
  });
  it('khóa giờ vào, chặn giờ ra trống, sai thứ tự, tương lai, sai thiết bị và gửi trước khi hết ca', async () => {
    const { checkIn } = await punchAt('in', '08:00');
    const send = (data: object) => api('/employee/adjustments', { data });
    clock('11:59');
    expect((await send(forgot(checkIn, instant(day, '11:00')))).status).toBe(409);
    clock('12:25');
    expect((await send(forgot(checkIn, null))).status).toBe(400);
    expect((await send(forgot(checkIn, checkIn))).status).toBe(409);
    expect((await send(forgot(instant(day, '08:01')))).status).toBe(409);
    expect((await send(forgot(checkIn, instant(day, '12:26')))).status).toBe(409);
    expect((await api('/employee/adjustments', { data: forgot(checkIn), proof: null })).status).toBe(403);
    expect(await db.get('attendanceRequests/' + assignment.id)).toBeNull();
  });
  it('bổ sung sau khi vào ca sau, chặn khai giờ ra muộn hơn lượt vào đã ghi', async () => {
    const first = await punchAt('in', '08:00');
    await punchAt('in', '13:00');
    clock('13:10');
    expect((await api('/employee/adjustments', { data: forgot(first.checkIn, instant(day, '13:05')) })).status).toBe(409);
    expect((await api('/employee/adjustments', { data: forgot(first.checkIn) })).status).toBe(201);
    expect((await reviewForgot()).status).toBe(200);
    expect(await db.get('attendance/' + first.id)).toMatchObject({ workedMinutes: 240, adjusted: true });
  });
  it('từ chối không sửa giờ, yêu cầu mới không ghi đè lượt ra thật', async () => {
    const first = await punchAt('in', '08:00');
    const data = forgot(first.checkIn);
    clock('12:01');
    expect((await api('/employee/adjustments', { data })).status).toBe(201);
    expect((await reviewForgot(false)).status).toBe(200);
    expect(await db.get('attendance/' + first.id)).toEqual(first);
    expect((await api('/employee/adjustments', { data })).status).toBe(201);
    const recorded = await punchAt('out', '12:15');
    expect((await reviewForgot()).status).toBe(409);
    expect(await db.get('attendance/' + first.id)).toEqual(recorded);
  });
  it('gửi và duyệt theo đúng mã ca, kể cả yêu cầu ca 1 cũ', async () => {
    clock('18:30');
    const draft = { assignmentId: afternoonKey, checkIn: instant(day, '14:00'), checkOut: instant(day, '18:00'), reason: 'Thiếu lượt đã chấm.' };
    const submit = await api('/employee/adjustments', { data: draft });
    expect(submit.status).toBe(201);
    expect(await submit.json()).toMatchObject({ id: afternoonKey, date: day });
    expect((await api('/employee/adjustments', { data: draft })).status).toBe(409);
    const morningDraft = { assignmentId: assignment.id, checkIn: instant(day, '08:00'), checkOut: instant(day, '12:00'), reason: draft.reason };
    expect((await api('/employee/adjustments', { data: morningDraft })).status).toBe(201);
    expect((await api('/admin/attendance/another-employee', { as: 'adm', method: 'PUT', data: { ...draft, expected: null } })).status).toBe(404);
    const direct = await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: { ...draft, checkOut: instant(day, '17:30'), expected: null } });
    expect(await direct.json()).toMatchObject({ id: afternoonKey, workedMinutes: 210, adjusted: true });
    expect(await db.get('attendance/' + assignment.id)).toBeNull();
    const decision = { as: 'adm', data: { approve: true, reason: 'Đã đối chiếu giờ làm.' } } as const;
    expect((await api('/admin/attendance-requests/' + afternoonKey, decision)).status).toBe(409);
    expect((await api('/admin/attendance-requests/' + afternoonKey, { as: 'adm', data: { ...decision.data, approve: false } })).status).toBe(200);
    expect((await api('/employee/adjustments', { data: draft })).status).toBe(201);
    expect((await api('/admin/attendance-requests/' + afternoonKey, decision)).status).toBe(200);
    expect(await db.get('attendance/' + afternoonKey)).toMatchObject({ checkOut: draft.checkOut, workedMinutes: 240 });
    const { slot, ...legacy } = assignmentFor(morning, employee.id, day);
    expect(slot).toBe(1);
    db.data.set('shiftAssignments/' + legacy.id, legacy);
    expect((await api('/admin/attendance-requests/' + legacy.id, decision)).status).toBe(200);
    expect(await db.get('attendance/' + legacy.id)).toMatchObject({ assignmentId: legacy.id, workedMinutes: 240 });
    expect(await db.get('shiftAssignments/' + legacy.id)).not.toHaveProperty('slot');
    const history = await api('/employee/history?from=' + day + '&to=' + day);
    expect(await history.json()).toMatchObject({ assignments: [{ id: legacy.id, slot: 1 }, { id: afternoonKey, slot: 2 }] });
  });
  it('giữ giờ ra đã chấm sau khi gửi yêu cầu, cả với dữ liệu đang chờ kiểu cũ', async () => {
    await punchAt('in', '08:15');
    const draft = { assignmentId: assignment.id, checkIn: instant(day, '08:00'), checkOut: null, reason: 'Sửa giờ vào buổi sáng.' };
    expect((await api('/employee/adjustments', { data: draft })).status).toBe(201);
    const { baseVersion, ...legacy } = (await db.get<AttendanceRequest>('attendanceRequests/' + assignment.id))!;
    expect(baseVersion).toBeDefined();
    const recorded = await punchAt('out', '12:00');
    const review = () => api('/admin/attendance-requests/' + assignment.id, { as: 'adm',
      data: { approve: true, reason: 'Xem lại giờ công.' } });
    expect((await review()).status).toBe(409);
    db.data.set('attendanceRequests/' + assignment.id, legacy);
    expect((await review()).status).toBe(409);
    expect(await db.get('attendance/' + assignment.id)).toEqual(recorded);
    expect(await db.get('attendanceRequests/' + assignment.id)).toMatchObject({ status: 'pending' });
  });
  it('giữ lịch khi có yêu cầu chờ và còn duyệt được ca cũ chưa có lượt chấm', async () => {
    const draft = { assignmentId: assignment.id, checkIn: instant(day, '08:00'), checkOut: instant(day, '10:00'), reason: 'Thiếu cả hai lượt.' };
    expect((await api('/employee/adjustments', { data: draft })).status).toBe(201);
    expect((await api('/admin/assignments/' + assignment.id, { as: 'adm', method: 'DELETE' })).status).toBe(409);
    expect((await assign(morning.id)).status).toBe(409);
    db.data.set('attendanceRequests/' + assignment.id, { ...draft, id: assignment.id, userId: employee.id, date: day, createdAt: now, status: 'pending' });
    expect((await api('/admin/attendance-requests/' + assignment.id, { as: 'adm',
      data: { approve: true, reason: 'Đối chiếu bảng công.' } })).status).toBe(200);
    expect(await db.get('attendance/' + assignment.id)).toMatchObject({ checkOut: draft.checkOut, workedMinutes: 120 });
  });
  it('chỉ quản trị viên được sửa và xóa giờ đã ghi khi bản ghi còn khớp', async () => {
    const path = '/admin/attendance/' + assignment.id;
    const oldTimes = { checkIn: instant(day, '08:00'), checkOut: instant(day, '10:00') };
    const newTimes = { ...oldTimes, checkOut: instant(day, '10:15') };
    const reason = 'Đối chiếu lại giờ làm.';
    db.data.set('attendance/' + assignment.id, calculate(assignment, oldTimes.checkIn, oldTimes.checkOut));
    const edit = { assignmentId: assignment.id, ...newTimes, reason, expected: oldTimes };
    const missingExpected = { assignmentId: assignment.id, ...oldTimes, checkOut: null, reason };
    expect((await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: missingExpected })).status).toBe(400);
    expect((await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: { ...missingExpected, expected: null } })).status).toBe(409);
    expect(await db.get('attendance/' + assignment.id)).toMatchObject(oldTimes);
    const remove = { method: 'DELETE', data: { reason, expected: oldTimes } };
    expect((await api(path, remove)).status).toBe(403);
    expect((await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: edit })).status).toBe(200);
    expect((await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: edit })).status).toBe(409);
    expect((await api(path, { as: 'adm', ...remove })).status).toBe(409);
    expect(await db.get('attendance/' + assignment.id)).toMatchObject(newTimes);
    expect((await api('/employee/adjustments', { data: { assignmentId: assignment.id, ...newTimes, reason } })).status).toBe(201);
    expect((await api(path, { as: 'adm', method: 'DELETE', data: { reason, expected: newTimes } })).status).toBe(200);
    expect(await db.get('attendance/' + assignment.id)).toBeNull();
    expect(await db.get('shiftAssignments/' + assignment.id)).toMatchObject({ id: assignment.id });
    expect(await db.get('attendanceRequests/' + assignment.id)).toMatchObject({ status: 'rejected' });
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'attendance.deleted' }] }))
      .toMatchObject([{ actor: admin.id, target: assignment.id, detail: expect.stringContaining(reason) }]);
  });
  it('chặn điều chỉnh chồng giờ trong ngày, kể cả khi ghi đồng thời', async () => {
    clock('20:00');
    const direct = async (assignmentId: string, checkIn: string, checkOut: string) => {
      const prior = await db.get<Attendance>('attendance/' + assignmentId);
      return api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: { assignmentId,
        checkIn: instant(day, checkIn), checkOut: instant(day, checkOut), reason: 'Chốt lại giờ làm.',
        expected: prior ? { checkIn: prior.checkIn, checkOut: prior.checkOut } : null } });
    };
    const results = await Promise.all([direct(assignment.id, '08:00', '15:00'), direct(afternoonKey, '14:00', '18:00')]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect(await db.query('attendance')).toHaveLength(1);
    expect((await direct(assignment.id, '08:00', '14:00')).status).toBe(200);
    expect((await direct(afternoonKey, '13:55', '18:00')).status).toBe(200);
  });
  it('kiểm tra giao nhau qua nửa đêm khi duyệt yêu cầu', async () => {
    expect((await assign(night.id, 3)).status).toBe(201);
    expect((await assign(morning.id, 1, tomorrow)).status).toBe(201);
    const nightKey = assignmentKey(employee.id, day, 3);
    const nextKey = assignmentKey(employee.id, tomorrow);
    await punchAt('in', '22:00');
    const next = await punchAt('in', '07:00', tomorrow);
    expect(next.id).toBe(nextKey);
    await punchAt('out', '12:00', tomorrow);
    const draft = { assignmentId: nightKey, checkIn: instant(day, '22:00'), checkOut: instant(tomorrow, '09:00'), reason: 'Bổ sung giờ ra ca đêm.' };
    expect((await api('/employee/adjustments', { data: draft })).status).toBe(201);
    const review = await api('/admin/attendance-requests/' + nightKey, { as: 'adm',
      data: { approve: true, reason: 'Xem lại giờ công.' } });
    expect(review.status).toBe(409);
    expect(await review.json()).toMatchObject({ error: { message: expect.stringContaining('trùng với ca khác') } });
    expect(await db.get('attendance/' + nightKey)).toMatchObject({ checkOut: null, missingOut: true });
  });
  it('chặn điều chỉnh chồng lên ca đang làm để nhân viên vẫn có thể chấm ra', async () => {
    await punchAt('in', '14:00');
    clock('15:00');
    const newRow = { assignmentId: assignment.id, checkIn: instant(day, '08:00'), checkOut: instant(day, '15:00'), reason: 'Đã xác nhận giờ làm.' };
    const response = await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: { ...newRow, expected: null } });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { message: expect.stringContaining('ca đang mở') } });
    expect(await punchAt('out', '18:00')).toMatchObject({ id: afternoonKey, workedMinutes: 240 });
  });
  it('không tạo giờ trùng khi một ca cũ mở được chấm ra sau bản ghi điều chỉnh đã đóng', async () => {
    await punchAt('in', '08:00');
    clock('15:00');
    const newRow = { assignmentId: afternoonKey, checkIn: instant(day, '14:00'), checkOut: instant(day, '15:00'), reason: 'Đã xác nhận giờ làm.' };
    expect((await api('/admin/attendance/emp', { as: 'adm', method: 'PUT', data: { ...newRow, expected: null } })).status).toBe(200);
    const prior = await db.get<Attendance>('attendance/' + assignment.id);
    db.data.set('attendance/' + assignment.id, { ...prior, checkOut: null });
    // Simulate a legacy open row past its normal supersession point, with only its stored interval relevant.
    db.data.delete('shiftAssignments/' + afternoonKey);
    expect((await finish(await makeChallenge('out'))).status).toBe(409);
    expect(await db.get('attendance/' + assignment.id)).toMatchObject({ checkOut: null });
  });
  it('chấm vào ca đêm thứ ba và ra vào sáng hôm sau bằng cùng mã ca', async () => {
    expect((await assign(night.id, 3)).status).toBe(201);
    expect((await assign(morning.id, 1, tomorrow)).status).toBe(201);
    const nightKey = assignmentKey(employee.id, day, 3);
    expect(await punchAt('in', '21:55')).toMatchObject({ id: nightKey, date: day });
    expect(await punchAt('out', '06:30', tomorrow)).toMatchObject({ id: nightKey, date: day, workedMinutes: 510 });
    expect(await punchAt('in', '07:05', tomorrow)).toMatchObject({ id: assignmentKey(employee.id, tomorrow), date: tomorrow });
  });
});
describe('Phân ca theo khung linh hoạt', () => {
  const first: Shift = { id: 'flex-first', name: 'Ca đầu', start: '06:00', end: '11:00', graceMinutes: 5,
    flex: { action: 'out', from: '10:30', to: '11:30' } };
  const second: Shift = { id: 'flex-second', name: 'Ca giữa', start: '13:00', end: '16:00', graceMinutes: 0,
    flex: { action: 'in', from: '12:30', to: '13:30' } };
  const middleKey = assignmentKey(employee.id, day, 2);
  const toggle = (value: boolean) => api('/admin/settings', { as: 'adm', method: 'PUT', data: { flexibleBreakEnabled: value } });
  function saveTemplate(template: Shift) {
    const { id, ...data } = template;
    return api('/admin/shifts/' + id, { as: 'adm', method: 'PUT', data });
  }
  const assign = (shift: Shift, slot: number) =>
    api('/admin/assignments', { as: 'adm', data: { userId: employee.id, date: day, shiftId: shift.id, slot } });
  const clock = (time: string) => vi.setSystemTime(new Date(instant(day, time)));
  async function punchAt(action: Action, time: string) {
    clock(time);
    const response = await finish(await makeChallenge(action));
    expect(response.status).toBe(200);
    return (await response.json() as { record: Attendance }).record;
  }
  async function assignPair() {
    expect((await toggle(true)).status).toBe(200);
    expect((await assign(first, 1)).status).toBe(201);
    expect((await assign(second, 2)).status).toBe(201);
  }
  beforeEach(() => {
    for (const template of [first, second]) db.data.set('shifts/' + template.id, template);
  });

  it('bật chủ động, từ chối khung chồng nhau và vẫn ghi đủ bốn lượt sau khi tạm dừng', async () => {
    expect((await saveTemplate(first)).status).toBe(409);
    expect((await assign(second, 2)).status).toBe(409);
    await assignPair();
    expect((await assign(second, 3)).status).toBe(409);
    const overlapping: Shift = { ...first, flex: { action: 'out', from: '10:30', to: '12:30' } };
    expect((await saveTemplate(overlapping)).status).toBe(200);
    expect((await assign(overlapping, 1)).status).toBe(409);
    expect(await punchAt('in', '05:55')).toMatchObject({ id: assignment.id });
    clock('10:29');
    expect((await api('/employee/punch/options', { data: { action: 'out' } })).status).toBe(409);
    expect((await toggle(false)).status).toBe(200);
    expect(await punchAt('out', '10:50')).toMatchObject({ id: assignment.id, workedMinutes: 290, earlyMinutes: 0 });
    clock('12:29');
    expect((await api('/employee/punch/options', { data: { action: 'in' } })).status).toBe(409);
    expect(await punchAt('in', '12:55')).toMatchObject({ id: middleKey, lateMinutes: 0 });
    expect(await punchAt('out', '16:00')).toMatchObject({ id: middleKey, workedMinutes: 185 });
    expect(await db.query('attendance')).toHaveLength(2);
    expect((await assign(second, 2)).status).toBe(409);
  });

  it('chấm ca giữa khi ca đầu thiếu giờ ra và không cho ghi đè bằng challenge cũ', async () => {
    await assignPair();
    await punchAt('in', '06:00');
    clock('11:30');
    const old = await makeChallenge('out');
    clock('11:31');
    expect((await finish(old)).status).toBe(409);
    expect(await punchAt('in', '12:30')).toMatchObject({ id: middleKey });
    expect(await db.get('attendance/' + assignment.id)).toMatchObject({ missingOut: true, checkOut: null });
  });

  async function byPunchPair() {
    await toggle(true);
    for (const template of [first, second]) {
      const { id, ...data } = template;
      expect((await api('/admin/shifts/' + id, { as: 'adm', method: 'PUT',
        data: { ...data, flex: { action: template.flex?.action } } })).status).toBe(200);
    }
    const a = await (await assign(first, 1)).json() as Assignment;
    const b = await (await assign(second, 2)).json() as Assignment;
    return { a, b };
  }
  async function reportFirst() {
    expect((await setPolicy({ allowPendingCheckout: true })).status).toBe(200);
    const pair = await byPunchPair();
    const row = await punchAt('in', '06:00');
    clock('11:15');
    const data = { assignmentId: row.id, checkIn: row.checkIn, checkOut: instant(day, '10:30'),
      reason: 'Quên chấm ra khi nghỉ.', forgotCheckout: true };
    expect((await api('/employee/adjustments', { data })).status).toBe(201);
    return pair;
  }
  it('cho vào ca giữa khi chờ duyệt, không tự đóng ca đầu, đối soát đúng sau duyệt', async () => {
    const { a, b } = await reportFirst();
    const after = await punchAt('in', '11:30');
    expect(after.id).toBe(b.id);
    expect(await db.get('attendance/' + a.id)).toMatchObject({ missingOut: true, workedMinutes: 0, checkOut: null });
    expect(await db.get('notificationBreaks/' + a.id)).toBeNull();
    expect((await api('/admin/attendance-requests/' + a.id, { as: 'adm',
      data: { approve: true, reason: 'Kiểm tra xong.' } })).status).toBe(200);
    const saved = await db.get<Attendance>('attendance/' + a.id);
    expect(flexibleBreakAfter(b, a, after, saved!)).toEqual({ minutes: 60, exceeded: false });
    expect(await db.get('attendance/' + b.id)).toEqual(after);
  });
  it('đọc lại yêu cầu khi xác minh, không cho dùng challenge sau khi admin từ chối', async () => {
    const { a, b } = await reportFirst();
    const challenge = await makeChallenge();
    expect((await api('/admin/attendance-requests/' + a.id, { as: 'adm',
      data: { approve: false, reason: 'Cần đối soát lại.' } })).status).toBe(200);
    expect((await finish(challenge)).status).toBe(409);
    expect(await db.get('attendance/' + b.id)).toBeNull();
    expect((await punchAt('in', '13:00')).id).toBe(b.id);
  });
  it('nghỉ 90 phút được vào đúng hạn, sau đó khóa khi admin chọn và giữ lịch nhắc theo ngày công', async () => {
    const policy = { ...defaults, breakMinutes: 90, allowOverlongBreak: false };
    expect((await setPolicy(policy)).status).toBe(200);
    const { a, b } = await byPunchPair();
    await punchAt('in', '06:00');
    await punchAt('out', '11:00');
    expect(await db.get('notificationBreaks/' + a.id)).toMatchObject({ dueAt: instant(day, '12:30') });
    expect((await setPolicy(defaults, policy)).status).toBe(200);
    clock('12:30');
    const challenge = await makeChallenge();
    clock('12:31');
    expect((await finish(challenge)).status).toBe(409);
    expect((await api('/employee/punch/options', { data: { action: 'in' } })).status).toBe(409);
    expect(await db.get('attendance/' + b.id)).toBeNull();
  });

  it('quên ra ca linh hoạt không khởi động nghỉ giả, sau duyệt đối soát đúng 121 phút', async () => {
    const { a, b } = await byPunchPair();
    const before = await punchAt('in', '06:00');
    clock('12:59');
    const data = { assignmentId: a.id, checkIn: before.checkIn, checkOut: instant(day, '11:00'),
      reason: 'Quên chấm ra khi nghỉ.', forgotCheckout: true };
    expect((await api('/employee/adjustments', { data })).status).toBe(201);
    expect(await db.get('notificationBreaks/' + a.id)).toBeNull();
    expect(await (await api('/employee/home')).json()).toMatchObject({ action: 'out', currentAssignment: { id: a.id } });
    const after = await punchAt('in', '13:01');
    expect(after.id).toBe(b.id);
    expect((await api('/admin/attendance-requests/' + a.id, { as: 'adm',
      data: { approve: true, reason: 'Đã đối chiếu.' } })).status).toBe(200);
    const saved = await db.get<Attendance>('attendance/' + a.id);
    expect(saved).toMatchObject({ workedMinutes: 300, adjusted: true });
    expect(flexibleBreakAfter(b, a, after, saved!)).toEqual({ minutes: 121, exceeded: true });
    expect(await db.get('attendance/' + b.id)).toEqual(after);
  });
  it('để trống hai mốc, cho vào ca giữa theo lượt ra thực tế và ghi giờ dù nghỉ quá 120 phút', async () => {
    await toggle(true);
    for (const template of [first, second]) {
      const { id, ...data } = template;
      expect((await api('/admin/shifts/' + id, { as: 'adm', method: 'PUT',
        data: { ...data, flex: { action: template.flex?.action, from: '10:00' } } })).status).toBe(400);
      expect((await api('/admin/shifts/' + id, { as: 'adm', method: 'PUT',
        data: { ...data, flex: { action: template.flex?.action } } })).status).toBe(200);
    }
    const firstResponse = await assign(first, 1);
    const secondResponse = await assign(second, 2);
    expect([firstResponse.status, secondResponse.status]).toEqual([201, 201]);
    const morning = await firstResponse.json();
    const middle = await secondResponse.json();
    expect(middle).toMatchObject({ flex: { action: 'in', from: instant(day, '13:00'), to: instant(day, '16:00'), byPunch: true } });
    await punchAt('in', '05:55');
    expect((await api('/employee/punch/options', { data: { action: 'out' } })).status).toBe(409);
    const before = await punchAt('out', '09:45');
    expect(before).toMatchObject({ workedMinutes: 225, earlyMinutes: 0, overtimeMinutes: 0 });
    expect(await (await api('/employee/home')).json()).toMatchObject({ action: 'in', currentAssignment: { id: middleKey } });
    const after = await punchAt('in', '11:46');
    expect(after).toMatchObject({ id: middleKey, lateMinutes: 0 });
    expect(flexibleBreakAfter(middle, morning, after, before)).toEqual({ minutes: 121, exceeded: true });
    expect(await punchAt('out', '16:00')).toMatchObject({ workedMinutes: 254 });
  });

  it('tạm dừng bổ sung lịch lặp và tiếp tục tạo cả hai ca khi bật lại', async () => {
    await toggle(true);
    const start = dayOffset(day, 1);
    const draft: FixedScheduleConfig = { mode: 'fixed', slots: [{ slot: 1, shiftId: first.id }, { slot: 2, shiftId: second.id }],
      startDate: start, endDate: null, enabled: true, weekdaysOff: [], daysOff: [] };
    const path = '/admin/rotations/emp';
    expect((await api(path + '/preview', { as: 'adm', data: { ...draft, slots: [{ slot: 1, shiftId: first.id }] } })).status).toBe(409);
    expect((await confirmSchedule(path, draft, null)).status).toBe(200);
    const at = (offset: number, slot: number) => 'shiftAssignments/' + assignmentKey(employee.id, dayOffset(day, offset), slot);
    expect(await db.get(at(30, 2))).toMatchObject({ flex: { action: 'in' } });
    await toggle(false);
    await runRotations(db, instant(start, '01:00'));
    expect(await db.get(at(31, 1))).toBeNull();
    expect(await db.get(at(30, 2))).toMatchObject({ flex: { action: 'in' } });
    await toggle(true);
    await runRotations(db, instant(dayOffset(day, 2), '01:00'));
    expect(await db.get(at(31, 1))).toMatchObject({ flex: { action: 'out' } });
    expect(await db.get(at(31, 2))).toMatchObject({ flex: { action: 'in' } });
  });
});
describe('Chấm công và đổi thiết bị', () => {
  const nextFingerprint = 'changed-browser-123';
  const reverifyOptions = (opts: RequestOptions = {}) => api('/device/reverify/options', {
    method: 'POST', fingerprint: nextFingerprint, ...opts,
  });
  async function reverifyChallenge() {
    const response = await reverifyOptions();
    expect(response.status).toBe(200);
    const result = await response.json() as { challengeId: string; options: { allowCredentials: { id: string }[]; userVerification: string } };
    expect(result.options).toMatchObject({ allowCredentials: [{ id: 'b2xk' }], userVerification: 'required' });
    return result.challengeId;
  }
  const finishReverify = (challengeId: string, opts: RequestOptions = {}) => api('/device/reverify/finish', {
    data: { challengeId, response: assertion }, fingerprint: nextFingerprint, ...opts,
  });
  it('xác minh lại đúng thiết bị và chỉ cập nhật liên kết một lần', async () => {
    const old = await db.get<Device>('devices/dev');
    env.DEV_SOURCE_IP = '203.0.114.15';
    expect((await api('/employee/home', { fingerprint: nextFingerprint })).status).toBe(200);
    const challengeId = await reverifyChallenge();
    const [a, b] = await Promise.all([finishReverify(challengeId), finishReverify(challengeId)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await db.get('devices/dev')).toMatchObject({
      id: 'dev', state: 'active', secretHash: old?.secretHash, credentialKey: old?.credentialKey,
      fingerprintHash: await hmac(env, 'fingerprint', nextFingerprint),
    });
    expect(await db.get('webauthnCredentials/' + old?.credentialKey)).toMatchObject({ counter: 1 });
    expect(await (await api('/session', { fingerprint: nextFingerprint })).json()).toMatchObject({ deviceAccess: true, networkAllowed: false });
    expect((await api('/employee/punch/options', { fingerprint: nextFingerprint, data: { action: 'in' } })).status).toBe(403);
    expect(await db.query('attendance')).toHaveLength(0);
    expect(await db.query('deviceRequests')).toHaveLength(0);
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'device.fingerprint_refreshed' }] })).toHaveLength(1);
  });
  it('yêu cầu đúng tài khoản, mã liên kết, tín hiệu và passkey ban đầu', async () => {
    expect((await reverifyOptions({ proof: null })).status).toBe(403);
    expect((await reverifyOptions({ proof: '3'.repeat(64) })).status).toBe(403);
    expect((await reverifyOptions({ fingerprint })).status).toBe(409);
    const challengeId = await reverifyChallenge();
    expect((await finishReverify(challengeId, { proof: null })).status).toBe(403);
    expect((await finishReverify(challengeId, { as: 'adm' })).status).toBe(403);
    expect((await finishReverify(challengeId, { fingerprint: 'different-browser-321' })).status).toBe(403);
    expect((await finishReverify(challengeId, { data: { challengeId, response: { ...assertion, id: 'YWJj' } } })).status).toBe(403);
    expect(await db.get('authChallenges/' + challengeId)).not.toHaveProperty('usedAt');
    expect((await finishReverify(challengeId)).status).toBe(200);
  });
  it('chặn dùng challenge giữa hai luồng và khi thiết bị đã bị thu hồi', async () => {
    const punchChallenge = await makeChallenge();
    const challengeId = await reverifyChallenge();
    expect((await finishReverify(punchChallenge)).status).toBe(409);
    expect((await finish(challengeId)).status).toBe(403);
    expect(await db.query('attendance')).toHaveLength(0);
    expect((await api('/admin/devices/dev/revoke', { as: 'adm', data: { reason: 'Thiết bị không còn sử dụng.' } })).status).toBe(200);
    expect((await finishReverify(challengeId)).status).toBe(403);
    expect(await db.get('authChallenges/' + challengeId)).not.toHaveProperty('usedAt');
  });
  it('chặn phiên xác minh đã hết hạn', async () => {
    const challengeId = await reverifyChallenge();
    vi.setSystemTime(new Date(Date.parse(now) + 120_001));
    expect((await finishReverify(challengeId)).status).toBe(409);
    expect(await (await api('/session', { fingerprint: nextFingerprint })).json()).toMatchObject({ deviceAccess: true });
  });
  it('ghi công sau khi passkey hợp lệ dù tín hiệu đổi giữa hai bước, ghi nhận tín hiệu và cờ trùng cùng lượt', async () => {
    const old = await db.get<Device>('devices/dev');
    const nextHash = await hmac(env, 'fingerprint', nextFingerprint);
    db.data.set('devices/other', { ...old, id: 'other', userId: 'other-user', fingerprintHash: nextHash });
    const challengeId = await makeChallenge();
    const input = { challengeId, response: assertion };
    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(new Error('invalid assertion'));
    expect((await api('/employee/punch/finish', { data: input, fingerprint: nextFingerprint })).status).toBe(403);
    expect(await db.get('devices/dev')).toEqual(old);
    expect(await db.query('attendance')).toHaveLength(0);
    expect(await db.get('authChallenges/' + challengeId)).not.toHaveProperty('usedAt');

    const saved = await api('/employee/punch/finish', { data: input, fingerprint: nextFingerprint });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ record: { id: assignment.id }, repeated: false });
    expect(await db.get('devices/dev')).toMatchObject({
      state: 'active', secretHash: old?.secretHash, credentialKey: old?.credentialKey, fingerprintHash: nextHash, collision: true,
    });
    expect(await (await api('/employee/punch/finish', { data: input, fingerprint: nextFingerprint })).json()).toMatchObject({ repeated: true });
    expect(await db.query('deviceRequests')).toHaveLength(0);
    expect(await db.query('auditLogs')).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'device.fingerprint_refreshed', detail: '' }),
      expect.objectContaining({ action: 'device.collision_review', detail: '' }),
    ]));
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'device.fingerprint_refreshed' }] })).toHaveLength(1);
  });
  it('cho phép thiếu hoặc lỗi tín hiệu, vẫn yêu cầu liên kết hợp lệ và không gia hạn tín hiệu cũ', async () => {
    const old = await db.get<Device>('devices/dev');
    expect(await (await api('/session', { fingerprint: null })).json()).toMatchObject({ deviceAccess: true });
    expect((await api('/employee/home', { fingerprint: 'invalid!' })).status).toBe(200);
    const options = await api('/employee/punch/options', { data: { action: 'in' }, fingerprint: null });
    expect(options.status).toBe(200);
    const { challengeId } = await options.json() as { challengeId: string };
    const data = { challengeId, response: assertion };
    expect((await api('/employee/punch/finish', { data, proof: null })).status).toBe(403);
    expect((await api('/employee/punch/finish', { data, fingerprint: 'invalid!' })).status).toBe(200);
    expect(await db.get('devices/dev')).toMatchObject({
      fingerprintHash: old?.fingerprintHash, fingerprintUntil: old?.fingerprintUntil,
    });
  });
  const recoveryProof = '8'.repeat(64);
  async function enrollment() {
    const options = await api('/device/register/options', { proof: null, data: {
      label: 'Điện thoại mới', reason: 'Đổi sang thiết bị mới.', fingerprint, recoveryProof,
    } });
    expect(options.status).toBe(200);
    const { challengeId } = await options.json() as { challengeId: string };
    return { challengeId, recoveryProof, response: {
      ...webauthn, authenticatorAttachment: 'platform', response: { clientDataJSON: 'YQ', attestationObject: 'Yg' },
    } };
  }
  it('khôi phục cùng liên kết sau khi mất phản hồi, kể cả sau khi duyệt', async () => {
    const data = await enrollment();
    const send = () => api('/device/register/finish', { proof: null, data });
    const [original, concurrent] = await Promise.all([send(), send()]);
    expect(original.status).toBe(201);
    expect(concurrent.status).toBe(201);
    const result = await original.json() as { device: Device; proof: string };
    expect(await concurrent.json()).toEqual(result);
    expect(result.proof).not.toBe(recoveryProof);
    const binding = { deviceId: result.device.id, proof: result.proof };
    expect(await (await api('/session', binding)).json()).toMatchObject({ hasApprovedDevice: true, hasPendingDevice: true,
      device: { id: result.device.id, state: 'pending' }, deviceAccess: false });
    expect(await (await api('/session', { proof: null })).json()).toMatchObject({ hasApprovedDevice: true, hasPendingDevice: true, device: null });
    expect(await (await api('/session')).json()).toMatchObject({ device: { id: 'dev' }, deviceAccess: true });
    expect((await reverifyOptions(binding)).status).toBe(403);
    vi.setSystemTime(new Date(Date.parse(now) + 180_000));
    expect(await (await send()).json()).toEqual(result);
    expect((await api('/admin/device-requests/' + result.device.id, {
      as: 'adm', data: { approve: true, reason: 'Đã kiểm tra với nhân viên.' },
    })).status).toBe(200);
    expect(await (await send()).json()).toEqual({ ...result, device: { ...result.device, state: 'active' } });
    expect(await (await api('/session', binding)).json()).toMatchObject({ hasPendingDevice: false, deviceAccess: true });
    expect(await (await api('/session')).json()).toMatchObject({ hasApprovedDevice: true, deviceIssue: 'binding_invalid', deviceAccess: false });
    expect(await (await api('/session', { ...binding, fingerprint: 'changed-browser-123' })).json()).toMatchObject({
      deviceAccess: true, device: { id: result.device.id, state: 'active' },
    });
    expect(await db.query('deviceRequests')).toHaveLength(1);
    expect(await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'device.requested' }] })).toHaveLength(1);
    expect(JSON.stringify(await db.get('authChallenges/' + data.challengeId))).not.toContain(recoveryProof);
    expect(JSON.stringify(await db.get('devices/' + result.device.id))).not.toContain(result.proof);
    vi.setSystemTime(new Date(Date.parse(now) + 24 * 60 * 60_000));
    expect(await (await send()).json()).toMatchObject({ error: { code: 'ENROLLMENT_EXPIRED' } });
  });
  it('chỉ trả liên kết cho cùng tài khoản, mã khôi phục và phản hồi passkey', async () => {
    const data = await enrollment();
    const send = (overrides: RequestOptions = {}) => api('/device/register/finish', { data, proof: null, ...overrides });
    expect((await send({ data: { ...data, recoveryProof: undefined } })).status).toBe(409);
    expect((await send()).status).toBe(201);
    expect((await send({ as: 'anonymous' })).status).toBe(401);
    expect((await send({ as: 'adm' })).status).toBe(409);
    expect(await (await send({ data: { ...data, recoveryProof: '7'.repeat(64) } })).json())
      .toMatchObject({ error: { code: 'ENROLLMENT_MISMATCH' } });
    expect(await (await send({ data: { ...data, response: { ...data.response, response: { ...data.response.response, attestationObject: 'Yw' } } } })).json())
      .toMatchObject({ error: { code: 'ENROLLMENT_USED' } });
  });
  it('thiết bị đã bị từ chối không thể lấy lại liên kết từ yêu cầu cũ', async () => {
    const data = await enrollment();
    const registration = await api('/device/register/finish', { data, proof: null });
    const { device } = await registration.json() as { device: Device };
    expect((await api('/admin/device-requests/' + device.id, {
      as: 'adm', data: { approve: false, reason: 'Thiết bị không còn sử dụng.' },
    })).status).toBe(200);
    expect(await (await api('/device/register/finish', { data, proof: null })).json())
      .toMatchObject({ error: { code: 'ENROLLMENT_INACTIVE' } });
  });
  it('từ chối đăng ký passkey cross-platform mà vẫn cho phép platform dùng challenge', async () => {
    const options = await api('/device/register/options', { data: { label: 'Điện thoại mới', reason: 'Đổi sang thiết bị mới.', fingerprint } });
    expect(options.status).toBe(200);
    const { challengeId } = await options.json() as { challengeId: string };
    const registration = { ...webauthn, response: { clientDataJSON: 'YQ', attestationObject: 'Yg' } };
    const finishRegistration = (authenticatorAttachment: string) => api('/device/register/finish', {
      data: { challengeId, response: { ...registration, authenticatorAttachment } },
    });
    expect((await finishRegistration('cross-platform')).status).toBe(400);
    expect(await db.query('deviceRequests')).toHaveLength(0);
    expect(await db.get('authChallenges/' + challengeId)).not.toHaveProperty('usedAt');
    expect((await finishRegistration('platform')).status).toBe(201);
    expect((await finishRegistration('platform')).status).toBe(409);
  });
  it('từ chối ngoài whitelist dù trình duyệt đã được duyệt', async () => {
    env.DEV_SOURCE_IP = '203.0.114.15';
    const denied = await api('/employee/punch/options', { data: { action: 'in' } });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: 'NETWORK_REQUIRED' } });
  });
  it('từ chối IP đã đổi sau khi cấp challenge', async () => {
    const key = await makeChallenge();
    env.DEV_SOURCE_IP = '203.0.114.15';
    expect((await finish(key)).status).toBe(403);
    expect(await db.query('attendance')).toHaveLength(0);
  });
  it('chấm công bằng thời điểm server, không nhận giờ phía client', async () => {
    const key = await makeChallenge();
    expect((await api('/employee/punch/finish', { data: { challengeId: key, response: assertion, checkIn: '2026-11-27T01:00:00Z' } })).status).toBe(400);
    const response = await finish(key);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ record: { checkIn: now }, repeated: false });
  });
  it('từ chối yêu cầu sau thời hạn challenge', async () => {
    const key = await makeChallenge();
    vi.setSystemTime(new Date(Date.parse(now) + 120_001));
    expect((await finish(key)).status).toBe(409);
    expect(await db.query('attendance')).toHaveLength(0);
  });
  it('ghi giờ ra ca và tổng phút theo đồng hồ server', async () => {
    expect((await finish(await makeChallenge())).status).toBe(200);
    const checkoutTime = instant(day, '17:12');
    vi.setSystemTime(new Date(checkoutTime));
    const options = await api('/employee/punch/options', { data: { action: 'out' } });
    expect(options.status).toBe(200);
    const { challengeId } = await options.json() as { challengeId: string };
    const response = await finish(challengeId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ record: { checkIn: now, checkOut: checkoutTime, overtimeMinutes: 12, workedMinutes: 397 } });
  });
  it('dùng lại đúng assertion chỉ trả kết quả đã ghi và không tạo bản ghi mới', async () => {
    const key = await makeChallenge();
    expect((await finish(key)).status).toBe(200);
    const retry = await finish(key);
    expect(await retry.json()).toMatchObject({ repeated: true });
    const audit = await db.query('auditLogs', { filters: [{ field: 'action', op: 'EQUAL', value: 'attendance.in' }] });
    expect(audit).toHaveLength(1);
    expect((await api('/employee/punch/finish', { data: { challengeId: key, response: { ...assertion, response: { ...assertion.response, signature: 'ZA' } } } })).status).toBe(409);
  });
  it('chỉ một giao dịch thành công khi hai challenge vào ca được gửi đồng thời', async () => {
    const [a, b] = await Promise.all([makeChallenge(), makeChallenge()]);
    const both = await Promise.all([finish(a), finish(b)]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await db.query<Attendance>('attendance')).toHaveLength(1);
    expect((await api('/employee/punch/options', { data: { action: 'in' } })).status).toBe(409);
  });
  it('phát hiện trùng fingerprint hỗ trợ review và duyệt sẽ thu hồi thiết bị cũ', async () => {
    db.data.set('devices/other', { ...(await db.get<Device>('devices/dev')), id: 'other', userId: 'other-user' });
    const options = await api('/device/register/options', { data: { label: 'Điện thoại mới', reason: 'Đổi sang thiết bị mới.', fingerprint } });
    expect(options.status).toBe(200);
    const { challengeId } = await options.json() as { challengeId: string };
    const registration = await api('/device/register/finish', { data: { challengeId,
      response: { ...webauthn, response: { clientDataJSON: 'YQ', attestationObject: 'Yg' } },
    } });
    expect(registration.status).toBe(201);
    const { device } = await registration.json() as { device: Device };
    expect(device.collision).toBe(true);
    expect((await api('/admin/device-requests/' + device.id, { as: 'adm', data: { approve: true, reason: 'Đã kiểm tra với nhân viên.' } })).status).toBe(200);
    expect(await db.get('devices/dev')).toMatchObject({ state: 'revoked', secretHash: '' });
    expect(await db.get('users/emp')).toMatchObject({ activeDeviceId: device.id });
    expect((await api('/employee/home')).status).toBe(403);
  });
});

