import type { Assignment, Attendance, Audit, Settings, User } from '../../../packages/types';
import { flexibleBreakMinutes, MINUTE, assignmentKey, assignmentSlots, chooseAction, dayOffset, recordsWithMissingOut, workedOverlap, workDates } from '../../../packages/shared/attendance';
import { checkActor, type Actor } from './identity';
import { type Reader, type Transaction, between, eq } from './store';
import { conflict, iso } from './http';
import { leaveApproved, leavePath, type LeaveStatus } from './approved-leave';

// Index the actual end of the break alongside the punch or adjustment, without changing attendance documents.
export function saveAttendance(tx: Transaction, row: Attendance, create = false) {
  tx.set('attendance/' + row.id, row, create);
  if (row.flex?.action !== 'out') return;
  const path = 'notificationBreaks/' + row.id;
  if (!row.checkOut) {
    if (!create) tx.delete(path);
    return;
  }
  tx.set(path, {
    id: row.id, userId: row.userId, date: row.date, checkOut: row.checkOut,
    dueAt: new Date(Date.parse(row.checkOut) + flexibleBreakMinutes * MINUTE).toISOString(),
  });
}

export const settingsPath = 'workplaces/main';
export const defaultSettings: Settings = { workplaceName: 'WorkSync', address: '' };
export const flexibleBreakEnabled = async (db: Reader) => Boolean((await db.get<Settings>(settingsPath))?.flexibleBreakEnabled);
export function audit(tx: Transaction, actor: string, action: string, target: string, detail = '', at = iso()) {
  const id = crypto.randomUUID();
  const row: Audit = { id, actor, action, target, at, detail };
  tx.set('auditLogs/' + id, row, true);
}
export const currentActor = async (db: Reader, actor: Actor, admin = false) =>
  checkActor(await db.get<User>('users/' + actor.user.id), actor, admin);

export async function requireSeparateWorkedTime(tx: Transaction, row: Attendance, adjustmentAt?: string) {
  if (!row.checkOut) return;
  // Under 24 hours per shift plus 8 hours for adjustments can cross two midnights.
  const paths = [-2, -1, 0, 1, 2].flatMap(offset => assignmentSlots.map(slot =>
    'attendance/' + assignmentKey(row.userId, dayOffset(row.date, offset), slot)));
  const nearby = await tx.getMany<Attendance>(paths);
  if (nearby.some(other => other && workedOverlap(row, other))) {
    throw conflict('Giờ công bị trùng với ca khác của nhân viên. Hãy kiểm tra lại giờ vào và giờ ra của các ca.');
  }
  if (adjustmentAt && nearby.some(other => other && !other.checkOut && !other.missingOut
    && workedOverlap(row, { ...other, checkOut: adjustmentAt }))) {
    const { action, currentAssignment, records } = await workState(tx, row.userId, adjustmentAt);
    const active = action === 'out' && records.find(other => other.assignmentId === currentAssignment?.id);
    if (active && workedOverlap(row, { ...active, checkOut: adjustmentAt })) {
      throw conflict('Giờ công bị trùng với ca đang mở của nhân viên. Hãy đợi chấm ra hoặc kiểm tra lại khoảng giờ điều chỉnh.');
    }
  }
}

export async function workState(db: Reader, userId: string, now: string) {
  const dates = workDates(now);
  const keys = dates.flatMap(day => assignmentSlots.map(slot => assignmentKey(userId, day, slot)));
  const paths = keys.flatMap(key => ['shiftAssignments/' + key, 'attendance/' + key]);
  const rows = await db.getMany<Assignment | Attendance | LeaveStatus>([...paths, ...dates.map(day => leavePath(userId, day))]);
  const daysOff = new Set(dates.filter((_, index) => {
    const row = rows[paths.length + index];
    return row && 'status' in row && leaveApproved(row);
  }));
  const assignments: Assignment[] = [];
  const records: Attendance[] = [];
  for (const row of rows) {
    if (!row || 'status' in row) continue;
    if ('checkIn' in row) records.push(row);
    else if (!daysOff.has(row.date)) assignments.push({ ...row, slot: row.slot ?? 1 });
  }
  return { assignments, records, ...chooseAction(assignments, records, now) };
}
export async function datedWork(db: Reader, range: { from: string; to: string }, uid?: string, now = iso()) {
  const [records, schedule] = await Promise.all([
    dated<Attendance>(db, 'attendance', range, uid),
    // An overnight shift can still be open when an early shift two days later opens check-in.
    dated<Assignment>(db, 'shiftAssignments', { from: range.from, to: dayOffset(range.to, 2) }, uid),
  ]);
  return {
    records: recordsWithMissingOut(records, schedule, now),
    assignments: schedule.filter(row => row.date <= range.to).map(row => ({ ...row, slot: row.slot ?? 1 })),
  };
}
export function dated<T>(db: Reader, collection: string, range: { from: string; to: string }, uid?: string) {
  return db.query<T>(collection, {
    filters: [...(uid ? [eq('userId', uid)] : []), ...between('date', range.from, range.to)],
    order: { field: 'date' },
  });
}

