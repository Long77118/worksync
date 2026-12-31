import type { z } from 'zod';
import type {
  AdminSnapshot, Assignment, Attendance, AttendanceRequest, Audit, DeviceRequest, LeaveRequest, MonthlyTimesheet, Network, NetworkIpPreview, NetworkPageData, Settings, Shift, User,
} from '../../../packages/types';
import { applyDailyPolicies, defaultAttendancePolicy, samePolicy } from '../../../packages/shared/attendance-policy';
import { employeeAuthEmail } from '../../../packages/shared/accounts';
import { needsAdditionalRange, replacementNetworkCidr } from '../../../packages/shared/network';
import { adjustmentIsCurrent, checkoutRequestIsCurrent, assignmentFor, assignmentKey, assignmentOnDate, assignmentSlots, calculate, dayOffset, flexSlot, instant, matchesAttendanceTimes, monthDates, overlapsAssignment, requestedTimesFit } from '../../../packages/shared/attendance';
import type { adminAdjustmentForm, assignmentForm, attendanceDeleteForm, decisionForm, employeeForm, employeeUpdate, networkForm, networkIpUpdate, rescheduleForm, settingsForm, shiftForm } from '../../../packages/validation';
import { saveAttendance, audit, currentActor, dated, datedWork, defaultSettings, flexibleBreakEnabled, requireSeparateWorkedTime, settingsPath } from './records';
import { changeAccount, createAccount, lookupAccount, type Actor } from './identity';
import { deviceRequestPath, deviceView, retire } from './device';
import { matchNetwork, NETWORK_PATH, networkPolicy, normalizeCidr } from './network';
import { digest } from './crypto';
import { AppError, conflict, iso, must } from './http';
import type { Device, Env } from './models';
import { eq, lt, type Database, type Transaction, type Query } from './store';
import { requireWorkingDay } from './approved-leave';
import { markManualRotationChange } from './rotations';
import { leaveCollection } from './leave';

const userPath = (uid: string) => 'users/' + uid;
const shiftPath = (id: string) => 'shifts/' + id;
const assignmentPath = (id: string) => 'shiftAssignments/' + id;
const requestPath = (id: string) => 'attendanceRequests/' + id;
const devicePath = (id: string) => 'devices/' + id;
const publicUser = ({ id, name, email, phone, role, enabled, team, jobTitle, createdAt, deletionRequestedAt, deletedAt }: User): User =>
  ({ id, name, email: deletedAt ? undefined : email, phone: deletedAt ? undefined : phone, role, enabled, team, jobTitle, createdAt, deletionRequestedAt, deletedAt });

const networkHistoryFor = (db: Database, action: string) =>
  db.query<Audit>('auditLogs', { filters: [eq('action', action)], order: { field: 'at', descending: true }, limit: 100 });

async function networkHistory(db: Database) {
  const [updates, deletions] = await Promise.all([networkHistoryFor(db, 'network.updated'), networkHistoryFor(db, 'network.deleted')]);
  return [...updates, ...deletions].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100);
}

export async function networkPage(db: Database, sourceIp: string | null, policy = networkPolicy(db)): Promise<NetworkPageData> {
  const [networks, history] = await Promise.all([policy, networkHistory(db)]);
  const ids = [...new Set(history.map(row => row.actor))];
  const users = ids.length ? await db.getMany<User>(ids.map(userPath)) : [];
  return { networks, sourceIp, networkHistory: history, actors: users.flatMap(user => user ? [{ id: user.id, name: user.name }] : []) };
}

