import {
  adjustmentBaseVersion, adjustmentIsCurrent, checkoutRequestIsCurrent, openFirstShift, validForgotCheckout, assignmentFor, assignmentKey, assignmentOnDate, assignmentStartsAt, calculate, employeeWork, dayOffset, flexSlot, instant, matchesAttendanceTimes, missedCheckouts, overlapsAssignment,
  monthDates, recordsWithMissingOut, requestedTimesFit, workedOverlap, workDate, workDates,
} from '../../../packages/shared/attendance';
import { applyDailyPolicies, defaultAttendancePolicy, samePolicy } from '../../../packages/shared/attendance-policy';
import { canonicalCidr, matchNetwork, needsAdditionalRange, replacementNetworkCidr } from '../../../packages/shared/network';
import { checkedRotationPreview, legacyRotationIssue, lockedRotationIssue, manualRotationIssue, overlappingRotationPhase, planRotation, rotationHorizon, scheduleActiveOn, scheduleShiftIds, slotOverrideKey, usesFlexibleBreak, validFlexibleBreakSchedule } from '../../../packages/shared/rotations';
import type {
  AdminSnapshot, Assignment, Attendance, AttendanceRequest, Audit, DeviceRequest, DeviceView, LeaveRequest, MonthlyTimesheet, Network, NetworkPageData, Role, ScheduleConfig, Session, Shift, ShiftRotation, User,
} from '../../../packages/types';
import { employeeAdjustmentForm, adminAdjustmentForm, assignmentForm, attendanceDeleteForm, employeeForm, employeePasswordReset, employeeUpdate, leaveDecisionForm, leaveForm, networkForm, networkIpUpdate, rescheduleForm, rotationSaveForm, scheduleConfig, settingsForm, shiftForm } from '../../../packages/validation';
import type { Call, Client } from './client';
import { UIError } from './client';
import { demoNotifications } from './notification-demo';

const boot = Date.now();
const demoDate = '2026-11-27';
const initialNow = Date.parse(instant(demoDate, '10:24'));
const now = () => new Date(initialNow + Date.now() - boot).toISOString();
const createId = () => crypto.randomUUID();
const samplePhone = (index: number) => '+1202555' + String(101 + index).padStart(4, '0');
const admin: User = { id: 'demo-admin', name: 'Trần Minh', email: 'admin@example.test', team: 'Vận hành', role: 'admin', enabled: true, createdAt: now() };
const people = [
  ['Nguyễn Hà Linh', 'Vận hành', 'Trưởng ca'], ['Lê Anh Tuấn', 'Bán hàng', 'Thu ngân'], ['Phạm Thảo Vy', 'Kho vận', 'Quản lý kho'], ['Trần Hoàng Nam', 'Bán hàng'],
  ['Vũ Ngọc Mai', 'Vận hành'], ['Đặng Hữu Phúc', 'Kho vận'], ['Ngô Lan Anh', 'Bán hàng'], ['Đỗ Quốc Bảo', 'Vận hành'],
  ['Hồ Bảo Ngọc', 'Vận hành'], ['Bùi Minh Quân', 'Kho vận'], ['Phan Thùy Dương', 'Bán hàng'], ['Lý Đức Anh', 'Kho vận'],
  ['Trịnh Quỳnh Chi', 'Vận hành'], ['Lâm Gia Huy', 'Bán hàng'], ['Võ Khánh An', 'Vận hành'], ['Hoàng Tú Anh', 'Bán hàng'],
  ['Đinh Xuân Trường', 'Kho vận'], ['Mai Thu Trang', 'Vận hành'], ['Đoàn Thanh Tâm', 'Bán hàng'], ['Tạ Bảo Yến', 'Kho vận'],
  ['Nguyễn Minh Khôi', 'Bán hàng'], ['Trần Hương Giang', 'Vận hành'], ['Lê Hoàng Phúc', 'Kho vận'], ['Nguyễn Mai Anh', 'Bán hàng'],
];
const shifts: Shift[] = [
  { id: 'day', name: 'Ca hành chính', start: '08:00', end: '17:00', graceMinutes: 5 },
  { id: 'afternoon', name: 'Ca chiều', start: '13:00', end: '21:00', graceMinutes: 5 },
  { id: 'overnight', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 5 },
  { id: 'morning', name: 'Ca sáng', start: '08:00', end: '12:00', graceMinutes: 5 },
];

