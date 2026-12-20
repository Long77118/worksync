import { breakWarning } from '../../../packages/shared/attendance-policy';
import { assignmentKey, blockedByBreak, checkInOpens, chooseAction, flexibleBreakAfter, recordStatus, workDate } from '../../../packages/shared/attendance';
import type { Attendance, EmployeeHome } from '../../../packages/types';

export const employeeShiftStatus = {
  closed: 'Đã chấm ra',
  working: 'Đang trong ca',
  scheduled: 'Chưa bắt đầu',
  'missing-in': 'Thiếu giờ vào',
  'missing-out': 'Thiếu giờ ra',
} as const;

export function attendanceView(home: EmployeeHome, now: string) {
  const today = workDate(now);
  const { action, currentAssignment } = chooseAction(home.assignments, home.records, now);
  const schedule = home.assignments.filter(shift => shift.date === today || shift.id === currentAssignment?.id
    || (shift.date < today && workDate(shift.endsAt) === today))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const byId = new Map(home.records.map(row => [row.assignmentId, row]));
  const byShift = new Map(home.assignments.map(shift => [shift.id, shift]));
  const shifts = schedule.map(shift => {
    const row = byId.get(shift.id);
    const preceding = assignmentKey(shift.userId, shift.date);
    const before = byId.get(preceding);
    const blocked = !row && blockedByBreak(shift, before, Date.parse(now));
    const longBreak = blocked || flexibleBreakAfter(shift, byShift.get(preceding), row, before)?.exceeded;
    const status = recordStatus(row, shift, now, home.assignments, before);
    return { shift, row, status, breakWarning: longBreak ? breakWarning(before) : undefined,
      opens: new Date(checkInOpens(shift, before)).toISOString() };
  });
  const current = shifts.find(item => item.shift.id === currentAssignment?.id);
  const next = shifts.find(item => item.status === 'scheduled' && item.opens > now);
  const missing = shifts.filter(item => item.status === 'missing-in' || item.status === 'missing-out');
  const closed = shifts.filter(item => item.status === 'closed');
  const receipts = Array.from(byId.values()).flatMap((row: Attendance) => {
    const at = row.checkOut ?? row.checkIn;
    return at <= now && workDate(at) === today ? [{ row, at }] : [];
  }).sort((a, b) => b.at.localeCompare(a.at));
  return { action, current, next, missing, shifts, receipt: receipts[0],
    completedMinutes: closed.filter(item => item.shift.date === today).reduce((sum, item) => sum + (item.row?.workedMinutes ?? 0), 0),
    between: Boolean(next && closed.some(item => item.row?.checkOut && item.row.checkOut <= now)),
  };
}