export async function snapshot(db: Database, range: { from: string; to: string }, sourceIp: string | null): Promise<AdminSnapshot> {
  const generatedAt = iso();
  const [users, work, recentDevices, recentDeviceRequests, recentAttendanceRequests, audits, networks, shifts, settings,
    activeDevices, pendingDevices, pendingDeviceRequests, pendingAttendanceRequests, history,
    pendingLeaveRequests, recentLeaveRequests] = await Promise.all([
    db.query<User>('users'), datedWork(db, range, undefined, generatedAt),
    db.query<Device>('devices', { order: { field: 'createdAt', descending: true }, limit: 350 }),
    db.query<DeviceRequest>('deviceRequests', { order: { field: 'createdAt', descending: true }, limit: 250 }),
    db.query<AttendanceRequest>('attendanceRequests', { order: { field: 'createdAt', descending: true }, limit: 250 }),
    db.query<Audit>('auditLogs', { order: { field: 'at', descending: true }, limit: 200 }),
    networkPolicy(db), db.query<Shift>('shifts'), db.get<Settings>(settingsPath),
    db.query<Device>('devices', { filters: [eq('state', 'active')] }),
    db.query<Device>('devices', { filters: [eq('state', 'pending')] }),
    db.query<DeviceRequest>('deviceRequests', { filters: [eq('status', 'pending')] }),
    db.query<AttendanceRequest>('attendanceRequests', { filters: [eq('status', 'pending')] }),
    networkHistory(db),
    db.query<LeaveRequest>(leaveCollection, { filters: [eq('status', 'pending')] }),
    db.query<LeaveRequest>(leaveCollection, { order: { field: 'createdAt', descending: true }, limit: 100 }),
  ]);
  const unique = <T extends { id: string }>(...groups: T[][]) => [...new Map(groups.flat().map(row => [row.id, row])).values()];
  return {
    staff: users.filter(u => u.role === 'employee').map(publicUser), attendance: work.records, assignments: work.assignments,
    devices: unique(pendingDevices, activeDevices, recentDevices).map(deviceView),
    deviceRequests: unique(pendingDeviceRequests, recentDeviceRequests),
    attendanceRequests: unique(pendingAttendanceRequests, recentAttendanceRequests),
    leaveRequests: unique(pendingLeaveRequests, recentLeaveRequests),
    audits, networks, shifts, settings: settings ?? defaultSettings, sourceIp,
    networkHistory: history, generatedAt,
  };
}
export async function monthlyTimesheet(db: Database, month: string): Promise<MonthlyTimesheet> {
  const range = monthDates(month);
  const generatedAt = iso();
  const [users, work, requests, leaves] = await Promise.all([
    db.query<User>('users', { filters: [eq('role', 'employee')] }), datedWork(db, range, undefined, generatedAt),
    dated<AttendanceRequest>(db, 'attendanceRequests', range), dated<LeaveRequest>(db, leaveCollection, range),
  ]);
  return {
    month, generatedAt, ...work,
    staff: users.map(({ id, name, team, jobTitle, createdAt, deletedAt }) => ({ id, name, team, jobTitle, createdAt, deletedAt })),
    pendingAdjustments: requests.filter(row => row.status === 'pending').map(({ id, userId, date }) => ({ id, userId, date })),
    approvedLeave: leaves.filter(row => row.status === 'approved').map(({ userId, date }) => ({ userId, date })),
  };
}
export function securityHistory(db: Database, range: { from: string; to: string }) {
  const options: Query = {
    filters: [{ field: 'at', op: 'GREATER_THAN_OR_EQUAL', value: instant(range.from, '00:00') },
      lt('at', instant(dayOffset(range.to, 1), '00:00'))],
    order: { field: 'at', descending: true }, limit: 1000,
  };
  return db.query<Audit>('auditLogs', options);
}
export async function addEmployee(env: Env, db: Database, actor: Actor, input: z.infer<typeof employeeForm>) {
  const loginEmail = await employeeAuthEmail(input.phone);
  const id = 'ws_phone_' + (await digest(input.phone)).slice(0, 40);
  const user = await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const old = await tx.get<User>(userPath(id));
    if (old && (!old.provisioning || old.role !== 'employee' || old.phone !== input.phone)) {
      throw conflict('Số điện thoại đã có trong WorkSync.');
    }
    if (old) return old;
    const row: User = { id, name: input.name, team: input.team, jobTitle: input.jobTitle, phone: input.phone,
      enabled: false, role: 'employee', provisioning: true, createdAt: iso() };
    tx.set(userPath(id), row, true);
    audit(tx, actor.user.id, 'employee.provisioning', id);
    return row;
  });
  const existingAccount = await lookupAccount(env, id);
  if (existingAccount && existingAccount.email !== loginEmail) throw conflict('Không thể liên kết tài khoản Firebase này.');
  if (!existingAccount) {
    try {
      await createAccount(env, user, loginEmail, input.password);
    } catch (error) {
      const existing = await lookupAccount(env, id);
      if (!existing || existing.email !== loginEmail) {
        if (error instanceof AppError && error.status === 409) {
          await db.transaction(async tx => {
            const staged = await tx.get<User>(userPath(id));
            if (staged?.provisioning) tx.delete(userPath(id));
          });
        }
        throw error;
      }
    }
  }
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const staged = must(await tx.get<User>(userPath(id)));
    if (!staged.provisioning) return publicUser(staged);
    const ready = { ...staged, provisioning: false, enabled: true };
    tx.set(userPath(id), ready);
    audit(tx, actor.user.id, 'employee.created', id);
    return publicUser(ready);
  });
}

