import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1Store, type D1Binding } from '../../apps/api/src/d1-store';
import { createApp } from '../../apps/api/src/index';
import { hmac } from '../../apps/api/src/crypto';
import type { Env } from '../../apps/api/src/models';
import { previewRotation, runRotations, saveRotation } from '../../apps/api/src/rotations';
import type { Action, Attendance, Audit, FixedScheduleConfig, Shift, User } from '../../packages/types';
import { assignmentFor, assignmentKey, instant } from '../../packages/shared/attendance';

vi.mock('@simplewebauthn/server', async importOriginal => {
  const library = await importOriginal<typeof import('@simplewebauthn/server')>();
  return { ...library, verifyAuthenticationResponse: vi.fn(async () => ({ verified: true, authenticationInfo: {
    credentialDeviceType: 'multiDevice', credentialBackedUp: true, newCounter: 1,
  } })) };
});

const schema = readFileSync(new URL('../../apps/api/migrations/0001_documents.sql', import.meta.url), 'utf8');
type Prepared = ReturnType<D1Binding['prepare']>;

class SQLiteD1 implements D1Binding {
  sqlite = new DatabaseSync(':memory:');
  private statements = new WeakMap<Prepared, { sql: string; values: SQLInputValue[] }>();

  prepare(sql: string) {
    const bind = (...values: SQLInputValue[]): Prepared => {
      const statement = {
        bind,
        all: async <T>() => ({ results: this.sqlite.prepare(sql).all(...values) as T[] }),
      };
      this.statements.set(statement, { sql, values });
      return statement;
    };
    return bind();
  }