function seed(): AdminSnapshot {
  const staff = people.map(([name, team, jobTitle], i): User => ({
    id: 'emp' + (i + 1), name, team, jobTitle, phone: samplePhone(i),
    role: 'employee', enabled: true, createdAt: instant('2026-11-01', '08:00'),
  }));
  const assignments: Assignment[] = [];
  const attendance: Attendance[] = [];
  const counts = [15, 18, 13, 20, 17, 22, 18];
  for (let back = 0; back < 27; back++) {
    const date = dayOffset(demoDate, -back);
    for (let i = 0; i < staff.length; i++) {
      const split = i === 0 && back < 2;
      const assignment = assignmentFor(split ? shifts[3] : shifts[0], staff[i].id, date);
      assignments.push(assignment);
      if (i >= (counts[6 - back] ?? 22)) continue;
      const checkIn = instant(date, i === 0 ? '07:54' : i % 6 === 2 ? '08:14' : '07:' + (42 + i % 17));
      const checkOut = back ? instant(date, split ? '12:00' : i % 6 === 3 ? '16:40' : i % 6 === 4 ? '17:28' : '17:00')
        : (i === 4 ? instant(date, '10:10') : null);
      attendance.push(calculate(assignment, checkIn, checkOut));
      if (split) {
        const afternoon = assignmentFor(shifts[1], staff[i].id, date, 2);
        assignments.push(afternoon);
        if (back) attendance.push(calculate(afternoon, instant(date, '12:55'), instant(date, '21:00')));
      }
    }
  }
  const devices: DeviceView[] = staff.slice(0, 20).map((user, i) => ({
    id: 'dev' + i, userId: user.id, label: i % 2 === 0 ? 'iPhone · Safari' : 'Android · Chrome',
    state: 'active', createdAt: instant('2026-11-11', '09:00'), credentialType: 'multiDevice', backedUp: true, collision: false,
  }));
  const pendingDevices: DeviceView[] = [2, 11].map((i, j) => ({
    id: 'pending' + j, userId: staff[i].id, label: 'Thiết bị cá nhân mới', createdAt: instant(demoDate, '09:15'),
    state: 'pending', credentialType: 'multiDevice', backedUp: true, collision: j === 1,
  }));
  const requestDate = dayOffset(demoDate, -1);
  const requestedShift = assignments.find(row => row.id === assignmentKey(staff[5].id, requestDate))!;
  return {
    staff, assignments, attendance, shifts: [...shifts], devices: [...pendingDevices, ...devices], sourceIp: '203.0.113.24',
    deviceRequests: pendingDevices.map(d => ({ id: d.id, deviceId: d.id, userId: d.userId, reason: 'Đổi sang điện thoại mới.', status: 'pending', createdAt: d.createdAt })),
    leaveRequests: [],
    attendanceRequests: [{
      id: requestedShift.id, userId: requestedShift.userId, date: requestDate, checkIn: instant(requestDate, '08:00'),
      checkOut: instant(requestDate, '17:00'), reason: 'Xin điều chỉnh giờ công.', createdAt: now(), status: 'pending',
      baseVersion: adjustmentBaseVersion(requestedShift, attendance.find(row => row.id === requestedShift.id) ?? null),
    }],
    networks: [{ id: 'net1', name: 'Văn phòng chính', cidr: '203.0.113.24/32', enabled: true, updatedAt: instant('2026-11-23', '09:00') }],
    settings: { workplaceName: 'Văn phòng chính', address: '18 Nguyễn Huệ, TP. Hồ Chí Minh' },
    audits: [
      { id: 'a1', actor: 'emp3', action: 'device.requested', target: 'pending0', at: instant(demoDate, '09:15'), detail: '' },
      { id: 'a2', actor: 'emp3', action: 'attendance.in', target: 'emp3', at: instant(demoDate, '08:14'), detail: '' },
      { id: 'a3', actor: 'emp1', action: 'attendance.in', target: 'emp1', at: instant(demoDate, '07:54'), detail: '' },
    ],
  };
}
type DemoSnapshot = AdminSnapshot & { rotations?: Record<string, ShiftRotation>; rotationOverrides?: string[] };
function restore(): DemoSnapshot {
  try {
    const stored = sessionStorage.getItem('ws:demo:v1');
    if (stored) {
      const data = JSON.parse(stored) as DemoSnapshot;
      data.leaveRequests ??= [];
      data.staff = data.staff.map(user => {
        const old = /^nhanvien(\d+)@example\.test$/.exec(user.email ?? '');
        if (!old || user.phone || user.id !== 'emp' + old[1]) return user;
        return { ...user, email: undefined, phone: samplePhone(Number(old[1]) - 1) };
      });
      data.assignments = data.assignments.map(shift => ({ ...shift, slot: shift.slot ?? 1 }));
      const requests = new Map<string, AttendanceRequest>();
      for (const request of data.attendanceRequests) {
        const id = request.id.includes('~') ? request.id : assignmentKey(request.userId, request.date);
        if (!requests.has(id)) requests.set(id, { ...request, id });
      }
      data.attendanceRequests = [...requests.values()];
      return data;
    }
  } catch { /* Start clean. */ }
  return seed();
}
export function demoClient(): Client {
  const data = restore();
  const notifications = demoNotifications();
  let role: Role = 'admin';
  let signed = true;
  const watchers = new Set<(value: boolean) => void>();
  const emit = () => { for (const cb of watchers) cb(signed); };
  const employee = () => data.staff.find(u => u.enabled && !u.deletedAt) ?? data.staff[0];
  const user = () => role === 'admin' ? admin : employee();
  const save = () => { try { sessionStorage.setItem('ws:demo:v1', JSON.stringify(data)); } catch { /* Keep this tab usable. */ } };
  const addAudit = (action: string, target: string, detail = '') => {
    const row: Audit = { id: createId(), actor: user().id, action, target, detail, at: now() };
    data.audits.unshift(row);
    save();
  };
  const markRotationChange = (row?: Assignment) => {
    if (row) (data.rotationOverrides ??= []).push(slotOverrideKey(row.userId, row.date, row.slot));
  };
  const calendar = (rotation: ShiftRotation, extraLeave?: string, removed?: ReadonlySet<string>) => {
    const uid = rotation.userId;
    const protectedDates = new Map<string, string>();
    const protectedSlots = new Map<string, string>();
    for (const key of data.rotationOverrides ?? []) {
      const [userId, date, slot] = key.split('~');
      if (userId !== uid) continue;
      if (slot) protectedSlots.set(assignmentKey(uid, date, Number(slot.slice(4))), manualRotationIssue);
      else protectedDates.set(date, legacyRotationIssue);
    }
    for (const row of [...data.attendance, ...data.attendanceRequests.filter(request => request.status === 'pending')]) {
      if (row.userId === uid) protectedSlots.set('assignmentId' in row ? row.assignmentId : row.id, lockedRotationIssue);
    }
    const daysOff = data.leaveRequests.filter(row => row.userId === uid && row.status === 'approved').map(row => row.date);
    if (extraLeave) daysOff.push(extraLeave);
    return planRotation(rotation, now(), data.assignments.filter(row => row.userId === uid && !removed?.has(row.id)),
      { dates: protectedDates, slots: protectedSlots, approvedLeave: daysOff });
  };
  const applyCalendar = (plan: ReturnType<typeof calendar> | null, ignored: Iterable<string> = []) => {
    const saved = plan?.save ?? [];
    const replaced = new Set([...ignored, ...(plan?.remove ?? []), ...saved.map(row => row.id)]);
    data.assignments = [...data.assignments.filter(row => !replaced.has(row.id)), ...saved];
  };
  const leaveApproved = (userId: string, date: string) =>
    data.leaveRequests.some(row => row.userId === userId && row.date === date && row.status === 'approved');
  const requireWorkingDay = (userId: string, date: string) => {
    if (leaveApproved(userId, date)) throw new UIError('Ngày này đã được duyệt nghỉ.');
  };
  const rotationCalendar = (uid: string, config: ScheduleConfig) => {
    if (!data.staff.some(user => user.id === uid && user.enabled)) throw new UIError('Chỉ lập lịch cho nhân viên đang hoạt động.');
    const current = data.rotations?.[uid];
    const prior = current?.config;
    if (prior && prior.mode !== config.mode && scheduleActiveOn(prior, workDate(now()))) {
      throw new UIError('Hãy tắt lịch tự động đang áp dụng cho nhân viên này trước khi đổi loại lịch.');
    }
    const shifts = Object.fromEntries(scheduleShiftIds(config).map(id => {
      const old = current && Object.hasOwn(current.shifts, id) ? current.shifts[id] : undefined;
      const shift = data.shifts.find(row => row.id === id) ?? old;
      if (!shift) throw new UIError('Không tìm thấy mẫu ca.');
      return [id, shift];
    }));
    const normalized = config.mode === 'fixed' ? config : { ...config, cadence: config.cadence ?? (prior?.mode !== 'fixed' ? prior?.cadence : undefined) ?? 'workday' };
    const rotation = { revision: createId(), userId: uid, config: normalized, shifts };
    if (config.enabled && usesFlexibleBreak(rotation)) {
      if (!data.settings.flexibleBreakEnabled) throw new UIError('Phân ca linh hoạt đang tạm tắt.');
      if (!validFlexibleBreakSchedule(rotation)) throw new UIError('Hãy xếp mẫu ra linh hoạt ở ca 1 và mẫu vào linh hoạt ở ca 2 trong cùng lịch.');
    }
    const conflictDay = overlappingRotationPhase(rotation);
    if (conflictDay) throw new UIError('Các ca trong lịch ' + conflictDay + ' bị trùng giờ.');
    return { rotation, plan: calendar(rotation) };
  };
  const work = (uid = user().id) => {
    const time = now();
    const dates = workDates(time);
    const assignments = data.assignments.filter(x => x.userId === uid && dates.includes(x.date) && !leaveApproved(uid, x.date));
    const records = data.attendance.filter(x => x.userId === uid && dates.includes(x.date));
    const first = openFirstShift(assignments, records, time);
    const request = data.attendanceRequests.find(r => r.id === first?.shift.id);
    return employeeWork(applyDailyPolicies(assignments, records, data.settings.attendancePolicy), records, time, request);
  };
  const network = () => matchNetwork(data.sourceIp, data.networks);
  function networkPage(): NetworkPageData {
    const networkHistory = data.audits.filter(row => row.action === 'network.updated' || row.action === 'network.deleted').slice(0, 100);
    const actorIds = new Set(networkHistory.map(row => row.actor));
    const actors = [admin, ...data.staff].filter(actor => actorIds.has(actor.id)).map(({ id, name }) => ({ id, name }));
    return structuredClone({ networks: data.networks, sourceIp: data.sourceIp, networkHistory, actors });
  }
  const access = () => user().enabled ? data.devices.find(d => d.userId === user().id && d.state === 'active') : undefined;
  const adjustmentShift = (uid: string, assignmentId: string, input: Pick<Attendance, 'checkIn' | 'checkOut'>) => {
    const shift = data.assignments.find(x => x.id === assignmentId && x.userId === uid);
    if (!shift || !requestedTimesFit(shift, input.checkIn, input.checkOut, now())) throw new UIError('Không có ca phù hợp với thời gian yêu cầu.');
    requireWorkingDay(uid, shift.date);
    return shift;
  };
  const requireSeparateWorkedTime = (row: Attendance, adjustment = false) => {
    if (data.attendance.some(other => workedOverlap(row, other))) {
      throw new UIError('Giờ công bị trùng với ca khác của nhân viên. Hãy kiểm tra lại giờ vào và giờ ra của các ca.');
    }
    if (adjustment && row.checkOut) {
      const { action, currentAssignment, records } = work(row.userId);
      const active = action === 'out' && records.find(other => other.assignmentId === currentAssignment?.id);
      if (active && workedOverlap(row, { ...active, checkOut: now() })) {
        throw new UIError('Giờ công bị trùng với ca đang mở của nhân viên. Hãy đợi chấm ra hoặc kiểm tra lại khoảng giờ điều chỉnh.');
      }
    }
  };
  const addAdjustment = (uid: string, assignmentId: string, input: Pick<AttendanceRequest, 'checkIn' | 'checkOut' | 'reason'>, request?: AttendanceRequest) => {
    const shift = adjustmentShift(uid, assignmentId, input);
    const prior = data.attendance.find(row => row.id === shift.id) ?? null;
    if (request && !checkoutRequestIsCurrent(request, shift, prior)) {
      throw new UIError('Bảng công đã thay đổi hoặc yêu cầu cũ thiếu dữ liệu đối chiếu. Hãy xem bảng công trước khi từ chối hoặc ghi điều chỉnh mới.');
    }
    const [effective] = applyDailyPolicies([shift], data.attendance, data.settings.attendancePolicy);
    const row = calculate(effective, input.checkIn, input.checkOut, true);
    requireSeparateWorkedTime(row, true);
    data.attendance = [...data.attendance.filter(x => x.id !== row.id), row];
    addAudit('attendance.adjusted', row.id, input.reason);
    return row;
  };
  const call: Call = async <T>(url: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', values?: object) => {
    const path = new URL(url, 'https://example.test');
    const input = (values ?? {}) as Record<string, unknown>;
    if (path.pathname === '/session') {
      const deviceAccess = role === 'admin' || Boolean(access());
      const currentNetwork = network();
      const session: Session = { user: user(), now: now(), device: role === 'employee'
        ? access() ?? data.devices.find(d => d.userId === user().id) ?? null : null,
        deviceAccess, networkAllowed: Boolean(currentNetwork),
        hasApprovedDevice: Boolean(access()),
        hasPendingDevice: role === 'employee' && data.devices.some(d => d.userId === user().id && d.state === 'pending'),
        networkName: currentNetwork?.name ?? null, workplaceName: data.settings.workplaceName,
        sourceIp: deviceAccess ? data.sourceIp : null };
      return (role === 'admin' && path.searchParams.get('view') === 'networks' ? { ...session, networkPage: networkPage() } : session) as T;
    }
    if (role === 'employee' && !user().enabled) throw new UIError('Tài khoản đang bị vô hiệu hóa.');
    if (/^\/(?:admin\/|employee\/)?notifications(?:\/|$)/.test(path.pathname)) {
      return notifications(path.pathname, method, input, user(), now(), data.attendance, data.assignments) as T;
    }
    const inRange = (date: string) => date >= (path.searchParams.get('from') ?? '') && date <= (path.searchParams.get('to') ?? '9999');
    const attendanceInRange = (uid?: string) => {
      const scope = (row: { userId: string }) => !uid || row.userId === uid;
      const to = path.searchParams.get('to');
      const lookahead = to ? dayOffset(to, 2) : undefined;
      const shifts = data.assignments.filter(row => scope(row) && (inRange(row.date) || (to && lookahead && row.date > to && row.date <= lookahead)));
      const records = data.attendance.filter(row => scope(row) && inRange(row.date));
      const schedule = applyDailyPolicies(shifts, data.attendance, data.settings.attendancePolicy);
      return { records: recordsWithMissingOut(records, schedule, now()), assignments: schedule.filter(row => inRange(row.date)) };
    };
    if (path.pathname === '/employee/home') return work() as T;
    if (path.pathname === '/employee/leave') {
      if (role !== 'employee' || !access()) throw new UIError('Cần đăng nhập trên thiết bị nhân viên đã được duyệt.');
      const uid = user().id;
      if (method === 'GET') return structuredClone(data.leaveRequests.filter(row => row.userId === uid)) as T;
      const inputData = leaveForm.safeParse(input);
      if (!inputData.success) throw new UIError('Chọn ngày và nhập lý do xin nghỉ.');
      const { date, reason } = inputData.data;
      if (date < workDate(now())) throw new UIError('Hãy chọn ngày nghỉ từ hôm nay trở đi.');
      const id = assignmentKey(uid, date);
      if (data.leaveRequests.some(row => row.id === id && row.status !== 'rejected')) throw new UIError('Bạn đã có đơn nghỉ cho ngày này.');
      const row: LeaveRequest = { id, userId: uid, date, reason, status: 'pending', createdAt: now() };
      data.leaveRequests = [row, ...data.leaveRequests.filter(request => request.id !== id)];
      addAudit('leave.requested', id);
      return row as T;
    }
    if (path.pathname === '/employee/history') return {
      ...attendanceInRange(user().id),
      requests: data.attendanceRequests.filter(r => r.userId === user().id),
    } as T;
    if (path.pathname === '/employee/adjustments') {
      const parsed = employeeAdjustmentForm.safeParse(input);
      if (!parsed.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
      const { assignmentId, ...draft } = parsed.data;
      const shift = adjustmentShift(user().id, assignmentId, draft);
      if (data.attendanceRequests.some(r => r.id === assignmentId && r.status === 'pending')) throw new UIError('Ca này đã có yêu cầu đang chờ.');
      const prior = data.attendance.find(row => row.id === assignmentId) ?? null;
      if ('forgotCheckout' in draft && !validForgotCheckout(work(), shift, draft.checkIn, draft.checkOut, now())) {
        throw new UIError('Kiểm tra lại giờ ra thực tế hoặc tải lại bảng công nếu ca đã thay đổi.');
      }
      const request: AttendanceRequest = { ...draft, id: assignmentId, date: shift.date, userId: user().id, createdAt: now(), status: 'pending',
        baseVersion: adjustmentBaseVersion(shift, prior) };
      data.attendanceRequests = [request, ...data.attendanceRequests.filter(r => r.id !== assignmentId)];
      addAudit('attendance.requested', request.id);
      return request as T;
    }
    const [, scope, collection, id, operation] = path.pathname.split('/');
    if (role !== 'admin' || scope !== 'admin') throw new UIError('Cần quyền quản trị.');
    if (collection === 'timesheet' && id === 'month') {
      const month = path.searchParams.get('month') ?? '';
      if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) || month === '9999-12') throw new UIError('Hãy chọn kỳ bảng công theo tháng.');
      const { from, to } = monthDates(month);
      const within = ({ date }: { date: string }) => date >= from && date <= to;
      const generatedAt = now();
      const schedule = applyDailyPolicies(data.assignments, data.attendance, data.settings.attendancePolicy);
      const result: MonthlyTimesheet = {
        month, generatedAt, staff: data.staff.map(({ id, name, team, jobTitle, createdAt, deletedAt }) => ({ id, name, team, jobTitle, createdAt, deletedAt })),
        assignments: schedule.filter(within),
        records: recordsWithMissingOut(data.attendance.filter(within), schedule, generatedAt),
        pendingAdjustments: data.attendanceRequests.filter(row => within(row) && row.status === 'pending').map(({ id, userId, date }) => ({ id, userId, date })),
        approvedLeave: data.leaveRequests.filter(row => within(row) && row.status === 'approved').map(({ userId, date }) => ({ userId, date })),
      };
      return structuredClone(result) as T;
    }
    if (collection === 'snapshot') {
      const { records, assignments } = attendanceInRange();
      const staff = data.staff.map(u => u.deletedAt ? { ...u, phone: undefined, email: undefined } : u);
      return structuredClone({ ...data, staff, attendance: records, assignments, generatedAt: now() }) as T;
    }
    if (collection === 'audit') return data.audits.filter(row => inRange(workDate(row.at))) as T;
    if (collection === 'network' && id === 'test') return { ip: data.sourceIp, match: network() } as T;
    if (collection === 'rotations' && id) {
      if (method === 'GET') return (data.rotations?.[id] ?? null) as T;
      if (method === 'POST' && operation === 'preview') {
        const draft = scheduleConfig.safeParse(input);
        if (!draft.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
        const { rotation, plan } = rotationCalendar(id, draft.data);
        return await checkedRotationPreview(rotation, plan.preview, data.rotations?.[id]?.revision ?? null) as T;
      }
      const draft = rotationSaveForm.safeParse(input);
      if (!draft.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
      if ((data.rotations?.[id]?.revision ?? null) !== draft.data.expectedRevision) {
        throw new UIError('Lịch lặp đã thay đổi. Hãy mở lại để xem bản mới.');
      }
      const { rotation, plan } = rotationCalendar(id, draft.data.config);
      const preview = await checkedRotationPreview(rotation, plan.preview, draft.data.expectedRevision);
      if (preview.confirmation !== draft.data.confirmation) {
        throw new UIError('Lịch đã thay đổi. Hãy kiểm tra bản xem trước mới rồi xác nhận lại.', 'SCHEDULE_PREVIEW_CHANGED');
      }
      applyCalendar(plan);
      (data.rotations ??= {})[id] = rotation;
      addAudit(rotation.config.mode === 'fixed' ? 'shift.fixed_schedule_saved' : 'shift.rotation_saved', id);
      return { rotation, preview } as T;
    }
    if (collection === 'leave-requests' && id) {
      const draft = leaveDecisionForm.safeParse(input);
      if (!draft.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
      const row = data.leaveRequests.find(item => item.id === id);
      if (!row || row.status !== 'pending') throw new UIError('Đơn nghỉ này đã được xử lý.');
      if (row.createdAt !== draft.data.expectedCreatedAt) throw new UIError('Đơn nghỉ đã thay đổi. Hãy tải lại và kiểm tra trước khi duyệt.');
      const at = now();
      if (draft.data.approve) {
        if (row.date < workDate(at)) throw new UIError('Ngày xin nghỉ đã qua.');
        if (!data.staff.some(person => person.id === row.userId && person.enabled)) throw new UIError('Tài khoản nhân viên hiện không hoạt động.');
        const onDay = (item: { userId: string; date: string }) => item.userId === row.userId && item.date === row.date;
        const assigned = data.assignments.filter(onDay);
        if (data.attendance.some(onDay) || assigned.some(shift => assignmentStartsAt(shift) <= at)) {
          throw new UIError('Ngày xin nghỉ có ca đã bắt đầu hoặc có giờ chấm công.');
        }
        const removed = assigned.map(shift => shift.id);
        if (data.attendanceRequests.some(request => request.status === 'pending' && onDay(request))) {
          throw new UIError('Hãy xử lý yêu cầu điều chỉnh của ca trước khi duyệt nghỉ.');
        }
        const rotation = data.rotations?.[row.userId];
        const plan = rotation?.config.enabled && row.date <= dayOffset(workDate(at), rotationHorizon)
          && (!usesFlexibleBreak(rotation) || data.settings.flexibleBreakEnabled)
          ? calendar(rotation, row.date, new Set(removed)) : null;
        applyCalendar(plan, removed);
      }
      row.status = draft.data.approve ? 'approved' : 'rejected';
      row.decidedAt = at;
      row.decisionReason = draft.data.reason;
      addAudit('leave.' + row.status, id);
      return row as T;
    }
    if (collection === 'employees') {
      if (id) {
        const target = data.staff.find(x => x.id === id);
        if (!target) throw new UIError('Không tìm thấy nhân viên.');
        if (operation === 'reset-password' && method === 'POST') {
          if (!target.phone || target.deletedAt || target.deletionRequestedAt) {
            throw new UIError('Không thể đặt lại mật khẩu cho tài khoản này.');
          }
          if (!employeePasswordReset.safeParse(input).success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
          addAudit('employee.password_reset', id);
          return { status: 'confirmed' } as T;
        }
        if (method === 'DELETE') {
          if (target.deletedAt) return { ok: true } as T;
          const at = now();
          target.enabled = false;
          target.deletedAt = at;
          for (const device of data.devices.filter(d => d.userId === id)) {
            if (device.state === 'active') device.state = 'revoked';
            else if (device.state === 'pending') device.state = 'rejected';
          }
          for (const request of data.deviceRequests.filter(r => r.userId === id && r.status === 'pending')) {
            request.status = 'rejected';
            request.decidedAt = at;
            request.decisionReason = 'Đã xóa tài khoản nhân viên.';
          }
          addAudit('employee.deleted', id);
          return { ok: true } as T;
        }
        if (target.deletedAt) throw new UIError('Không thể chỉnh sửa tài khoản này tại đây.');
        const parsed = employeeUpdate.safeParse(input);
        if (!parsed.success) throw new UIError('Kiểm tra lại thông tin nhân viên.');
        Object.assign(target, parsed.data);
      }
      else {
        const parsed = employeeForm.safeParse(input);
        if (!parsed.success) throw new UIError('Kiểm tra số điện thoại và nhập mật khẩu tối thiểu 7 ký tự.');
        const { name, phone, team, jobTitle } = parsed.data;
        if (data.staff.some(u => u.phone === phone)) throw new UIError('Số điện thoại đã có trong WorkSync.');
        data.staff.push({ id: createId(), name, phone, team, jobTitle, createdAt: now(), role: 'employee', enabled: true });
      }
    } else if (collection === 'devices' && operation === 'revoke') {
      const target = data.devices.find(x => x.id === id);
      if (target) target.state = 'revoked';
    } else if (collection === 'device-requests') {
      const request = data.deviceRequests.find(x => x.id === id);
      const target = data.devices.find(x => x.id === request?.deviceId);
      if (!request || !target || request.status !== 'pending') throw new UIError('Yêu cầu đã được xử lý.');
      if (input.approve) {
        data.devices.filter(d => d.userId === target.userId && d.state === 'active').forEach(d => { d.state = 'revoked'; });
        target.state = 'active';
      } else target.state = 'rejected';
      request.status = input.approve ? 'approved' : 'rejected';
      request.decisionReason = String(input.reason);
      request.decidedAt = now();
    } else if (collection === 'networks') {
      if (method === 'GET' && !id) return networkPage() as T;
      const existing = id ? data.networks.find(n => n.id === id) : undefined;
      if (id && !existing) throw new UIError('Không tìm thấy mạng làm việc.');
      const updatedAt = new Date(Math.max(Date.parse(now()), (Date.parse(existing?.updatedAt ?? '') || 0) + 1)).toISOString();
      const duplicate = (cidr: string) => data.networks.some(n => n.id !== id && n.cidr === cidr && n.enabled);
      const checkVersion = (expected: string) => {
        if (existing?.updatedAt !== expected) throw new UIError('Mạng này vừa được chỉnh sửa. Hãy mở lại hộp thoại.');
      };
      if (operation === 'current-ip' && existing) {
        const cidr = replacementNetworkCidr(data.sourceIp ?? '', existing.cidr);
        if (!cidr) throw new UIError('Không nhận được IP từ Cloudflare. Hãy kiểm tra lại kết nối.');
        if (method === 'GET') return structuredClone({ network: existing, cidr }) as T;
        const parsed = networkIpUpdate.safeParse(input);
        if (!parsed.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
        checkVersion(parsed.data.expectedUpdatedAt);
        if (parsed.data.expectedCidr !== cidr) {
          throw new UIError('Kết nối đã đổi sang dải IP khác. Hãy đóng hộp thoại và kiểm tra lại IP trước khi cập nhật.');
        }
        const add = needsAdditionalRange(existing.cidr, cidr);
        if (add !== Boolean(parsed.data.add)) throw new UIError('Hãy kiểm tra lại IP và thêm riêng nếu cần để giữ nguyên dải đang dùng.');
        if (add && data.networks.length >= 100) throw new UIError('Đã đạt giới hạn 100 mạng làm việc.');
        if (cidr === existing.cidr) return { network: existing, changed: false } as T;
        if (existing.enabled && duplicate(cidr)) throw new UIError('Mạng này đã có trong danh sách được phép.');
        const row = { ...existing, id: add ? createId() : existing.id, cidr, updatedAt };
        data.networks = add ? [...data.networks, row] : data.networks.map(n => n.id === id ? row : n);
        addAudit('network.updated', row.id, row.name + ' ' + (add ? '' : existing.cidr + ' → ') + row.cidr);
        return { network: row, changed: true } as T;
      }
      if (method === 'DELETE' && existing) {
        data.networks = data.networks.filter(n => n.id !== existing.id);
        addAudit('network.deleted', existing.id, 'Đã xóa ' + existing.name + ' (' + existing.cidr + ').');
        return { ok: true } as T;
      }
      const parsed = networkForm.safeParse(input);
      if (!parsed.success) throw new UIError('Kiểm tra lại tên mạng và địa chỉ đã nhập.');
      if (existing && parsed.data.expectedUpdatedAt) checkVersion(parsed.data.expectedUpdatedAt);
      const cidr = canonicalCidr(parsed.data.cidr || data.sourceIp || '', parsed.data.cidr ? 128 : 64);
      if (!cidr) throw new UIError('Nhập địa chỉ IPv4, IPv6 hoặc CIDR hợp lệ.');
      if (parsed.data.expectedCidr && parsed.data.expectedCidr !== cidr) {
        throw new UIError('Kết nối đã đổi sang dải IP khác. Hãy đóng hộp thoại và kiểm tra lại kết nối trước khi đăng ký.');
      }
      if (!existing && data.networks.length >= 100) throw new UIError('Đã đạt giới hạn 100 mạng làm việc.');
      if (parsed.data.enabled && duplicate(cidr)) throw new UIError('Mạng này đã có trong danh sách được phép.');
      const row: Network = { name: parsed.data.name, enabled: parsed.data.enabled, cidr, id: id ?? createId(), updatedAt };
      data.networks = existing ? data.networks.map(n => n.id === id ? row : n) : [...data.networks, row];
      addAudit('network.updated', row.id, row.name + ' ' + row.cidr);
      return { network: row, currentNetwork: matchNetwork(data.sourceIp, [row]) } as T;
    } else if (collection === 'shifts') {
      const existing = id ? data.shifts.find(s => s.id === id) : undefined;
      if (id && !existing) throw new UIError('Không tìm thấy mẫu ca.');
      if (method === 'DELETE' && existing) {
        data.shifts = data.shifts.filter(s => s.id !== existing.id);
        addAudit('shift.deleted', existing.id, existing.name);
        return { ok: true } as T;
      }
      const parsed = shiftForm.safeParse(input);
      if (!parsed.success) throw new UIError(parsed.error.issues[0].message);
      const row: Shift = { ...parsed.data, id: id ?? createId() };
      if (row.flex && !data.settings.flexibleBreakEnabled) throw new UIError('Hãy bật phân ca linh hoạt trong Cài đặt.');
      data.shifts = [...data.shifts.filter(x => x.id !== row.id), row];
    } else if (collection === 'assignments') {
      if (method === 'POST' && operation === 'reschedule') {
        const parsed = rescheduleForm.safeParse(input);
        if (!parsed.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
        const source = data.assignments.find(row => row.id === id);
        if (!source) throw new UIError('Không tìm thấy ca đã phân.');
        if (!adjustmentIsCurrent(parsed.data.expected, source, null)) throw new UIError('Ca đã thay đổi. Hãy tải lại rồi thao tác lại.');
        const { date } = parsed.data;
        if (date === source.date) throw new UIError('Hãy chọn ngày khác với ngày đang phân ca.');
        if (source.flex && !data.settings.flexibleBreakEnabled) throw new UIError('Phân ca linh hoạt đang tạm tắt.');
        requireWorkingDay(source.userId, date);
        const staff = data.staff.find(row => row.id === source.userId);
        if (staff?.role !== 'employee' || !staff.enabled) throw new UIError('Chỉ đổi ngày ca cho nhân viên đang hoạt động.');
        const pending = data.attendanceRequests.filter(row => row.status === 'pending');
        if (data.attendance.some(row => row.id === id)) throw new UIError('Ca đã có bản ghi chấm công.');
        if (pending.some(row => row.id === id)) throw new UIError('Hãy xử lý yêu cầu điều chỉnh đang chờ trước khi đổi ngày.');
        const occupied = new Set([...data.assignments, ...data.attendance, ...pending].map(row => row.id));
        const moved = assignmentOnDate(source, date, occupied);
        if (!moved) throw new UIError('Ngày mới đã hết chỗ cho ca này.');
        if (data.assignments.some(row => row.id !== id && overlapsAssignment(moved, row))) {
          throw new UIError('Khung giờ bị trùng với ca khác ở ngày mới.');
        }
        data.assignments = [...data.assignments.filter(row => row.id !== id), moved];
        markRotationChange(source);
        addAudit('shift.rescheduled', moved.id, source.name + ' · ' + source.date + ' → ' + moved.date);
        return moved as T;
      }
      if (method === 'DELETE') {
        const assignment = data.assignments.find(x => x.id === id);
        if (!assignment) throw new UIError('Không tìm thấy ca làm việc.');
        if (data.attendance.some(x => x.id === id)) throw new UIError('Ca đã có bản ghi chấm công.');
        if (data.attendanceRequests.some(r => r.id === id && r.status === 'pending')) throw new UIError('Hãy xử lý yêu cầu điều chỉnh đang chờ trước khi xóa ca.');
        data.assignments = data.assignments.filter(x => x.id !== id);
        markRotationChange(assignment);
      } else {
        const parsed = assignmentForm.safeParse(input);
        if (!parsed.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
        const { userId, date, slot, shiftId } = parsed.data;
        requireWorkingDay(userId, date);
        const staff = data.staff.find(x => x.id === userId);
        if (staff?.role !== 'employee' || !staff.enabled) throw new UIError('Chỉ phân ca cho nhân viên đang hoạt động.');
        const shift = data.shifts.find(x => x.id === shiftId);
        if (!shift) throw new UIError('Cần chọn ca làm việc.');
        const requiredSlot = flexSlot(shift);
        if (requiredSlot && slot !== requiredSlot) throw new UIError('Mẫu ca này chỉ dùng cho ca ' + requiredSlot + '.');
        if (requiredSlot && !data.settings.flexibleBreakEnabled) throw new UIError('Phân ca linh hoạt đang tạm tắt.');
        const row = assignmentFor(shift, userId, date, slot);
        if (data.attendance.some(x => x.id === row.id)) throw new UIError('Ca đã có bản ghi chấm công.');
        const existing = data.assignments.find(other => other.id === row.id);
        if (existing && parsed.data.createOnly) throw new UIError('Thứ tự ca này đã có lịch. Chọn ca khác hoặc sửa lịch đã phân.');
        if (data.attendanceRequests.some(r => r.id === row.id && r.status === 'pending')) throw new UIError('Hãy xử lý yêu cầu điều chỉnh đang chờ trước khi thay đổi ca.');
        if (data.assignments.some(other => overlapsAssignment(row, other))) throw new UIError('Ca làm bị trùng thời gian.');
        data.assignments = [...data.assignments.filter(x => x.id !== row.id), row];
        markRotationChange(existing);
        addAudit(existing ? 'shift.reassigned' : 'shift.assigned', row.id, row.name);
        return row as T;
      }
    } else if (collection === 'attendance' && id) {
      if (method === 'DELETE') {
        const parsed = attendanceDeleteForm.safeParse(input);
        if (!parsed.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
        const record = data.attendance.find(row => row.id === id);
        if (!record) throw new UIError('Không tìm thấy bản ghi chấm công.');
        if (!matchesAttendanceTimes(record, parsed.data.expected)) throw new UIError('Giờ chấm công đã thay đổi. Hãy tải lại và kiểm tra trước khi xóa.');
        const request = data.attendanceRequests.find(row => row.id === id && row.status === 'pending');
        if (request) {
          request.status = 'rejected';
          request.decidedAt = now();
          request.decisionReason = 'Bản ghi chấm công của ca đã được xóa.';
          addAudit('attendance.request_rejected', id, request.decisionReason);
        }
        data.attendance = data.attendance.filter(row => row.id !== id);
        addAudit('attendance.deleted', id, parsed.data.reason);
        return { ok: true } as T;
      }
      const parsed = adminAdjustmentForm.safeParse(input);
      if (!parsed.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
      const record = data.attendance.find(row => row.id === parsed.data.assignmentId);
      if (!matchesAttendanceTimes(record, parsed.data.expected)) throw new UIError('Giờ chấm công đã thay đổi. Hãy tải lại và kiểm tra trước khi lưu.');
      return addAdjustment(id, parsed.data.assignmentId, parsed.data) as T;
    } else if (collection === 'attendance-requests') {
      const request = data.attendanceRequests.find(x => x.id === id);
      if (!request || request.status !== 'pending') throw new UIError('Yêu cầu đã được xử lý.');
      if (input.approve) addAdjustment(request.userId, request.id, request, request);
      request.status = input.approve ? 'approved' : 'rejected';
      request.decisionReason = String(input.reason);
      request.decidedAt = now();
    } else if (collection === 'settings') {
      const parsed = settingsForm.safeParse(input);
      if (!parsed.success) throw new UIError('Dữ liệu gửi chưa đúng định dạng.');
      if ('expectedPolicy' in parsed.data) {
        if (!samePolicy(data.settings.attendancePolicy ?? defaultAttendancePolicy, parsed.data.expectedPolicy)) {
          throw new UIError('Chính sách đã thay đổi. Hãy tải lại trước khi lưu.');
        }
        data.settings.attendancePolicy = parsed.data.attendancePolicy;
      } else data.settings = { ...data.settings, ...parsed.data };
    }
    else throw new UIError('Không tìm thấy chức năng trong bản demo.');
    addAudit(collection + '.updated', id ?? collection, typeof input.reason === 'string' ? input.reason : '');
    return { ok: true } as T;
  };
  return {
    demo: true, configured: true, watch: cb => { watchers.add(cb); cb(signed); return () => { watchers.delete(cb); }; },
    signIn: async identifier => { role = identifier.startsWith('admin') ? 'admin' : 'employee'; signed = true; emit(); },
    signOut: async () => { signed = false; emit(); }, reset: async () => {}, password: async () => {},
    switchRole: next => { role = next; signed = true; emit(); },
    call,
    prepareEnrollment: async (label, reason) => async () => {
      if (!employee().enabled) throw new UIError('Tài khoản đang bị vô hiệu hóa.');
      const current = data.devices.find(d => d.userId === employee().id && d.state === 'pending');
      if (current) { current.state = 'rejected'; const old = data.deviceRequests.find(r => r.deviceId === current.id); if (old) old.status = 'rejected'; }
      const id = createId();
      const device: DeviceView = { id, userId: employee().id, label, state: 'pending', createdAt: now(), backedUp: true, credentialType: 'multiDevice', collision: false };
      const request: DeviceRequest = { id, deviceId: id, userId: employee().id, reason, status: 'pending', createdAt: device.createdAt };
      data.devices.unshift(device);
      data.deviceRequests.unshift(request);
      addAudit('device.requested', id);
      return device;
    },
    preparePunch: async action => async () => {
      if (!access()) throw new UIError('Thiết bị hiện tại cần được quản trị viên duyệt.', 'DEVICE_REQUIRED');
      if (!network()) throw new UIError('Hãy kết nối mạng làm việc đã được duyệt.', 'NETWORK_REQUIRED');
      const current = work();
      if (!current.currentAssignment || current.action !== action) throw new UIError('Ca hiện tại không hỗ trợ thao tác này.');
      const shift = current.currentAssignment;
      const prior = current.records.find(r => r.assignmentId === shift.id);
      const time = now();
      const row = calculate(shift, action === 'in' ? time : prior?.checkIn ?? time, action === 'out' ? time : null, prior?.adjusted);
      requireSeparateWorkedTime(row);
      if (action === 'in') {
        const missed = new Set(missedCheckouts(current.records, shift, time).map(r => r.id));
        data.attendance = data.attendance.map(r => missed.has(r.id) ? { ...r, missingOut: true } : r);
        for (const id of missed) addAudit('attendance.missing_out', id, shift.id);
      }
      data.attendance = [...data.attendance.filter(r => r.id !== row.id), row];
      addAudit('attendance.' + action, row.id, workDate(time));
      return row;
    },
  };
}