type EmployeeState = User & { pendingEnabled?: boolean; accountOp?: string };
export async function updateEmployee(env: Env, db: Database, actor: Actor, uid: string, input: z.infer<typeof employeeUpdate>) {
  const staged = await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const row = must(await tx.get<EmployeeState>(userPath(uid)));
    if (row.role !== 'employee' || row.provisioning || row.deletionRequestedAt || row.deletedAt) {
      throw conflict('Không thể chỉnh sửa tài khoản này tại đây.');
    }
    if (row.accountOp && row.pendingEnabled !== input.enabled) throw conflict('Cần hoàn tất thay đổi trạng thái đang chờ trước.');
    if (row.accountOp) return row;
    const changed = row.enabled !== input.enabled;
    const next = { ...row, name: input.name, team: input.team, jobTitle: input.jobTitle ?? row.jobTitle,
      enabled: changed ? false : row.enabled, pendingEnabled: changed ? input.enabled : undefined,
      accountOp: changed ? crypto.randomUUID() : undefined,
      validAfter: changed && !input.enabled ? Math.floor(Date.now() / 1000) + 1 : row.validAfter,
    };
    tx.set(userPath(uid), next);
    audit(tx, actor.user.id, changed ? 'employee.status_started' : 'employee.updated', uid);
    return next;
  });
  if (!staged.accountOp) return publicUser(staged);
  try {
    await changeAccount(env, uid, !input.enabled, !input.enabled ? staged.validAfter : undefined);
  } catch {
    throw new AppError(503, 'ACCOUNT_SYNC', 'Chưa đồng bộ được trạng thái với Firebase. Lưu lại cùng trạng thái để thử lại.');
  }
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const latest = must(await tx.get<EmployeeState>(userPath(uid)));
    if (latest.accountOp !== staged.accountOp) return publicUser(latest);
    const next = { ...latest, name: input.name, team: input.team, jobTitle: input.jobTitle ?? latest.jobTitle,
      enabled: input.enabled, pendingEnabled: undefined, accountOp: undefined };
    tx.set(userPath(uid), next);
    audit(tx, actor.user.id, input.enabled ? 'employee.enabled' : 'employee.disabled', uid);
    return publicUser(next);
  });
}