  async batch(statements: Prepared[]) {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      for (const statement of statements) {
        const { sql, values } = this.statements.get(statement)!;
        this.sqlite.prepare(sql).run(...values);
      }
      this.sqlite.exec('COMMIT');
      return statements.map(() => ({ results: [] }));
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

let binding: SQLiteD1;
let db: D1Store;
const attendanceId = 'emp~2026-11-30~2';
const challenge = 'authChallenges/example';

beforeEach(() => {
  binding = new SQLiteD1();
  binding.sqlite.exec(schema);
  db = new D1Store(binding);
});
afterEach(() => { binding.sqlite.close(); vi.useRealTimers(); });

function markImported() {
  binding.sqlite.prepare('UPDATE worksync_state SET imported_digest = ? WHERE id = 1').run('a'.repeat(64));
}
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe('D1 WorkSync storage', () => {
  it('requires a verified import and indexes shift queries', async () => {
    await expect(db.ready()).rejects.toMatchObject({ status: 503 });
    markImported();
    await expect(db.ready()).resolves.toBeUndefined();
    await db.transaction(async tx => {
      tx.set('shiftAssignments/ca-1', { userId: 'emp', date: '2026-11-29', startsAt: '2026-11-29T01:00:00Z' });
      tx.set('shiftAssignments/ca-2', { userId: 'emp', date: '2026-11-30', startsAt: '2026-11-30T01:00:00Z' });
      tx.set('shiftAssignments/ca-3', { userId: 'khac', date: '2026-11-30' });
      tx.set('leaveDays/emp~2026-11-30', { status: 'approved' });
    });
    expect(await db.getMany(['shiftAssignments/ca-2', 'shiftAssignments/missing', 'shiftAssignments/ca-2']))
      .toEqual([{ userId: 'emp', date: '2026-11-30', startsAt: '2026-11-30T01:00:00Z' }, null,
        { userId: 'emp', date: '2026-11-30', startsAt: '2026-11-30T01:00:00Z' }]);
    expect(await db.query('shiftAssignments', { filters: [
      { field: 'userId', op: 'EQUAL', value: 'emp' }, { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: '2026-11-30' },
    ], order: { field: 'date' } })).toEqual([{ userId: 'emp', date: '2026-11-30', startsAt: '2026-11-30T01:00:00Z' }]);
    expect(await db.query('leaveDays', { documentIdRange: { from: 'emp~2026-11-29', to: 'emp~2026-11-30' } }))
      .toEqual([{ id: 'emp~2026-11-30', status: 'approved' }]);
    const plan = binding.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT id, body FROM worksync_documents
      WHERE collection = ? AND json_extract(body, '$.userId') = ? AND json_extract(body, '$.date') >= ?
      AND json_type(body, '$.userId') IS NOT NULL AND json_type(body, '$.date') IS NOT NULL
      ORDER BY json_extract(body, '$.date'), id`)
      .all('shiftAssignments', 'emp', '2026-11-30');
    expect(JSON.stringify(plan)).toContain('USING INDEX ws_user');
    const breaks = binding.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT id, body FROM worksync_documents
      WHERE collection = ? AND json_type(body, '$.dueAt') IS NOT NULL
      AND json_extract(body, '$.dueAt') BETWEEN ? AND ? ORDER BY json_extract(body, '$.dueAt'), id`)
      .all('notificationBreaks', '2026-11-30T00:00:00Z', '2026-11-30T00:19:00Z');
    expect(JSON.stringify(breaks)).toContain('USING INDEX ws_notif_due');
  });

  it('materializes and extends a fixed schedule using the same D1 calendar as attendance', async () => {
    markImported();
    const now = instant('2026-11-30', '07:00');
    const admin: User = { id: 'adm', name: 'Quản trị', role: 'admin', enabled: true, team: '', createdAt: now };
    const employee: User = { ...admin, id: 'emp', name: 'Linh', role: 'employee' };
    const shift: Shift = { id: 'ca-dem', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 5 };
    const afternoon: Shift = { ...shift, id: 'ca-chieu', name: 'Ca chiều', start: '13:00', end: '16:00' };
    const dateOff = '2026-12-02';
    await db.transaction(async tx => {
      tx.set('users/adm', admin);
      tx.set('users/emp', employee);
      tx.set('shifts/' + shift.id, shift);
      tx.set('shifts/' + afternoon.id, afternoon);
      tx.set('notificationDaysOff/' + assignmentKey(employee.id, dateOff), { status: 'approved' });
    });
    const config: FixedScheduleConfig = {
      mode: 'fixed', slots: [{ slot: 1, shiftId: shift.id }, { slot: 2, shiftId: afternoon.id }],
      enabled: true, startDate: '2026-11-30', endDate: null,
      weekdaysOff: [0], daysOff: [],
    };
    const preview = await previewRotation(db, employee.id, config, now);
    const saved = await saveRotation(db, { user: admin, authTime: Date.parse(now) / 1000 }, employee.id, config, null, preview.confirmation, now);
    expect(saved.preview.saved).toBe(52);
    const path = (date: string, slot = 1) => 'shiftAssignments/' + assignmentKey(employee.id, date, slot);
    expect(await db.get(path(dateOff))).toBeNull();
    expect(await db.get(path(dateOff, 2))).toBeNull();
    expect(await db.get(path(config.startDate))).toMatchObject({ endsAt: instant('2026-12-01', '06:00') });
    const runAt = instant('2026-12-01', '00:05');
    await runRotations(db, runAt, true);
    await runRotations(db, runAt, true);
    expect(await db.get(path('2026-12-31'))).toMatchObject({ shiftId: shift.id, rotationId: employee.id });
    expect(await db.get(path('2026-12-31', 2))).toMatchObject({ shiftId: afternoon.id, rotationId: employee.id });
    expect((await db.query<Audit>('auditLogs')).map(audit => audit.action).sort()).toEqual([
      'shift.fixed_schedule_generated', 'shift.fixed_schedule_saved',
    ]);
  });

  it('retries concurrent transactions and keeps the original checkout and audit for a used challenge', async () => {
    markImported();
    await db.transaction(async tx => { tx.set(challenge, { usedAt: null }); });
    const firstRead = signal();
    const release = signal();
    const attempts: number[] = [];
    const stale = db.transaction(async tx => {
      const current = await tx.get<{ usedAt: string | null }>(challenge);
      attempts.push(1);
      if (attempts.length === 1) { firstRead.resolve(); await release.promise; }
      if (current?.usedAt) return 'used';
      tx.set(challenge, { usedAt: '11:05' });
      tx.set('attendance/' + attendanceId, { id: attendanceId, checkOut: '11:05' });
      tx.set('auditLogs/stale', { action: 'attendance.out' }, true);
      return 'saved';
    });
    await firstRead.promise;
    try {
      await db.transaction(async tx => {
        tx.set(challenge, { usedAt: '11:00' });
        tx.set('attendance/' + attendanceId, { id: attendanceId, checkOut: '11:00' });
        tx.set('auditLogs/winner', { action: 'attendance.out', target: attendanceId }, true);
      });
    } finally { release.resolve(); }
    await expect(stale).resolves.toBe('used');
    expect(attempts).toHaveLength(2);
    expect(await db.get<Attendance>('attendance/' + attendanceId)).toMatchObject({ checkOut: '11:00' });
    expect(await db.query<Audit>('auditLogs')).toEqual([{ action: 'attendance.out', target: attendanceId }]);
  });

  it('accepts 12 simultaneous transactions that read common unchanged data and separate employee data', async () => {
    markImported();
    const retries = vi.fn();
    const store = new D1Store(binding, retries);
    const start = signal();
    const finished = signal();
    let waiting = 0;
    const count = 12;
    const writes = Array.from({ length: count }, (_, i) => store.transaction(async tx => {
      const key = 'attendance/employee-' + i;
      expect(await tx.getMany([key, 'networkPolicies/workplace'])).toEqual([null, null]);
      if (++waiting === count) finished.resolve();
      await start.promise;
      tx.set(key, { checkIn: '08:00' }, true);
      tx.set('auditLogs/employee-' + i, { action: 'attendance.in' }, true);
    }));
    await finished.promise;
    start.resolve();
    await expect(Promise.all(writes)).resolves.toHaveLength(count);
    expect(retries).not.toHaveBeenCalled();
    expect(await db.query('attendance')).toHaveLength(count);
    expect(await db.query('auditLogs')).toHaveLength(count);
    // The older Worker can detect these batches when it compares the global revision.
    expect(binding.sqlite.prepare('SELECT revision FROM worksync_state WHERE id = 1').get()).toMatchObject({ revision: count });
  });

  it('retries when approved leave is created after the attendance transaction reads the missing document', async () => {
    markImported();
    const firstRead = signal();
    const release = signal();
    const path = 'notificationDaysOff/emp~2026-11-30';
    const pending = db.transaction(async tx => {
      if (await tx.get(path)) return 'leave';
      firstRead.resolve();
      await release.promise;
      tx.set('attendance/' + attendanceId, { checkIn: '08:00' });
      return 'recorded';
    });
    await firstRead.promise;
    try { await db.transaction(async tx => { tx.set(path, { status: 'approved' }, true); }); }
    finally { release.resolve(); }
    await expect(pending).resolves.toBe('leave');
    expect(await db.get('attendance/' + attendanceId)).toBeNull();
  });

  it('validates limited query membership even when a new match does not modify the observed documents', async () => {
    markImported();
    await db.transaction(async tx => { tx.set('devices/second', { id: 'second', state: 'pending', createdAt: '2026-11-30' }); });
    const firstRead = signal();
    const release = signal();
    const pending = db.transaction(async tx => {
      const [first] = await tx.query<{ id: string }>('devices', {
        filters: [{ field: 'state', op: 'EQUAL', value: 'pending' }], order: { field: 'createdAt' }, limit: 1,
      });
      firstRead.resolve();
      await release.promise;
      tx.set('auditLogs/query-result', { target: first.id });
      return first.id;
    });
    await firstRead.promise;
    try { await db.transaction(async tx => { tx.set('devices/first', { id: 'first', state: 'pending', createdAt: '2026-11-29' }); }); }
    finally { release.resolve(); }
    await expect(pending).resolves.toBe('first');
    expect(await db.get('auditLogs/query-result')).toEqual({ target: 'first' });
  });

  it('allows 12 employees to prepare, check in and check out concurrently through the API', async () => {
    markImported();
    const retries = vi.fn();
    const date = '2026-11-30';
    const limit = { limit: async () => ({ success: true }) };
    const env: Env = {
      APP_ENV: 'development', WEB_ORIGIN: 'http://localhost:5173', API_ORIGIN: 'http://localhost:8787', RP_ID: 'localhost',
      FIREBASE_PROJECT_ID: 'test', GOOGLE_SERVICE_EMAIL: '', GOOGLE_PRIVATE_KEY: '',
      DEVICE_HMAC_KEY: 'test-fixture'.repeat(4), API_LIMIT: limit, USER_LIMIT: limit, SENSITIVE_LIMIT: limit,
      DEV_SOURCE_IP: '203.0.113.15',
    };
    const proof = 'a'.repeat(64);
    const fingerprint = 'known-browser-123';
    const [secretHash, fingerprintHash] = await Promise.all([
      hmac(env, 'device', proof), hmac(env, 'fingerprint', fingerprint),
    ]);
    const users = Array.from({ length: 12 }, (_, i): User => ({
      id: 'employee-' + i, role: 'employee', enabled: true, name: 'Nhân viên',
      team: 'Ca A', activeDeviceId: 'test-device-' + i, createdAt: instant(date, '00:00'),
    }));
    await db.transaction(async tx => {
      tx.set('networkPolicies/workplace', { networks: [{ id: 'office', cidr: '203.0.113.0/24', enabled: true }] });
      for (const user of users) {
        const device = user.activeDeviceId!;
        const shift = assignmentFor({ id: 'day', name: 'Ca ngày', start: '08:00', end: '17:00', graceMinutes: 5 }, user.id, date);
        tx.set('users/' + user.id, user);
        tx.set('devices/' + device, { id: device, state: 'active', userId: user.id, secretHash, fingerprintHash,
          fingerprintUntil: instant(date, '23:59'), credentialKey: device, credentialType: 'multiDevice' });
        tx.set('webauthnCredentials/' + device, { id: device, userId: user.id, deviceId: device, credentialId: 'YQ', counter: 0, publicKey: 'AQI=' });
        tx.set('shiftAssignments/' + shift.id, shift);
      }
    });
    const api = createApp({
      database: () => new D1Store(binding, retries),
      authenticate: async (_env, _db, token) => ({ user: users.find(user => user.id.padEnd(40, 'x') === token)!, authTime: 0 }),
    });
    function post(user: User, step: string, data: object) {
      return api.request(env.API_ORIGIN + '/v1/employee/punch/' + step, {
        method: 'POST',
        headers: { Origin: env.WEB_ORIGIN, 'Content-Type': 'application/json', Authorization: 'Bearer ' + user.id.padEnd(40, 'x'),
          'X-Device-ID': user.activeDeviceId!, 'X-Device-Proof': proof, 'X-Device-Fingerprint': fingerprint },
        body: JSON.stringify(data),
      }, env);
    }
    const response = { id: 'YQ', rawId: 'YQ', type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: 'YQ', authenticatorData: 'Yg', signature: 'Yw' } };
    for (const [action, time] of [['in', '08:00'], ['out', '17:00']] as [Action, string][]) {
      vi.setSystemTime(new Date(instant(date, time)));
      const options = await Promise.all(users.map(user => post(user, 'options', { action })));
      expect(options.map(row => row.status)).toEqual(users.map(() => 200));
      const challenges = await Promise.all(options.map(row => row.json() as Promise<{ challengeId: string }>));
      const punches = await Promise.all(users.map((user, i) => post(user, 'finish', { challengeId: challenges[i].challengeId, response })));
      expect(punches.map(row => row.status)).toEqual(users.map(() => 200));
    }
    expect(retries).not.toHaveBeenCalled();
    expect((await db.query<Attendance>('attendance')).every(row => row.checkOut === instant(date, '17:00'))).toBe(true);
    expect(await db.query('attendance')).toHaveLength(users.length);
    expect(await db.query('auditLogs')).toHaveLength(users.length * 2);
  });

  it('rolls back the revision and all earlier writes if an audit document cannot be created', async () => {
    markImported();
    await db.transaction(async tx => { tx.set('auditLogs/existing', { action: 'prior' }, true); });
    await expect(db.transaction(async tx => {
      tx.set(challenge, { usedAt: '11:00' });
      tx.set('attendance/' + attendanceId, { checkOut: '11:00' });
      tx.set('auditLogs/existing', { action: 'attendance.out' }, true);
    })).rejects.toMatchObject({ status: 409 });
    expect(await db.getMany([challenge, 'attendance/' + attendanceId])).toEqual([null, null]);
    expect(binding.sqlite.prepare('SELECT revision FROM worksync_state WHERE id = 1').get()).toMatchObject({ revision: 1 });
  });

  it('blocks authenticated calls during maintenance and checks the imported D1 database in health', async () => {
    const api = createApp();
    const limit = { limit: async () => ({ success: true }) };
    const env: Env = {
      APP_ENV: 'staging', WEB_ORIGIN: 'https://web.example.test', API_ORIGIN: 'https://api.example.test', RP_ID: 'web.example.test',
      FIREBASE_PROJECT_ID: 'staging-test', GOOGLE_SERVICE_EMAIL: 'fixture', GOOGLE_PRIVATE_KEY: 'fixture',
      DEVICE_HMAC_KEY: 'fixture'.repeat(6), API_LIMIT: limit, USER_LIMIT: limit, SENSITIVE_LIMIT: limit, WORKSYNC_D1: binding,
    };
    const health = (WORKSYNC_DATA_MODE: Env['WORKSYNC_DATA_MODE']) =>
      api.request(env.API_ORIGIN + '/health', {}, { ...env, WORKSYNC_DATA_MODE });
    expect((await health('d1')).status).toBe(503);
    markImported();
    expect(await (await health('d1')).json()).toEqual({ status: 'ok', database: 'd1' });
    const request = new Request(env.API_ORIGIN + '/v1/session', { headers: {
      Origin: env.WEB_ORIGIN, Authorization: 'Bearer ' + 'x'.repeat(40), 'CF-Connecting-IP': '203.0.113.1',
    } });
    const response = await api.fetch(Object.assign(request, { cf: {} }), { ...env, WORKSYNC_DATA_MODE: 'maintenance' });
    expect(response.status).toBe(503);
    expect(response.headers.get('Server-Timing')).toMatch(/^app;dur=\d+$/);
    expect(await response.json()).toMatchObject({ error: { code: 'MAINTENANCE' } });
  });
});
