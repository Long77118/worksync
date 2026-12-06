import type { Assignment, Attendance, AttendanceRequest, ScheduleConfig, Shift, ShiftRotation, User } from '../../../packages/types';
import { assignmentKey, assignmentSlots, assignmentStartsAt, dayOffset, workDate } from '../../../packages/shared/attendance';
import { checkedRotationPreview, legacyRotationIssue, lockedRotationIssue, manualRotationIssue, overlappingRotationPhase, planRotation, rotationHorizon, scheduleActiveOn, scheduleShiftIds, slotOverrideKey, usesFlexibleBreak, validFlexibleBreakSchedule } from '../../../packages/shared/rotations';
import { AppError, conflict, iso, must } from './http';
import type { Actor } from './identity';
import { audit, currentActor, flexibleBreakEnabled } from './records';
import type { Database, Reader, Transaction } from './store';
import { approvedLeaveDates } from './approved-leave';

const collection = 'shiftRotations';
const rotationPath = (uid: string) => collection + '/' + uid;
const assignmentPath = (id: string) => 'shiftAssignments/' + id;
const overridePath = (uid: string, date: string) => 'shiftRotationOverrides/' + assignmentKey(uid, date);
export const rotationCron = '*/5 * * * *';

export function markManualRotationChange(tx: Transaction, assignment: Assignment | null | undefined) {
  if (assignment) {
    const { userId, date, slot = 1 } = assignment;
    tx.set('shiftRotationOverrides/' + slotOverrideKey(userId, date, slot), { userId, date, slot });
  }
}

function nextRun(config: ScheduleConfig, today: string) {
  if (!config.enabled || (config.endDate && config.endDate <= today)) return undefined;
  return [dayOffset(today, 1), dayOffset(config.startDate, -rotationHorizon)].sort().at(-1);
}

async function rotationFor(db: Reader, uid: string, config: ScheduleConfig, existing: ShiftRotation | null, now: string) {
  const today = workDate(now);
  const prior = existing?.config;
  if (prior && prior.mode !== config.mode && scheduleActiveOn(prior, today)) {
    throw conflict('Hãy tắt lịch tự động đang áp dụng cho nhân viên này trước khi đổi loại lịch.');
  }
  const ids = scheduleShiftIds(config);
  const templates = await db.getMany<Shift>(ids.map(id => 'shifts/' + id));
  const shifts = Object.fromEntries(ids.map((id, index) => {
    const previous = existing && Object.hasOwn(existing.shifts, id) ? existing.shifts[id] : undefined;
    return [id, must(templates[index] ?? previous, 'Không tìm thấy mẫu ca. Hãy chọn lại mẫu ca.')];
  }));
  const user = await db.get<User>('users/' + uid);
  if (user?.role !== 'employee' || !user.enabled || user.deletedAt || user.deletionRequestedAt) {
    throw conflict('Chỉ lập lịch cho nhân viên đang hoạt động.');
  }
  const normalized = config.mode === 'fixed' ? config : { ...config, cadence: config.cadence ?? (prior?.mode !== 'fixed' ? prior?.cadence : undefined) ?? 'workday' };
  const rotation = { userId: uid, config: normalized, shifts, revision: crypto.randomUUID(), nextRunOn: nextRun(config, today) };
  if (config.enabled && usesFlexibleBreak(rotation)) {
    if (!await flexibleBreakEnabled(db)) throw conflict('Phân ca linh hoạt đang tạm tắt.');
    if (!validFlexibleBreakSchedule(rotation)) throw conflict('Hãy xếp mẫu ra linh hoạt ở ca 1 và mẫu vào linh hoạt ở ca 2 trong cùng lịch.');
  }
  const conflictDay = overlappingRotationPhase(rotation);
  if (conflictDay) throw conflict('Các ca trong lịch ' + conflictDay + ' bị trùng giờ.');
  return rotation;
}

async function calendar(db: Reader, rotation: ShiftRotation, now: string, approvedLeave?: string, removedShifts?: ReadonlySet<string>) {
  const today = workDate(now);
  const uid = rotation.userId;
  const dates = Array.from({ length: rotationHorizon + 1 }, (_, index) => dayOffset(today, index));
  const keys = (days: string[]) => days.flatMap(date => assignmentSlots.map(slot => assignmentKey(uid, date, slot)));
  const near = keys([dayOffset(today, -1), ...dates, dayOffset(today, rotationHorizon + 1)]);
  const current = keys(dates);
  const config = rotation.config;
  const first = config.mode !== 'fixed' && config.cadence !== 'week' && config.startDate < today ? config.startDate : today;
  const overrideKeys = [...dates.map(date => overridePath(uid, date)),
    ...dates.flatMap(date => assignmentSlots.map(slot => 'shiftRotationOverrides/' + slotOverrideKey(uid, date, slot)))];
  const [assignments, attendance, requests, overrides, extraDays] = await Promise.all([
    db.getMany<Assignment>(near.map(assignmentPath)),
    db.getMany<Attendance>(current.map(id => 'attendance/' + id)),
    db.getMany<AttendanceRequest>(current.map(id => 'attendanceRequests/' + id)),
    db.getMany<{ date: string }>(overrideKeys),
    approvedLeaveDates(db, uid, first, dates[dates.length - 1]),
  ]);
  const protectedDates = new Map<string, string>();
  const protectedSlots = new Map<string, string>();
  dates.forEach((date, index) => {
    if (overrides[index]) protectedDates.set(date, legacyRotationIssue);
  });
  current.forEach((key, index) => {
    if (overrides[dates.length + index]) protectedSlots.set(key, manualRotationIssue);
    if (attendance[index] || requests[index]?.status === 'pending') protectedSlots.set(key, lockedRotationIssue);
  });
  if (approvedLeave) extraDays.push(approvedLeave);
  return planRotation(rotation, now, assignments.filter((row): row is Assignment => row !== null && !removedShifts?.has(row.id)),
    { dates: protectedDates, slots: protectedSlots, approvedLeave: extraDays });
}