export async function removeEmployee(env: Env, db: Database, actor: Actor, uid: string) {
  const staged = await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const user = must(await tx.get<EmployeeState>(userPath(uid)), 'Không tìm thấy nhân viên.');
    if (user.role !== 'employee' || user.provisioning) throw conflict('Không thể xóa tài khoản này tại đây.');
    if (user.deletedAt || user.deletionRequestedAt) return user;
    if (user.accountOp) throw conflict('Cần hoàn tất thay đổi trạng thái đang chờ trước.');
    const at = iso();
    const next = { ...user, enabled: false, deletionRequestedAt: at,
      validAfter: Math.max(user.validAfter ?? 0, Math.floor(Date.parse(at) / 1000) + 1) };
    tx.set(userPath(uid), next);
    audit(tx, actor.user.id, 'employee.deletion_started', uid, '', at);
    return next;
  });
  if (staged.deletedAt) return { ok: true };
  try {
    if (await lookupAccount(env, uid)) await changeAccount(env, uid, true, staged.validAfter);
  } catch {
    throw new AppError(503, 'ACCOUNT_SYNC', 'Chưa đồng bộ được trạng thái với Firebase. Thử xóa lại để hoàn tất.');
  }
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const user = must(await tx.get<EmployeeState>(userPath(uid)), 'Không tìm thấy nhân viên.');
    if (user.deletedAt) return { ok: true };
    const [active, pending, request] = await Promise.all([
      user.activeDeviceId ? tx.get<Device>(devicePath(user.activeDeviceId)) : null,
      user.pendingDeviceId ? tx.get<Device>(devicePath(user.pendingDeviceId)) : null,
      user.pendingDeviceId ? tx.get<DeviceRequest>(deviceRequestPath(user.pendingDeviceId)) : null,
    ]);
    const at = iso();
    const reason = 'Đã xóa tài khoản nhân viên.';
    if (active?.userId === uid && active.state === 'active') {
      await retire(tx, active, 'revoked', at);
      audit(tx, actor.user.id, 'device.revoked', active.id, reason, at);
    }
    if (pending?.userId === uid && pending.state === 'pending') {
      await retire(tx, pending, 'rejected', at);
      audit(tx, actor.user.id, 'device.rejected', pending.id, reason, at);
    }
    if (request?.userId === uid && request.status === 'pending') {
      tx.set(deviceRequestPath(request.id), { ...request, status: 'rejected', decidedAt: at, decisionReason: reason });
    }
    tx.set(userPath(uid), {
      ...user, activeDeviceId: undefined, pendingDeviceId: undefined, deletionRequestedAt: undefined, deletedAt: at,
    });
    audit(tx, actor.user.id, 'employee.deleted', uid, '', at);
    return { ok: true };
  });
}

export async function reviewDevice(db: Database, actor: Actor, id: string, input: z.infer<typeof decisionForm>) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const request = must(await tx.get<DeviceRequest>(deviceRequestPath(id)));
    const target = must(await tx.get<Device>(devicePath(request.deviceId)));
    const employee = must(await tx.get<User>(userPath(request.userId)));
    if (request.status !== 'pending' || target.state !== 'pending' || employee.pendingDeviceId !== target.id) throw conflict('Yêu cầu đã được xử lý.');
    if (input.approve && !employee.enabled) throw conflict('Cần bật tài khoản nhân viên trước khi duyệt thiết bị.');
    const previous = employee.activeDeviceId ? await tx.get<Device>(devicePath(employee.activeDeviceId)) : null;
    const now = iso();
    const decision = { ...request, status: input.approve ? 'approved' : 'rejected', decidedAt: now, decisionReason: input.reason };
    if (input.approve) {
      if (previous?.state === 'active') {
        await retire(tx, previous, 'revoked', now);
        audit(tx, actor.user.id, 'device.replaced', previous.id, target.id);
      }
      tx.set(devicePath(target.id), { ...target, state: 'active' });
    } else await retire(tx, target, 'rejected', now);
    tx.set(userPath(employee.id), { ...employee, activeDeviceId: input.approve ? target.id : employee.activeDeviceId, pendingDeviceId: undefined });
    tx.set(deviceRequestPath(id), decision);
    audit(tx, actor.user.id, input.approve ? 'device.approved' : 'device.rejected', id, input.reason);
    return decision;
  });
}
export async function revokeDevice(db: Database, actor: Actor, id: string, reason: string) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const device = must(await tx.get<Device>(devicePath(id)));
    const employee = must(await tx.get<User>(userPath(device.userId)));
    if (device.state !== 'active' || employee.activeDeviceId !== id) throw conflict('Thiết bị này không còn hoạt động.');
    await retire(tx, device, 'revoked', iso());
    tx.set(userPath(employee.id), { ...employee, activeDeviceId: undefined });
    audit(tx, actor.user.id, 'device.revoked', id, reason);
    return { ok: true };
  });
}

function checkNetworkVersion(previous: Network, expectedUpdatedAt: string) {
  if (previous.updatedAt !== expectedUpdatedAt) {
    throw conflict('Mạng này vừa được chỉnh sửa. Hãy đóng hộp thoại và mở lại để kiểm tra cấu hình mới.');
  }
}

