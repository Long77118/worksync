import type { Assignment, FixedScheduleConfig, RotationChange, RotationPhase, RotationPreview, ScheduleConfig, ShiftRotation } from '../types';
import { assignmentFor, assignmentKey, assignmentSlots, assignmentStartsAt, dayOffset, flexSlot, overlapsAssignment, workDate } from './attendance';

export const rotationHorizon = 30;
export const manualRotationIssue = 'Ca đã phân tay, chỉnh tay hoặc gỡ tay.';
export const legacyRotationIssue = 'Ngày có ngoại lệ cũ cần giữ nguyên.';
export const lockedRotationIssue = 'Ca đã bắt đầu, đã chấm công hoặc đang chờ điều chỉnh.';
const overlapIssue = 'Khung giờ bị trùng trong ngày hoặc với ca qua đêm ở ngày liền kề.';
const incompleteFlexIssue = 'Giữ lịch hiện tại vì không thể phân đủ hai ca linh hoạt trong ngày.';
const dayMs = 86_400_000;
const weekday = (date: string) => new Date(date).getUTCDay();
const phases = ['A', 'B'] as const;

export function overlappingRotationPhase({ config, userId, shifts }: ShiftRotation) {
  if (!config.enabled) return undefined;
  if (config.mode === 'fixed') {
    const rows = fixedScheduleSlots(config).map(({ shiftId, slot }) => assignmentFor(shifts[shiftId], userId, config.startDate, slot));
    return rows.some(row => rows.some(other => overlapsAssignment(row, other))) ? 'cố định' : undefined;
  }
  return phases.find(phase => {
    const [first, second] = phase === 'A' ? config.a : config.b;
    return overlapsAssignment(assignmentFor(shifts[first], userId, config.startDate, 1),
      assignmentFor(shifts[second], userId, config.startDate, 2));
  });
}

export function fixedScheduleSlots(config: FixedScheduleConfig) {
  return 'slots' in config ? [...config.slots].sort((a, b) => a.slot - b.slot) : [{ shiftId: config.shiftId, slot: config.slot }];
}

export const scheduleShiftIds = (config: ScheduleConfig) =>
  [...new Set(config.mode === 'fixed' ? fixedScheduleSlots(config).map(row => row.shiftId) : [...config.a, ...config.b])];
export const usesFlexibleBreak = ({ config, shifts }: ShiftRotation) => scheduleShiftIds(config).some(id => shifts[id]?.flex);
export function validFlexibleBreakSchedule({ config, shifts }: ShiftRotation) {
  const groups = config.mode === 'fixed' ? [fixedScheduleSlots(config)]
    : [config.a, config.b].map(group => group.map((shiftId, index) => ({ shiftId, slot: index + 1 })));
  return groups.every(group => {
    const required = group.flatMap(({ shiftId, slot }) => {
      const position = flexSlot(shifts[shiftId]);
      return position ? [{ position, slot }] : [];
    });
    return !required.length || required.length === 2 && required.every(({ position, slot }) => position === slot);
  });
}
export const scheduleActiveOn = (config: ScheduleConfig, date: string) =>
  config.enabled && (!config.endDate || config.endDate >= date);

export const slotOverrideKey = (uid: string, date: string, slot = 1) =>
  assignmentKey(uid, date) + '~slot' + slot;

export async function checkedRotationPreview(rotation: ShiftRotation, preview: RotationPreview, revision: string | null) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(
    JSON.stringify([rotation.userId, revision, rotation.config, rotation.shifts, preview]),
  ));
  return { ...preview, confirmation: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') };
}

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

interface RotationSlotPlan {
  current?: Assignment;
  expected?: Assignment;
  action: RotationChange['action'];
  reason?: string;
}

