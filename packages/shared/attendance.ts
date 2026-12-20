import { adjustmentWindow, policyOf } from './attendance-policy';
import type { Action, Assignment, Attendance, AttendanceRequest, EmployeeHome, Shift } from '../types';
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
const windowEnd = (time: string) => Date.parse(time) + MINUTE - 1;
export const flexSlot = (shift: Pick<Shift, 'flex'>) => shift.flex?.action === 'out' ? 1 : shift.flex ? 2 : null;
const openFlex = (shift: Pick<Assignment, 'flex'>, action: Action) =>
  shift.flex?.action === action && shift.flex.byPunch === true;
export function breakDeadline(first: Attendance) {
  return first.checkOut ? Date.parse(first.checkOut) + policyOf(first).breakMinutes * MINUTE : undefined;
}
export function flexibleBreakAfter(shift: Assignment, preceding: Assignment | undefined, row?: Attendance, before?: Attendance) {
  if (shift.flex?.action !== 'in' || preceding?.flex?.action !== 'out' || !row || !before?.checkOut
    || preceding.id !== assignmentKey(shift.userId, shift.date) || row.assignmentId !== shift.id || before.assignmentId !== preceding.id) return;
  const elapsed = Date.parse(row.checkIn) - Date.parse(before.checkOut);
  if (elapsed < 0) return;
  return { minutes: Math.floor(elapsed / MINUTE), exceeded: elapsed > policyOf(before).breakMinutes * MINUTE };
}
export function assignmentFor(shift: Shift, userId: string, date: string, slot = 1): Assignment {
  const endDate = shift.end <= shift.start ? dayOffset(date, 1) : date;
  return {
    id: assignmentKey(userId, date, slot), userId, shiftId: shift.id, date, slot, name: shift.name,
    startsAt: instant(date, shift.start), endsAt: instant(endDate, shift.end), graceMinutes: shift.graceMinutes,
    ...(shift.flex && { flex: { ...shift.flex, from: instant(date, shift.flex.from), to: instant(date, shift.flex.to) } }),
  };
}
export function assignmentOnDate(source: Assignment, date: string, occupied: ReadonlySet<string>): Assignment | null {
  const preferred = assignmentSlots.find(slot => slot === source.slot) ?? 1;
  const required = flexSlot(source);
  const slots = required ? [required] : [preferred, ...assignmentSlots];
  const slot = slots.find(number => !occupied.has(assignmentKey(source.userId, date, number)));
  if (slot === undefined) return null;
  const deltaMs = Date.parse(date) - Date.parse(source.date);
  const move = (at: string) => new Date(Date.parse(at) + deltaMs).toISOString();
  return {
    ...source, id: assignmentKey(source.userId, date, slot), date, slot, rotationId: undefined,
    startsAt: move(source.startsAt), endsAt: move(source.endsAt),
    ...(source.flex && { flex: { ...source.flex, from: move(source.flex.from), to: move(source.flex.to) } }),
  };
}
export function overlapsAssignment(assignment: Assignment, other: Assignment) {
  const first = (shift: Assignment) => Date.parse(assignmentStartsAt(shift));
  const last = (shift: Assignment) => shift.flex?.action === 'out' && !shift.flex.byPunch
    ? windowEnd(shift.flex.to) + 1 : Date.parse(shift.endsAt);
  return assignment.userId === other.userId && assignment.id !== other.id
    && first(assignment) < last(other) && first(other) < last(assignment);
}
const minuteDelta = (a: string, b: string) => Math.max(0, Math.floor((Date.parse(a) - Date.parse(b)) / MINUTE));
export const workedFrom = (row: Pick<Attendance, 'checkIn' | 'startsAt' | 'flex'>) =>
  row.flex?.action === 'in' ? Date.parse(row.checkIn) : Math.max(Date.parse(row.checkIn), Date.parse(row.startsAt));
export const workedOverlap = (row: Attendance, other: Attendance) =>
  row.userId === other.userId && row.assignmentId !== other.assignmentId && row.checkOut !== null && other.checkOut !== null
    && Math.max(workedFrom(row), workedFrom(other)) < Math.min(Date.parse(row.checkOut), Date.parse(other.checkOut));

export function adjustmentBaseVersion(shift: Assignment, row: Attendance | null) {
  return JSON.stringify([shift.shiftId, shift.name, shift.startsAt, shift.endsAt, shift.graceMinutes,
    row && [row.checkIn, row.checkOut, row.workedMinutes, row.lateMinutes, row.earlyMinutes, row.overtimeMinutes,
      Boolean(row.adjusted), Boolean(row.missingOut)], ...(shift.flex ? [shift.flex] : [])]);
}
export const adjustmentIsCurrent = (expected: string | undefined, shift: Assignment, row: Attendance | null) =>
  expected === undefined ? row === null : expected === adjustmentBaseVersion(shift, row);
