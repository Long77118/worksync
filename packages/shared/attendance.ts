import type { Action, Assignment, Attendance, Shift } from '../types';
export const ZONE = 'Asia/Ho_Chi_Minh';
export const MINUTE = 60_000;
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

export function workDate(value: string | number | Date): string {
  const parts = Object.fromEntries(dateFormatter.formatToParts(new Date(value)).map(p => [p.type, p.value]));
  return [parts.year, parts.month, parts.day].join('-');
}
export function dayOffset(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function monthDates(month: string) {
  const from = month + '-01';
  const next = new Date(from + 'T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { from, to: dayOffset(next.toISOString().slice(0, 10), -1) };
}
export const workDates = (now: string) => {
  const today = workDate(now);
  return [-2, -1, 0, 1].map(offset => dayOffset(today, offset));
};
export const assignmentSlots = [1, 2, 3] as const;
export const assignmentKey = (userId: string, date: string, slot = 1) =>
  userId + '~' + date + (slot >= 2 ? '~' + slot : '');
export const instant = (date: string, time: string) => new Date(date + 'T' + time + ':00+07:00').toISOString();
export function assignmentFor(shift: Shift, userId: string, date: string, slot = 1): Assignment {
  const endDate = shift.end <= shift.start ? dayOffset(date, 1) : date;
  return {
    id: assignmentKey(userId, date, slot), userId, shiftId: shift.id, date, slot, name: shift.name,
    startsAt: instant(date, shift.start), endsAt: instant(endDate, shift.end), graceMinutes: shift.graceMinutes,
  };
}
export function assignmentOnDate(source: Assignment, date: string, occupied: ReadonlySet<string>): Assignment | null {
  const preferred = assignmentSlots.find(slot => slot === source.slot) ?? 1;
  const slots = [preferred, ...assignmentSlots];
  const slot = slots.find(number => !occupied.has(assignmentKey(source.userId, date, number)));
  if (slot === undefined) return null;
  const deltaMs = Date.parse(date) - Date.parse(source.date);
  return {
    ...source, id: assignmentKey(source.userId, date, slot), date, slot, rotationId: undefined,
    startsAt: new Date(Date.parse(source.startsAt) + deltaMs).toISOString(),
    endsAt: new Date(Date.parse(source.endsAt) + deltaMs).toISOString(),
  };
}
export function overlapsAssignment(assignment: Assignment, other: Assignment) {
  return assignment.userId === other.userId && assignment.id !== other.id
    && assignment.startsAt < other.endsAt && other.startsAt < assignment.endsAt;
}
const minuteDelta = (a: string, b: string) => Math.max(0, Math.floor((Date.parse(a) - Date.parse(b)) / MINUTE));
export const workedFrom = (row: Pick<Attendance, 'checkIn' | 'startsAt'>) =>
  Math.max(Date.parse(row.checkIn), Date.parse(row.startsAt));
export const workedOverlap = (row: Attendance, other: Attendance) =>
  row.userId === other.userId && row.assignmentId !== other.assignmentId && row.checkOut !== null && other.checkOut !== null
    && Math.max(workedFrom(row), workedFrom(other)) < Math.min(Date.parse(row.checkOut), Date.parse(other.checkOut));

export function adjustmentBaseVersion(shift: Assignment, row: Attendance | null) {
  return JSON.stringify([shift.shiftId, shift.name, shift.startsAt, shift.endsAt, shift.graceMinutes,
    row && [row.checkIn, row.checkOut, row.workedMinutes, row.lateMinutes, row.earlyMinutes, row.overtimeMinutes,
      Boolean(row.adjusted), Boolean(row.missingOut)]]);
}
export const adjustmentIsCurrent = (expected: string | undefined, shift: Assignment, row: Attendance | null) =>
  expected === undefined ? row === null : expected === adjustmentBaseVersion(shift, row);
type AttendanceTimes = Pick<Attendance, 'checkIn' | 'checkOut'>;
export const matchesAttendanceTimes = (row: AttendanceTimes | null | undefined, expected: AttendanceTimes | null) =>
  row?.checkIn === expected?.checkIn && row?.checkOut === expected?.checkOut;

export function calculate(shift: Assignment, checkIn: string, checkOut: string | null, adjusted = false): Attendance {
  const late = Date.parse(checkIn) > Date.parse(shift.startsAt) + shift.graceMinutes * MINUTE;
  return {
    id: shift.id, userId: shift.userId, date: shift.date, assignmentId: shift.id,
    shiftName: shift.name, startsAt: shift.startsAt, endsAt: shift.endsAt, graceMinutes: shift.graceMinutes,
    checkIn, checkOut, adjusted,
    lateMinutes: late ? Math.max(1, minuteDelta(checkIn, shift.startsAt)) : 0,
    earlyMinutes: checkOut ? minuteDelta(shift.endsAt, checkOut) : 0,
    overtimeMinutes: checkOut ? minuteDelta(checkOut, shift.endsAt) : 0,
    workedMinutes: checkOut ? Math.max(0, Math.floor((Date.parse(checkOut) - workedFrom({ checkIn, startsAt: shift.startsAt })) / MINUTE)) : 0,
  };
}
export const checkInOpens = (shift: Assignment) => Date.parse(shift.startsAt) - 60 * MINUTE;
const checkOutCloses = (endsAt: string) => Date.parse(endsAt) + 240 * MINUTE;
function checkoutSuperseded(row: Attendance, next: Assignment, epoch: number) {
  return row.userId === next.userId && next.startsAt >= row.endsAt
    && epoch > Date.parse(row.endsAt) && epoch >= checkInOpens(next);
}
export function missedCheckouts(rows: Attendance[], next: Assignment, now: string) {
  const epoch = Date.parse(now);
  return rows.filter(row => !row.checkOut && !row.missingOut
    && epoch >= Date.parse(row.checkIn) && epoch <= checkOutCloses(row.endsAt) && checkoutSuperseded(row, next, epoch));
}
export function chooseAction(assignments: Assignment[], rows: Attendance[], now: string):
{ action: Action | null; currentAssignment: Assignment | null } {
  const epoch = Date.parse(now);
  const ordered = [...assignments].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const stored = new Map(rows.map(row => [row.assignmentId, row]));
  for (const shift of ordered) {
    const row = stored.get(shift.id);
    if (row && epoch >= Date.parse(row.checkIn) && recordStatus(row, shift, now, ordered) === 'working') {
      return { action: 'out', currentAssignment: shift };
    }
  }
  const shift = ordered.find(a => !stored.has(a.id) && epoch >= checkInOpens(a) && epoch < Date.parse(a.endsAt));
  if (shift) return { action: 'in', currentAssignment: shift };
  const today = workDate(now);
  const todayShifts = ordered.filter(a => a.date === today);
  return { action: null, currentAssignment: todayShifts.find(a => a.startsAt > now) ?? todayShifts.at(-1) ?? null };
}
export type AttendanceStatus = 'closed' | 'working' | 'scheduled' | 'missing-in' | 'missing-out';
export function recordStatus(row: Attendance | undefined, shift: Assignment, now: string, assignments: Assignment[] = []): AttendanceStatus {
  if (row?.checkOut) return 'closed';
  if (row) {
    const epoch = Date.parse(now);
    return row.missingOut || epoch > checkOutCloses(shift.endsAt) || assignments.some(next => checkoutSuperseded(row, next, epoch))
      ? 'missing-out' : 'working';
  }
  return now >= shift.endsAt ? 'missing-in' : 'scheduled';
}
export function recordsWithMissingOut(records: Attendance[], schedule: Assignment[], now: string) {
  const byUser = new Map<string, Assignment[]>();
  const epoch = Date.parse(now);
  for (const shift of schedule) {
    if (checkInOpens(shift) > epoch) continue;
    const shifts = byUser.get(shift.userId) ?? [];
    shifts.push(shift);
    byUser.set(shift.userId, shifts);
  }
  return records.map(row => !row.checkOut && !row.missingOut
    && epoch <= checkOutCloses(row.endsAt)
    && byUser.get(row.userId)?.some(next => checkoutSuperseded(row, next, epoch))
    ? { ...row, missingOut: true } : row);
}
export function requestedTimesFit(shift: Assignment, checkIn: string, checkOut: string | null, now: string) {
  const start = Date.parse(shift.startsAt);
  const end = Date.parse(shift.endsAt);
  const first = Date.parse(checkIn);
  const last = checkOut === null ? first : Date.parse(checkOut);
  return first >= start - 240 * MINUTE && first < end && last >= first
    && last <= Math.min(Date.parse(now), end + 480 * MINUTE);
}
export const duration = (minutes: number) => Math.floor(minutes / 60) + 'g ' + (minutes % 60) + 'p';