export function planRotation(
  rotation: ShiftRotation, now: string, assignments: Assignment[],
  constraints: { dates: ReadonlyMap<string, string>; slots: ReadonlyMap<string, string>; approvedLeave: readonly string[] },
) {
  const { userId, config, shifts } = rotation;
  const today = workDate(now);
  const through = dayOffset(today, rotationHorizon);
  const weeklyOff = new Set(config.weekdaysOff);
  const approvedLeave = new Set(constraints.approvedLeave);
  const daysOff = new Set([...config.daysOff, ...approvedLeave]);
  const fixed = config.mode === 'fixed';
  const weekly = !fixed && config.cadence === 'week';
  const startWeek = Date.parse(dayOffset(config.startDate, -((weekday(config.startDate) + 6) % 7)));
  const fixedSlots = fixed ? fixedScheduleSlots(config) : [];
  const byId = new Map(assignments.map(row => [row.id, row]));
  let workdays = fixed || weekly ? 0 : workdaysBefore(config.startDate, today, weeklyOff, daysOff);
  const days = Array.from({ length: rotationHorizon + 1 }, (_, offset) => {
    const date = dayOffset(today, offset);
    const inRange = date >= config.startDate && (!config.endDate || date <= config.endDate);
    const working = config.enabled && inRange && !weeklyOff.has(weekday(date)) && !daysOff.has(date);
    let phase: RotationPhase | null = null;
    if (!fixed && working) {
      const turn = weekly ? Math.floor((Date.parse(date) - startWeek) / (7 * dayMs)) : workdays++;
      phase = turn % 2 === 0 ? config.first : config.first === 'A' ? 'B' : 'A';
    }
    const planned = fixed ? (working ? fixedSlots : [])
      : (phase === 'A' ? config.a : phase === 'B' ? config.b : []).map((shiftId, index) => ({ shiftId, slot: index + 1 }));
    const slots: RotationSlotPlan[] = [];
    for (const slot of assignmentSlots) {
      const key = assignmentKey(userId, date, slot);
      const current = byId.get(key);
      const item = planned.find(row => row.slot === slot);
      const expected = item && { ...assignmentFor(shifts[item.shiftId], userId, date, slot), rotationId: userId };
      if (!current && !expected) continue;
      const reason = constraints.dates.get(date) ?? constraints.slots.get(key)
        ?? (current && current.rotationId !== userId ? manualRotationIssue : undefined)
        ?? (current && assignmentStartsAt(current) <= now || expected && assignmentStartsAt(expected) <= now ? lockedRotationIssue : undefined);
      const same = current && expected && current.shiftId === expected.shiftId && current.name === expected.name
        && current.startsAt === expected.startsAt && current.endsAt === expected.endsAt && current.graceMinutes === expected.graceMinutes
        && current.flex?.action === expected.flex?.action && current.flex?.from === expected.flex?.from && current.flex?.to === expected.flex?.to
        && current.flex?.byPunch === expected.flex?.byPunch;
      slots.push({ current, expected, reason, action: reason || same ? 'keep' : !expected ? 'remove' : current ? 'update' : 'add' });
    }
    const note = approvedLeave.has(date) ? 'Nghỉ phép đã duyệt'
      : !config.enabled ? 'Đã tắt lịch' : !inRange ? 'Ngoài thời gian áp dụng'
        : daysOff.has(date) || weeklyOff.has(weekday(date)) ? 'Nghỉ theo lịch' : undefined;
    return { date, phase, slots, note, show: inRange || slots.some(row => row.current?.rotationId === userId) };
  });
  const neighbors = assignments.filter(row => row.date < today || row.date > through);
  const slots = days.flatMap(day => day.slots);
  const resultingShift = (slot: RotationSlotPlan) => slot.action === 'keep' ? slot.current : slot.expected;
  // Rejected updates retain their old shift, which may block another proposed shift.
  while (true) {
    const resulting = [...neighbors, ...slots.flatMap(slot => resultingShift(slot) ?? [])];
    const conflicts = slots.filter(slot => (slot.action === 'add' || slot.action === 'update')
      && resulting.some(other => overlapsAssignment(slot.expected!, other)));
    for (const slot of conflicts) { slot.action = 'keep'; slot.reason = overlapIssue; }
    // Add or update flexible shifts together if an existing override permits both sides of the break.
    const incomplete = days.flatMap(day => {
      const flexible = day.slots.filter(slot => slot.expected?.flex);
      if (flexible.length !== 2 || flexible.every(slot => resultingShift(slot)?.flex?.action === slot.expected?.flex?.action)) return [];
      return flexible.filter(slot => slot.action === 'add' || slot.action === 'update');
    });
    for (const slot of incomplete) { slot.action = 'keep'; slot.reason = incompleteFlexIssue; }
    if (!conflicts.length && !incomplete.length) break;
  }
  const save = slots.flatMap(slot => slot.action === 'add' || slot.action === 'update' ? [slot.expected!] : []);
  const remove = slots.flatMap(slot => slot.action === 'remove' ? [slot.current!.id] : []);
  const preview: RotationPreview = {
    through, days: days.filter(day => day.show).map(day => {
      const changes = day.slots.map(({ action, current, expected, reason }): RotationChange => ({
        action: action === 'keep' && !current ? 'skip' : action,
        shift: (action === 'keep' || action === 'remove' ? current ?? expected : expected)!,
        previous: action === 'update' ? current : undefined, reason,
        // A blocked addition has the proposed shift in the comparison and no row in the resulting schedule.
      }));
      return {
        date: day.date, phase: day.phase, note: day.note, shifts: day.slots.flatMap(slot => resultingShift(slot) ?? []),
        changes, issue: [...new Set(changes.flatMap(change => change.reason ?? []))].join(' ') || undefined,
      };
    }),
    saved: save.length, removed: remove.length,
  };
  return { preview, save, remove };
}