export function checkoutRequestIsCurrent(request: AttendanceRequest, shift: Assignment, row: Attendance | null) {
  if (adjustmentIsCurrent(request.baseVersion, shift, row)) return true;
  // The next punch can flag the preceding open row without changing any actual hours.
  return Boolean(request.forgotCheckout && row?.missingOut && !row.checkOut && row.checkIn === request.checkIn
    && request.baseVersion === adjustmentBaseVersion(shift, { ...row, missingOut: false }));
}

export function validForgotCheckout(work: { assignments: Assignment[]; records: Attendance[] },
  shift: Assignment, checkIn: string, checkOut: string, now: string) {
  const first = openFirstShift(work.assignments, work.records, now);
  return first?.shift.id === shift.id && first.row.checkIn === checkIn && now >= shift.endsAt
    && checkOut > checkIn && checkOut <= now
    && !work.records.some(r => r.date === shift.date && r.assignmentId !== shift.id && r.checkIn < checkOut);
}

// Select by scheduled time, since a manually assigned slot need not be chronological.
export function openFirstShift(assignments: Assignment[], records: Attendance[], now: string) {
  const today = workDate(now);
  const shifts = assignments.filter(a => a.date === today).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  if (shifts.length < 2) return;
  const [shift, next] = shifts;
  const row = records.find(r => r.assignmentId === shift.id);
  if (row && !row.checkOut && row.checkIn <= now) return { shift, row, next };
}
type AttendanceTimes = Pick<Attendance, 'checkIn' | 'checkOut'>;
export const matchesAttendanceTimes = (row: AttendanceTimes | null | undefined, expected: AttendanceTimes | null) =>
  row?.checkIn === expected?.checkIn && row?.checkOut === expected?.checkOut;

export function calculate(shift: Assignment, checkIn: string, checkOut: string | null, adjusted = false): Attendance {
  const flexibleIn = shift.flex?.action === 'in' ? shift.flex : undefined;
  const flexibleOut = shift.flex?.action === 'out' ? shift.flex : undefined;
  const lateFrom = flexibleIn?.to ?? shift.startsAt;
  const late = !openFlex(shift, 'in') && Date.parse(checkIn) > (flexibleIn?.to
    ? windowEnd(flexibleIn.to) : Date.parse(lateFrom) + shift.graceMinutes * MINUTE);
  return {
    id: shift.id, userId: shift.userId, date: shift.date, assignmentId: shift.id,
    shiftName: shift.name, startsAt: shift.startsAt, endsAt: shift.endsAt, graceMinutes: shift.graceMinutes,
    checkIn, checkOut, adjusted,
    ...(shift.policy && { policy: shift.policy }),
    ...(shift.flex && { flex: shift.flex }),
    lateMinutes: late ? Math.max(1, minuteDelta(checkIn, lateFrom)) : 0,
    earlyMinutes: checkOut && !openFlex(shift, 'out') ? minuteDelta(flexibleOut?.from ?? shift.endsAt, checkOut) : 0,
    overtimeMinutes: checkOut && !openFlex(shift, 'out') ? minuteDelta(checkOut, flexibleOut?.to ?? shift.endsAt) : 0,
    workedMinutes: checkOut ? Math.max(0, Math.floor((Date.parse(checkOut) - workedFrom({ checkIn, ...shift })) / MINUTE)) : 0,
  };
}
// A pending request can unlock only the paired by-punch shift. It never supplies a paid checkout.
export function employeeWork(assignments: Assignment[], records: Attendance[], now: string,
  request?: AttendanceRequest | null): EmployeeHome {
  const first = request && openFirstShift(assignments, records, now);
  let pendingCheckout: EmployeeHome['pendingCheckout'];
  if (first && request?.status === 'pending' && request.id === first.shift.id && request.userId === first.row.userId) {
    const { shift, row, next } = first;
    pendingCheckout = { id: request.id, checkOut: request.checkOut, forgotCheckout: request.forgotCheckout };
    if (policyOf(row).allowPendingCheckout && request.forgotCheckout && request.checkOut && request.checkOut <= now
      && request.checkOut > row.checkIn && request.createdAt <= now && now >= shift.endsAt
      && openFlex(shift, 'out') && openFlex(next, 'in') && next.id === assignmentKey(row.userId, row.date, 2)
      && !records.some(r => r.assignmentId === next.id) && checkoutRequestIsCurrent(request, shift, row)) {
      assignments = assignments.map(a => a.id === next.id ? { ...a, pendingEntryAt: request.createdAt } : a);
    }
  }
  return { assignments, records, pendingCheckout, ...chooseAction(assignments, records, now) };
}

export function checkInOpens(shift: Assignment, preceding?: Attendance) {
  if (shift.flex?.action !== 'in') return Date.parse(shift.startsAt) - policyOf(shift).earlyCheckInMinutes * MINUTE;
  if (!shift.flex.byPunch) return Date.parse(shift.flex.from);
  const checkedOut = preceding?.assignmentId === assignmentKey(shift.userId, shift.date)
    && preceding.flex?.action === 'out' && preceding.checkOut;
  return Date.parse(checkedOut || shift.pendingEntryAt || shift.startsAt);
}
export const assignmentStartsAt = (shift: Assignment) => shift.flex?.action === 'in' && !shift.flex.byPunch ? shift.flex.from : shift.startsAt;
export const checkInCloses = (shift: Assignment) =>
  shift.flex?.action === 'in' && !shift.flex.byPunch ? windowEnd(shift.flex.to) + 1 : Date.parse(shift.endsAt);
