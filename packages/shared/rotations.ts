import type { Assignment, RotationPhase, RotationPreview, ScheduleConfig, ShiftRotation } from '../types';
import { assignmentFor, dayOffset, overlapsAssignment, workDate } from './attendance';

export const rotationHorizon = 30;
export const manualRotationIssue = 'Ngày có lịch đã phân tay hoặc đã chỉnh tay.';
export const lockedRotationIssue = 'Ngày có ca đã bắt đầu, đã chấm công hoặc đang chờ điều chỉnh.';
const dayMs = 86_400_000;
const weekday = (date: string) => new Date(date).getUTCDay();
const phases = ['A', 'B'] as const;

export function overlappingRotationPhase({ config, userId, shifts }: ShiftRotation) {
  if (!config.enabled || config.mode === 'fixed') return undefined;
  return phases.find(phase => {
    const [first, second] = phase === 'A' ? config.a : config.b;
    return overlapsAssignment(assignmentFor(shifts[first], userId, config.startDate, 1),
      assignmentFor(shifts[second], userId, config.startDate, 2));
  });
}

export const scheduleShiftIds = (config: ScheduleConfig) =>
  config.mode === 'fixed' ? [config.shiftId] : [...new Set([...config.a, ...config.b])];
export const scheduleActiveOn = (config: ScheduleConfig, date: string) =>
  config.enabled && (!config.endDate || config.endDate >= date);

function workdaysBefore(start: string, end: string, weeklyOff: Set<number>, daysOff: Set<string>) {
  const days = Math.max(0, (Date.parse(end) - Date.parse(start)) / dayMs);
  const weeks = Math.floor(days / 7);
  let workdays = weeks * (7 - weeklyOff.size);
  for (let offset = 0; offset < days % 7; offset++) {
    if (!weeklyOff.has((weekday(start) + offset) % 7)) workdays++;
  }
  for (const date of daysOff) {
    if (date >= start && date < end && !weeklyOff.has(weekday(date))) workdays--;
  }
  return workdays;
}

export function planRotation(rotation: ShiftRotation, now: string, assignments: Assignment[], protectedDates: ReadonlyMap<string, string>) {
  const { userId, config, shifts } = rotation;
  const today = workDate(now);
  const through = dayOffset(today, rotationHorizon);
  const weeklyOff = new Set(config.weekdaysOff);
  const daysOff = new Set(config.daysOff);
  const fixed = config.mode === 'fixed';
  const weekly = !fixed && config.cadence === 'week';
  const startWeek = Date.parse(dayOffset(config.startDate, -((weekday(config.startDate) + 6) % 7)));
  let workdays = fixed || weekly ? 0 : workdaysBefore(config.startDate, today, weeklyOff, daysOff);
  const days = Array.from({ length: rotationHorizon + 1 }, (_, offset) => {
    const date = dayOffset(today, offset);
    const current = assignments.filter(assignment => assignment.date === date);
    const inRange = date >= config.startDate && (!config.endDate || date <= config.endDate);
    const working = config.enabled && inRange && !weeklyOff.has(weekday(date)) && !daysOff.has(date);
    let phase: RotationPhase | null = null;
    if (!fixed && working) {
      const turn = weekly ? Math.floor((Date.parse(date) - startWeek) / (7 * dayMs)) : workdays++;
      phase = turn % 2 === 0 ? config.first : config.first === 'A' ? 'B' : 'A';
    }
    const planned = fixed ? (working ? [[config.shiftId, config.slot] as const] : [])
      : (phase === 'A' ? config.a : phase === 'B' ? config.b : []).map((id, index) => [id, index + 1] as const);
    const expected = planned.map(([id, slot]) => ({ ...assignmentFor(shifts[id], userId, date, slot), rotationId: userId }));
    const relevant = expected.length > 0 || current.some(row => row.rotationId === userId);
    const issue = protectedDates.get(date)
      ?? (current.some(row => row.rotationId !== userId) ? manualRotationIssue : undefined)
      ?? (current.some(row => row.startsAt <= now) || expected.some(row => row.startsAt <= now) ? lockedRotationIssue : undefined);
    return { date, phase, current, expected, issue, show: inRange || relevant };
  });
  const neighbors = assignments.filter(row => row.date < today || row.date > through);
  // Once a day is held for review, its existing shifts also constrain the adjacent workdays.
  while (true) {
    const resulting = [...neighbors, ...days.flatMap(day => day.issue ? day.current : day.expected)];
    const conflicts = days.filter(day => !day.issue && day.expected.some(row =>
      resulting.some(other => overlapsAssignment(row, other))));
    if (!conflicts.length) break;
    for (const day of conflicts) day.issue = 'Khung giờ bị trùng trong ngày hoặc với ca qua đêm ở ngày liền kề.';
  }
  const save: Assignment[] = [];
  const remove: string[] = [];
  for (const day of days) {
    if (day.issue) continue;
    const expected = new Map(day.expected.map(row => [row.id, row]));
    for (const current of day.current) {
      if (current.rotationId === userId && !expected.has(current.id)) remove.push(current.id);
    }
    for (const row of day.expected) {
      const current = day.current.find(old => old.id === row.id);
      if (!current || current.shiftId !== row.shiftId || current.name !== row.name || current.startsAt !== row.startsAt
        || current.endsAt !== row.endsAt || current.graceMinutes !== row.graceMinutes) save.push(row);
    }
  }
  const preview: RotationPreview = {
    through, days: days.filter(day => day.show).map(day => ({
      date: day.date, phase: day.phase, shifts: day.issue ? day.current : day.expected, issue: day.issue,
    })),
    saved: save.length, removed: remove.length,
  };
  return { preview, save, remove };
}
