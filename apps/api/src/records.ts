import type { Assignment, Attendance, Audit, Settings, User } from '../../../packages/types';
import { assignmentKey, assignmentSlots, chooseAction, dayOffset, recordsWithMissingOut, workDates } from '../../../packages/shared/attendance';
import { checkActor, type Actor } from './identity';
import { type Reader, type Transaction, between, eq } from './store';
import { iso } from './http';

export const settingsPath = 'workplaces/main';
export const defaultSettings: Settings = { workplaceName: 'WorkSync', address: '' };
export function audit(tx: Transaction, actor: string, action: string, target: string, detail = '', at = iso()) {
  const id = crypto.randomUUID();
  const row: Audit = { id, actor, action, target, at, detail };
  tx.set('auditLogs/' + id, row, true);
}
export const currentActor = async (db: Reader, actor: Actor, admin = false) =>
  checkActor(await db.get<User>('users/' + actor.user.id), actor, admin);

export async function workState(db: Reader, userId: string, now: string) {
  const keys = workDates(now).flatMap(day => assignmentSlots.map(slot => assignmentKey(userId, day, slot)));
  const rows = await db.getMany<Assignment | Attendance>(keys.flatMap(key => ['shiftAssignments/' + key, 'attendance/' + key]));
  const assignments: Assignment[] = [];
  const records: Attendance[] = [];
  for (const row of rows) {
    if (!row) continue;
    if ('checkIn' in row) records.push(row);
    else assignments.push({ ...row, slot: row.slot ?? 1 });
  }
  return { assignments, records, ...chooseAction(assignments, records, now) };
}
export async function datedWork(db: Reader, range: { from: string; to: string }, uid?: string) {
  const [records, schedule] = await Promise.all([
    dated<Attendance>(db, 'attendance', range, uid),
    // An overnight shift can still be open when an early shift two days later opens check-in.
    dated<Assignment>(db, 'shiftAssignments', { from: range.from, to: dayOffset(range.to, 2) }, uid),
  ]);
  return {
    records: recordsWithMissingOut(records, schedule, iso()),
    assignments: schedule.filter(row => row.date <= range.to).map(row => ({ ...row, slot: row.slot ?? 1 })),
  };
}
export function dated<T>(db: Reader, collection: string, range: { from: string; to: string }, uid?: string) {
  return db.query<T>(collection, {
    filters: [...(uid ? [eq('userId', uid)] : []), ...between('date', range.from, range.to)],
    order: { field: 'date' },
  });
}

