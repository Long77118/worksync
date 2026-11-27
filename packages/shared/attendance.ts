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
export const workDates = (now: string) => {
  const today = workDate(now);
  return [-2, -1, 0, 1].map(offset => dayOffset(today, offset));
};
export const assignmentKey = (userId: string, date: string) => userId + '~' + date;
export const instant = (date: string, time: string) => new Date(date + 'T' + time + ':00+07:00').toISOString();
export function assignmentFor(shift: Shift, userId: string, date: string): Assignment {
  const endDate = shift.end <= shift.start ? dayOffset(date, 1) : date;
  return {
    id: assignmentKey(userId, date), userId, shiftId: shift.id, date, name: shift.name,
    startsAt: instant(date, shift.start), endsAt: instant(endDate, shift.end), graceMinutes: shift.graceMinutes,
  };
}
const minuteDelta = (a: string, b: string) => Math.max(0, Math.floor((Date.parse(a) - Date.parse(b)) / MINUTE));
export function calculate(shift: Assignment, checkIn: string, checkOut: string | null, adjusted = false): Attendance {
  const late = Date.parse(checkIn) > Date.parse(shift.startsAt) + shift.graceMinutes * MINUTE;
  return {
    id: shift.id, userId: shift.userId, date: shift.date, assignmentId: shift.id,
    shiftName: shift.name, startsAt: shift.startsAt, endsAt: shift.endsAt, graceMinutes: shift.graceMinutes,
    checkIn, checkOut, adjusted,
    lateMinutes: late ? Math.max(1, minuteDelta(checkIn, shift.startsAt)) : 0,
    earlyMinutes: checkOut ? minuteDelta(shift.endsAt, checkOut) : 0,
    overtimeMinutes: checkOut ? minuteDelta(checkOut, shift.endsAt) : 0,
    workedMinutes: checkOut ? minuteDelta(checkOut, checkIn) : 0,
  };
}
export function chooseAction(assignments: Assignment[], rows: Attendance[], now: string):
{ action: Action | null; currentAssignment: Assignment | null } {
  const epoch = Date.parse(now);
  const fourHours = 240 * MINUTE;
  const stored = new Map(rows.map(row => [row.id, row]));
  for (const shift of assignments) {
    const row = stored.get(shift.id);
    if (row && !row.checkOut && epoch >= Date.parse(row.checkIn) && epoch <= Date.parse(shift.endsAt) + fourHours) {
      return { action: 'out', currentAssignment: shift };
    }
  }
  const shift = [...assignments].reverse().find(a => !stored.has(a.id)
    && epoch >= Date.parse(a.startsAt) - 60 * MINUTE && epoch < Date.parse(a.endsAt));
  if (shift) return { action: 'in', currentAssignment: shift };
  return { action: null, currentAssignment: [...assignments].reverse().find(a => a.date === workDate(now)) ?? null };
}
export function recordStatus(row: Attendance | undefined, shift: Assignment, now: string) {
  if (row?.checkOut) return 'closed';
  if (row) return Date.parse(now) > Date.parse(shift.endsAt) + 240 * MINUTE ? 'missing-out' : 'working';
  return now >= shift.endsAt ? 'missing-in' : 'scheduled';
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