function writeNetwork(tx: Transaction, actor: Actor, networks: Network[], row: Omit<Network, 'updatedAt'>, previous?: Network) {
  if (row.enabled && networks.some(n => n.id !== row.id && n.cidr === row.cidr && n.enabled)) {
    throw conflict('Mạng này đã có trong danh sách được phép.');
  }
  const updatedAt = new Date(Math.max(Date.now(), (Date.parse(previous?.updatedAt ?? '') || 0) + 1)).toISOString();
  const updated = { ...row, updatedAt };
  const next = previous ? networks.map(n => n.id === row.id ? updated : n) : [...networks, updated];
  tx.set(NETWORK_PATH, { networks: next });
  const label = (n: Network) => n.name + ' ' + n.cidr + ' ' + (n.enabled ? 'bật' : 'tắt');
  audit(tx, actor.user.id, 'network.updated', row.id, previous ? label(previous) + ' → ' + label(updated) : label(updated));
  return updated;
}

function currentCidrFor(network: Network, source: string | null) {
  const cidr = source && replacementNetworkCidr(source, network.cidr);
  if (!cidr) throw new AppError(400, 'NETWORK_SOURCE', 'Không nhận được IP từ Cloudflare. Hãy kiểm tra lại kết nối.');
  return cidr;
}

export async function previewNetworkIp(db: Database, id: string, source: string | null): Promise<NetworkIpPreview> {
  const network = must((await networkPolicy(db)).find(n => n.id === id), 'Không tìm thấy mạng làm việc.');
  return { network, cidr: currentCidrFor(network, source) };
}

export function updateNetworkIp(db: Database, actor: Actor, id: string, input: z.infer<typeof networkIpUpdate>, source: string | null) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const networks = await networkPolicy(tx);
    const previous = must(networks.find(n => n.id === id), 'Không tìm thấy mạng làm việc.');
    checkNetworkVersion(previous, input.expectedUpdatedAt);
    const cidr = currentCidrFor(previous, source);
    if (cidr !== input.expectedCidr) {
      throw conflict('Kết nối đã đổi sang dải IP khác. Hãy đóng hộp thoại và kiểm tra lại IP trước khi cập nhật.');
    }
    const add = needsAdditionalRange(previous.cidr, cidr);
    if (add !== Boolean(input.add)) throw conflict('Hãy kiểm tra lại IP và thêm riêng nếu cần để giữ nguyên dải đang dùng.');
    if (add) {
      if (networks.length >= 100) throw conflict('Đã đạt giới hạn 100 mạng làm việc.');
      const network = writeNetwork(tx, actor, networks, { id: crypto.randomUUID(), name: previous.name, enabled: previous.enabled, cidr });
      return { network, changed: true };
    }
    if (cidr === previous.cidr) return { network: previous, changed: false };
    const network = writeNetwork(tx, actor, networks, { ...previous, cidr }, previous);
    return { network, changed: true };
  });
}

