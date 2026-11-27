import type { Assignment, Attendance, Audit, Settings, User } from '../../../packages/types';
import { assignmentKey, chooseAction, workDates } from '../../../packages/shared/attendance';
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
  const keys = workDates(now).map(day => assignmentKey(userId, day));
  const [scheduled, entries] = await Promise.all([
    db.getMany<Assignment>(keys.map(key => 'shiftAssignments/' + key)),
    db.getMany<Attendance>(keys.map(key => 'attendance/' + key)),
  ]);
  const assignments = scheduled.filter(row => row !== null);
  const records = entries.filter(row => row !== null);
  return { assignments, records, ...chooseAction(assignments, records, now) };
}
export function dated<T>(db: Reader, collection: string, range: { from: string; to: string }, uid?: string) {
  return db.query<T>(collection, {
    filters: [...(uid ? [eq('userId', uid)] : []), ...between('date', range.from, range.to)],
    order: { field: 'date' },
  });
}

