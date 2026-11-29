import type { LeaveRequest } from '../../../packages/types';
import { assignmentKey } from '../../../packages/shared/attendance';
import { date as dateSchema } from '../../../packages/validation';
import { conflict } from './http';
import type { Reader } from './store';

const collection = 'notificationDaysOff';
export type LeaveStatus = Pick<LeaveRequest, 'status'>;
export const leavePath = (userId: string, date: string) => collection + '/' + assignmentKey(userId, date);
export const leaveApproved = (row: LeaveStatus | null) => row?.status === 'approved';

export async function approvedLeaveDates(db: Reader, userId: string, from: string, to: string) {
  if (from > to) return [];
  const rows = await db.query<LeaveStatus & { id: string }>(collection, {
    documentIdRange: { from: assignmentKey(userId, from), to: assignmentKey(userId, to) },
  });
  return rows.flatMap(row => {
    const parsed = dateSchema.safeParse(row.id.slice(userId.length + 1));
    return leaveApproved(row) && parsed.success ? [parsed.data] : [];
  });
}

export async function requireWorkingDay(db: Reader, userId: string, date: string) {
  if (leaveApproved(await db.get<LeaveStatus>(leavePath(userId, date)))) {
    throw conflict('Ngày này đã được duyệt nghỉ.');
  }
}