export async function saveNetwork(db: Database, actor: Actor, input: z.infer<typeof networkForm>, source: string | null, existingId?: string) {
  const id = existingId ?? crypto.randomUUID();
  const cidr = input.cidr
    ? normalizeCidr(input.cidr)
    : normalizeCidr(must(source, 'Không nhận được IP từ Cloudflare.'), 64);
  if (input.expectedCidr && input.expectedCidr !== cidr) {
    throw conflict('Kết nối đã đổi sang dải IP khác. Hãy đóng hộp thoại và kiểm tra lại kết nối trước khi đăng ký.');
  }
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const networks = await networkPolicy(tx);
    const previous = networks.find(n => n.id === id);
    if (existingId) must(previous, 'Không tìm thấy mạng làm việc.');
    if (previous && input.expectedUpdatedAt) checkNetworkVersion(previous, input.expectedUpdatedAt);
    if (!previous && networks.length >= 100) throw conflict('Đã đạt giới hạn 100 mạng làm việc.');
    const network = writeNetwork(tx, actor, networks, { id, name: input.name, cidr, enabled: input.enabled }, previous);
    return { network, currentNetwork: matchNetwork(source, [network]) };
  });
}
export function removeNetwork(db: Database, actor: Actor, id: string) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const networks = await networkPolicy(tx);
    const network = must(networks.find(n => n.id === id), 'Không tìm thấy mạng làm việc.');
    tx.set(NETWORK_PATH, { networks: networks.filter(n => n.id !== id) });
    audit(tx, actor.user.id, 'network.deleted', id, 'Đã xóa ' + network.name + ' (' + network.cidr + ').');
    return { ok: true };
  });
}
export function saveShift(db: Database, actor: Actor, input: z.infer<typeof shiftForm>, existingId?: string) {
  const id = existingId ?? crypto.randomUUID();
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    if (existingId) must(await tx.get<Shift>(shiftPath(id)), 'Không tìm thấy mẫu ca.');
    if (input.flex && !await flexibleBreakEnabled(tx)) throw conflict('Hãy bật phân ca linh hoạt trong Cài đặt.');
    const row = { ...input, id };
    tx.set(shiftPath(id), row, !existingId);
    audit(tx, actor.user.id, 'shift.saved', id, input.name);
    return row;
  });
}
export function removeShift(db: Database, actor: Actor, id: string) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const shift = must(await tx.get<Shift>(shiftPath(id)), 'Không tìm thấy mẫu ca.');
    tx.delete(shiftPath(id));
    audit(tx, actor.user.id, 'shift.deleted', id, shift.name);
    return { ok: true };
  });
}
const nearbyAssignments = (userId: string, date: string) => [-1, 0, 1].flatMap(offset =>
  assignmentSlots.map(slot => assignmentPath(assignmentKey(userId, dayOffset(date, offset), slot))));
