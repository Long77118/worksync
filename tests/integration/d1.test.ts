import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { D1Store, type D1Binding } from '../../apps/api/src/d1-store';
import { createApp } from '../../apps/api/src/index';
import type { Env } from '../../apps/api/src/models';
import type { Attendance, Audit } from '../../packages/types';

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
afterEach(() => binding.sqlite.close());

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
    expect(await response.json()).toMatchObject({ error: { code: 'MAINTENANCE' } });
  });
});