export function blockedByBreak(shift: Assignment, preceding: Attendance | undefined, epoch: number) {
  if (shift.flex?.action !== 'in' || preceding?.flex?.action !== 'out' || !preceding.checkOut
    || preceding.assignmentId !== assignmentKey(shift.userId, shift.date) || policyOf(preceding).allowOverlongBreak) return false;
  const deadline = breakDeadline(preceding);
  return deadline !== undefined && epoch > deadline;
}
const checkOutCloses = (shift: Pick<Assignment, 'flex' | 'endsAt' | 'policy'>) =>
  shift.flex?.action === 'out' && !shift.flex.byPunch ? windowEnd(shift.flex.to)
    : Date.parse(shift.endsAt) + policyOf(shift).lateCheckOutMinutes * MINUTE;
function checkoutSuperseded(row: Attendance, next: Assignment, epoch: number) {
  if (next.pendingEntryAt && row.assignmentId === assignmentKey(next.userId, next.date)
    && epoch >= Date.parse(next.pendingEntryAt)) return true;
  const end = row.flex?.action === 'out' && !row.flex.byPunch ? checkOutCloses(row) : Date.parse(row.endsAt);
  return row.userId === next.userId && Date.parse(next.startsAt) >= end && epoch > end && epoch >= checkInOpens(next);
}
export function missedCheckouts(rows: Attendance[], next: Assignment, now: string) {
  const epoch = Date.parse(now);
  return rows.filter(row => !row.checkOut && !row.missingOut
    && epoch >= Date.parse(row.checkIn) && (row.flex?.action === 'out' || epoch <= checkOutCloses(row))
    && checkoutSuperseded(row, next, epoch));
}
export function chooseAction(assignments: Assignment[], rows: Attendance[], now: string):
{ action: Action | null; currentAssignment: Assignment | null } {
  const epoch = Date.parse(now);
  const ordered = [...assignments].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const stored = new Map(rows.map(row => [row.assignmentId, row]));
  for (const shift of ordered) {
    const row = stored.get(shift.id);
    if (row && epoch >= Date.parse(row.checkIn) && recordStatus(row, shift, now, ordered) === 'working') {
      const opens = shift.flex?.byPunch ? shift.startsAt : shift.flex?.from;
      return { action: shift.flex?.action === 'out' && opens && now < opens ? null : 'out', currentAssignment: shift };
    }
  }
  const shift = ordered.find(a => {
    const before = stored.get(assignmentKey(a.userId, a.date));
    return !stored.has(a.id) && epoch < checkInCloses(a) && epoch >= checkInOpens(a, before)
      && !blockedByBreak(a, before, epoch);
  });
  if (shift) return { action: 'in', currentAssignment: shift };
  const today = workDate(now);
  const todayShifts = ordered.filter(a => a.date === today);
  return { action: null, currentAssignment: todayShifts.find(a => a.startsAt > now) ?? todayShifts.at(-1) ?? null };
}
export type AttendanceStatus = 'closed' | 'working' | 'scheduled' | 'missing-in' | 'missing-out';
export function recordStatus(row: Attendance | undefined, shift: Assignment, now: string,
  assignments: Assignment[] = [], preceding?: Attendance): AttendanceStatus {
  if (row?.checkOut) return 'closed';
  if (row) {
    const epoch = Date.parse(now);
    return row.missingOut || epoch > checkOutCloses(row) || assignments.some(next => checkoutSuperseded(row, next, epoch))
      ? 'missing-out' : 'working';
  }
  const epoch = Date.parse(now);
  return epoch >= checkInCloses(shift) || blockedByBreak(shift, preceding, epoch) ? 'missing-in' : 'scheduled';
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
    && (row.flex?.action === 'out' || epoch <= checkOutCloses(row))
    && byUser.get(row.userId)?.some(next => checkoutSuperseded(row, next, epoch))
    ? { ...row, missingOut: true } : row);
}
export function requestedTimesFit(shift: Assignment, checkIn: string, checkOut: string | null, now: string) {
  const start = openFlex(shift, 'in') ? Date.parse(instant(shift.date, '00:00'))
    : Date.parse(assignmentStartsAt(shift)) - adjustmentWindow.beforeMinutes * MINUTE;
  const end = Date.parse(shift.endsAt);
  const first = Date.parse(checkIn);
  const last = checkOut === null ? first : Date.parse(checkOut);
  return first >= start && first < end && last >= first
    && last <= Math.min(Date.parse(now), (shift.flex?.action === 'out' && !shift.flex.byPunch ? windowEnd(shift.flex.to) : end) + adjustmentWindow.afterMinutes * MINUTE);
}
export const duration = (minutes: number) => Math.floor(minutes / 60) + 'g ' + (minutes % 60) + 'p';