export function assignShift(db: Database, actor: Actor, input: z.infer<typeof assignmentForm>) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    await requireWorkingDay(tx, input.userId, input.date);
    const key = assignmentKey(input.userId, input.date, input.slot);
    const [user, shift, schedule, row, request] = await Promise.all([
      tx.get<User>(userPath(input.userId)), tx.get<Shift>(shiftPath(input.shiftId)),
      tx.getMany<Assignment>(nearbyAssignments(input.userId, input.date)), tx.get<Attendance>('attendance/' + key),
      tx.get<AttendanceRequest>(requestPath(key)),
    ]);
    if (user?.role !== 'employee' || !user.enabled) throw conflict('Chỉ phân ca cho nhân viên đang hoạt động.');
    const template = must(shift);
    const requiredSlot = flexSlot(template);
    if (requiredSlot && input.slot !== requiredSlot) throw conflict('Mẫu ca này chỉ dùng cho ca ' + requiredSlot + '.');
    if (requiredSlot && !await flexibleBreakEnabled(tx)) throw conflict('Phân ca linh hoạt đang tạm tắt.');
    const assignment = assignmentFor(template, input.userId, input.date, input.slot);
    if (row) throw conflict('Ca đã có bản ghi chấm công.');
    const existing = schedule.find(other => other?.id === key);
    if (existing && input.createOnly) throw conflict('Thứ tự ca này đã có lịch. Chọn ca khác hoặc sửa lịch đã phân.');
    if (request?.status === 'pending') throw conflict('Hãy xử lý yêu cầu điều chỉnh đang chờ trước khi thay đổi ca.');
    if (schedule.some(other => other && overlapsAssignment(assignment, other))) throw conflict('Ca làm bị trùng thời gian.');
    tx.set(assignmentPath(key), assignment, !existing);
    markManualRotationChange(tx, existing);
    audit(tx, actor.user.id, existing ? 'shift.reassigned' : 'shift.assigned', assignment.id, assignment.name);
    return assignment;
  });
}
export function rescheduleAssignment(db: Database, actor: Actor, key: string, input: z.infer<typeof rescheduleForm>) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const source = must(await tx.get<Assignment>(assignmentPath(key)), 'Không tìm thấy ca đã phân.');
    if (!adjustmentIsCurrent(input.expected, source, null)) throw conflict('Ca đã thay đổi. Hãy tải lại rồi thao tác lại.');
    if (input.date === source.date) throw conflict('Hãy chọn ngày khác với ngày đang phân ca.');
    if (source.flex && !await flexibleBreakEnabled(tx)) throw conflict('Phân ca linh hoạt đang tạm tắt.');
    await requireWorkingDay(tx, source.userId, input.date);
    const destinationKeys = assignmentSlots.map(slot => assignmentKey(source.userId, input.date, slot));
    const [user, schedule, times, requests] = await Promise.all([
      tx.get<User>(userPath(source.userId)),
      tx.getMany<Assignment>(nearbyAssignments(source.userId, input.date)),
      tx.getMany<Attendance>([key, ...destinationKeys].map(id => 'attendance/' + id)),
      tx.getMany<AttendanceRequest>([key, ...destinationKeys].map(requestPath)),
    ]);
    if (user?.role !== 'employee' || !user.enabled) throw conflict('Chỉ đổi ngày ca cho nhân viên đang hoạt động.');
    if (times[0]) throw conflict('Ca đã có bản ghi chấm công.');
    if (requests[0]?.status === 'pending') throw conflict('Hãy xử lý yêu cầu điều chỉnh đang chờ trước khi đổi ngày.');
    const occupied = new Set(schedule.flatMap(row => row ? [row.id] : []));
    destinationKeys.forEach((id, index) => {
      if (times[index + 1] || requests[index + 1]?.status === 'pending') occupied.add(id);
    });
    const moved = assignmentOnDate(source, input.date, occupied);
    if (!moved) throw conflict('Ngày mới đã hết chỗ cho ca này.');
    if (schedule.some(row => row && row.id !== source.id && overlapsAssignment(moved, row))) {
      throw conflict('Khung giờ bị trùng với ca khác ở ngày mới.');
    }
    tx.set(assignmentPath(moved.id), moved, true);
    tx.delete(assignmentPath(key));
    markManualRotationChange(tx, source);
    audit(tx, actor.user.id, 'shift.rescheduled', moved.id, source.name + ' · ' + source.date + ' → ' + moved.date);
    return moved;
  });
}
export function removeAssignment(db: Database, actor: Actor, key: string) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const assignment = must(await tx.get<Assignment>(assignmentPath(key)));
    if (await tx.get<Attendance>('attendance/' + key)) throw conflict('Ca đã có bản ghi chấm công.');
    if ((await tx.get<AttendanceRequest>(requestPath(key)))?.status === 'pending') {
      throw conflict('Hãy xử lý yêu cầu điều chỉnh đang chờ trước khi xóa ca.');
    }
    tx.delete('shiftAssignments/' + key);
    markManualRotationChange(tx, assignment);
    audit(tx, actor.user.id, 'shift.unassigned', key);
    return { ok: true };
  });
}