function applyPlan(tx: Transaction, plan: Awaited<ReturnType<typeof calendar>>) {
  for (const row of plan.save) tx.set(assignmentPath(row.id), row);
  for (const id of plan.remove) tx.delete(assignmentPath(id));
}

export function getRotation(db: Reader, uid: string) {
  return db.get<ShiftRotation>(rotationPath(uid));
}

export async function applyApprovedLeave(tx: Transaction, uid: string, date: string, now: string) {
  const keys = assignmentSlots.map(slot => assignmentKey(uid, date, slot));
  const [assigned, attendance, adjustments, rotation] = await Promise.all([
    tx.getMany<Assignment>(keys.map(assignmentPath)),
    tx.getMany<Attendance>(keys.map(id => 'attendance/' + id)),
    tx.getMany<AttendanceRequest>(keys.map(id => 'attendanceRequests/' + id)),
    getRotation(tx, uid),
  ]);
  if (attendance.some(Boolean) || assigned.some(row => row && assignmentStartsAt(row) <= now)) {
    throw conflict('Ngày xin nghỉ có ca đã bắt đầu hoặc có giờ chấm công.');
  }
  const removed = new Set(assigned.flatMap(row => row ? [row.id] : []));
  if (adjustments.some(row => row?.status === 'pending')) {
    throw conflict('Hãy xử lý yêu cầu điều chỉnh của ca trước khi duyệt nghỉ.');
  }
  const plan = rotation?.config.enabled && date <= dayOffset(workDate(now), rotationHorizon)
    && (!usesFlexibleBreak(rotation) || await flexibleBreakEnabled(tx))
    ? await calendar(tx, rotation, now, date, removed) : null;
  for (const id of removed) tx.delete(assignmentPath(id));
  if (plan) applyPlan(tx, plan);
}

export async function previewRotation(db: Reader, uid: string, config: ScheduleConfig, now = iso()) {
  const current = await getRotation(db, uid);
  const rotation = await rotationFor(db, uid, config, current, now);
  return checkedRotationPreview(rotation, (await calendar(db, rotation, now)).preview, current?.revision ?? null);
}

export function saveRotation(
  db: Database, actor: Actor, uid: string, config: ScheduleConfig, expectedRevision: string | null, confirmation: string, now = iso(),
) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const current = await getRotation(tx, uid);
    if ((current?.revision ?? null) !== expectedRevision) throw conflict('Lịch lặp đã thay đổi. Hãy mở lại để xem bản mới.');
    const rotation = await rotationFor(tx, uid, config, current, now);
    const plan = await calendar(tx, rotation, now);
    const preview = await checkedRotationPreview(rotation, plan.preview, expectedRevision);
    if (preview.confirmation !== confirmation) {
      throw new AppError(409, 'SCHEDULE_PREVIEW_CHANGED', 'Lịch đã thay đổi. Hãy kiểm tra bản xem trước mới rồi xác nhận lại.');
    }
    applyPlan(tx, plan);
    tx.set(rotationPath(uid), rotation);
    audit(tx, actor.user.id, config.mode === 'fixed' ? 'shift.fixed_schedule_saved' : 'shift.rotation_saved', uid,
      config.startDate + ' · ' + plan.preview.through + ' · ' + plan.save.length + ' cập nhật · ' + plan.remove.length + ' gỡ', now);
    return { rotation, preview };
  });
}

export async function runRotations(db: Database, now = iso(), sequential = false) {
  const today = workDate(now);
  const due = await db.query<ShiftRotation>(collection, {
    filters: [{ field: 'nextRunOn', op: 'LESS_THAN_OR_EQUAL', value: today }],
    order: { field: 'nextRunOn' }, limit: 4,
  });
  const extend = ({ userId }: ShiftRotation) => db.transaction(async tx => {
    const current = await getRotation(tx, userId);
    if (!current?.nextRunOn || current.nextRunOn > today) return;
    const user = await tx.get<User>('users/' + userId);
    const active = user?.role === 'employee' && user.enabled && !user.deletedAt && !user.deletionRequestedAt;
    if (active && (!usesFlexibleBreak(current) || await flexibleBreakEnabled(tx))) {
      const plan = await calendar(tx, current, now);
      applyPlan(tx, plan);
      if (plan.save.length || plan.remove.length) {
        const action = current.config.mode === 'fixed' ? 'shift.fixed_schedule_generated' : 'shift.rotation_generated';
        audit(tx, 'system', action, userId, plan.preview.through, now);
      }
    }
    // Disabled employees are checked again after their account is re-enabled.
    tx.set(rotationPath(userId), { ...current, nextRunOn: user?.deletedAt || !user ? undefined : nextRun(current.config, today) });
  });
  if (sequential) {
    let failed = false;
    for (const rotation of due) {
      try { await extend(rotation); }
      catch { failed = true; }
    }
    if (failed) throw new Error('One or more shift rotations could not be extended.');
    return;
  }
  const results = await Promise.allSettled(due.map(extend));
  if (results.some(result => result.status === 'rejected')) throw new Error('One or more shift rotations could not be extended.');
}