async function adjusted(tx: Transaction, uid: string, assignmentId: string, input: Pick<Attendance, 'checkIn' | 'checkOut'>, request?: AttendanceRequest) {
  const [assignment, prior] = await Promise.all([
    tx.get<Assignment>(assignmentPath(assignmentId)), tx.get<Attendance>('attendance/' + assignmentId),
  ]);
  if (!assignment || assignment.userId !== uid) throw new AppError(404, 'NOT_FOUND', 'Không tìm thấy ca được phân cho nhân viên này.');
  await requireWorkingDay(tx, uid, assignment.date);
  if (request && !checkoutRequestIsCurrent(request, assignment, prior)) {
    throw conflict('Bảng công đã thay đổi hoặc yêu cầu cũ thiếu dữ liệu đối chiếu. Hãy xem bảng công trước khi từ chối hoặc ghi điều chỉnh mới.');
  }
  const now = iso();
  if (!requestedTimesFit(assignment, input.checkIn, input.checkOut, now)) throw conflict('Giờ điều chỉnh nằm ngoài ca hoặc ở tương lai.');
  const existing = prior ? [prior] : await tx.getMany<Attendance>(assignmentSlots.map(slot =>
    'attendance/' + assignmentKey(uid, assignment.date, slot)));
  const settings = existing.some(Boolean) ? null : await tx.get<Settings>(settingsPath);
  const [shift] = applyDailyPolicies([assignment], existing.filter((r): r is Attendance => !!r), settings?.attendancePolicy);
  const row = calculate(shift, input.checkIn, input.checkOut, true);
  await requireSeparateWorkedTime(tx, row, now);
  return { row, prior };
}
export function directAdjust(db: Database, actor: Actor, uid: string, input: z.infer<typeof adminAdjustmentForm>) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const { row, prior } = await adjusted(tx, uid, input.assignmentId, input);
    if (!matchesAttendanceTimes(prior, input.expected)) throw conflict('Giờ chấm công đã thay đổi. Hãy tải lại và kiểm tra trước khi lưu.');
    saveAttendance(tx, row);
    adjustmentAudit(tx, actor.user.id, row, prior, input.reason);
    return row;
  });
}
const recordedTimes = (record: Attendance | null) => [record?.checkIn ?? '—', record?.checkOut ?? '—'].join(' / ');
function adjustmentAudit(tx: Transaction, actor: string, row: Attendance, prior: Attendance | null, reason: string) {
  audit(tx, actor, 'attendance.adjusted', row.id, reason + ' | ' + recordedTimes(prior) + ' → ' + recordedTimes(row));
}
export function removeAttendance(db: Database, actor: Actor, id: string, input: z.infer<typeof attendanceDeleteForm>) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const [record, request] = await Promise.all([
      tx.get<Attendance>('attendance/' + id), tx.get<AttendanceRequest>(requestPath(id)),
    ]);
    const row = must(record, 'Không tìm thấy bản ghi chấm công.');
    if (!matchesAttendanceTimes(row, input.expected)) throw conflict('Giờ chấm công đã thay đổi. Hãy tải lại và kiểm tra trước khi xóa.');
    const now = iso();
    if (request?.status === 'pending') {
      const decisionReason = 'Bản ghi chấm công của ca đã được xóa.';
      tx.set(requestPath(id), { ...request, status: 'rejected', decidedAt: now, decisionReason });
      audit(tx, actor.user.id, 'attendance.request_rejected', id, decisionReason, now);
    }
    tx.delete('attendance/' + id);
    if (row.flex?.action === 'out') tx.delete('notificationBreaks/' + id);
    audit(tx, actor.user.id, 'attendance.deleted', id, input.reason + ' | ' + recordedTimes(row), now);
    return { ok: true };
  });
}
export function reviewAdjustment(db: Database, actor: Actor, id: string, input: z.infer<typeof decisionForm>) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const request = must(await tx.get<AttendanceRequest>(requestPath(id)));
    if (request.status !== 'pending') throw conflict('Yêu cầu đã được xử lý.');
    if (input.approve) {
      const { row, prior } = await adjusted(tx, request.userId, request.id, request, request);
      saveAttendance(tx, row);
      adjustmentAudit(tx, actor.user.id, row, prior, input.reason);
    }
    const result = { ...request, status: input.approve ? 'approved' : 'rejected', decidedAt: iso(), decisionReason: input.reason };
    tx.set(requestPath(id), result);
    audit(tx, actor.user.id, 'attendance.request_' + result.status, id, input.reason);
    return result;
  });
}
export function saveSettings(db: Database, actor: Actor, input: z.infer<typeof settingsForm>) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const prior = await tx.get<Settings>(settingsPath);
    const settings: Partial<Settings> = 'attendancePolicy' in input ? { attendancePolicy: input.attendancePolicy } : input;
    if ('expectedPolicy' in input && !samePolicy(prior?.attendancePolicy ?? defaultAttendancePolicy, input.expectedPolicy)) {
      throw conflict('Chính sách đã thay đổi. Hãy tải lại trước khi lưu.');
    }
    const updated = { ...(prior ?? defaultSettings), ...settings };
    tx.set(settingsPath, updated);
    audit(tx, actor.user.id, 'settings.updated', 'main', settings.attendancePolicy ? JSON.stringify(settings.attendancePolicy) : '');
    if (settings.flexibleBreakEnabled !== undefined && settings.flexibleBreakEnabled !== Boolean(prior?.flexibleBreakEnabled)) {
      audit(tx, actor.user.id, settings.flexibleBreakEnabled ? 'shift.flex_enabled' : 'shift.flex_paused', 'main');
    }
    return updated;
  });
}


