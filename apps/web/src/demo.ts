import { assignmentFor, assignmentKey, calculate, chooseAction, dayOffset, instant, workDate, workDates } from '../../../packages/shared/attendance';
import type {
  AdminSnapshot, Assignment, Attendance, AttendanceRequest, Audit, DeviceRequest, DeviceView, Network, Role, Session, Settings, Shift, User,
} from '../../../packages/types';
import type { Call, Client } from './client';
import { UIError } from './client';

const boot = Date.now();
const demoDate = '2026-11-27';
const initialNow = Date.parse(instant(demoDate, '10:24'));
const now = () => new Date(initialNow + Date.now() - boot).toISOString();
const createId = () => crypto.randomUUID();
const admin: User = { id: 'demo-admin', name: 'Trần Minh', email: 'admin@example.test', team: 'Vận hành', role: 'admin', enabled: true, createdAt: now() };
const people = [
  ['Nguyễn Hà Linh', 'Vận hành'], ['Lê Anh Tuấn', 'Bán hàng'], ['Phạm Thảo Vy', 'Kho vận'], ['Trần Hoàng Nam', 'Bán hàng'],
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
];

function seed(): AdminSnapshot {
  const staff = people.map(([name, team], i): User => ({
    id: 'emp' + (i + 1), name, team, email: 'nhanvien' + (i + 1) + '@example.test',
    role: 'employee', enabled: true, createdAt: instant('2026-11-01', '08:00'),
  }));
  const assignments: Assignment[] = [];
  const attendance: Attendance[] = [];
  const counts = [15, 18, 13, 20, 17, 22, 18];
  for (let back = 0; back < 27; back++) {
    const date = dayOffset(demoDate, -back);
    for (let i = 0; i < staff.length; i++) {
      const assignment = assignmentFor(shifts[0], staff[i].id, date);
      assignments.push(assignment);
      if (i >= (counts[6 - back] ?? 22)) continue;
      const checkIn = instant(date, i === 0 ? '07:54' : i % 6 === 2 ? '08:14' : '07:' + (42 + i % 17));
      const checkOut = back ? instant(date, i % 6 === 3 ? '16:40' : i % 6 === 4 ? '17:28' : '17:00') : (i === 4 ? instant(date, '10:10') : null);
      attendance.push(calculate(assignment, checkIn, checkOut));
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
  return {
    staff, assignments, attendance, shifts: [...shifts], devices: [...pendingDevices, ...devices], sourceIp: '203.0.113.24',
    deviceRequests: pendingDevices.map(d => ({ id: d.id, deviceId: d.id, userId: d.userId, reason: 'Đổi sang điện thoại mới.', status: 'pending', createdAt: d.createdAt })),
    attendanceRequests: [{
      id: 'ar1', userId: staff[5].id, date: dayOffset(demoDate, -1), checkIn: instant(dayOffset(demoDate, -1), '08:00'),
      checkOut: instant(dayOffset(demoDate, -1), '17:00'), reason: 'Quên ghi nhận giờ ra ca.', createdAt: now(), status: 'pending',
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
function restore() {
  try { const data = sessionStorage.getItem('ws:demo:v1'); if (data) return JSON.parse(data) as AdminSnapshot; } catch { /* Start clean. */ }
  return seed();
}
export function demoClient(): Client {
  const data = restore();
  let role: Role = 'admin';
  let signed = true;
  const watchers = new Set<(value: boolean) => void>();
  const emit = () => { for (const cb of watchers) cb(signed); };
  const employee = () => data.staff[0];
  const user = () => role === 'admin' ? admin : employee();
  const save = () => { try { sessionStorage.setItem('ws:demo:v1', JSON.stringify(data)); } catch { /* Keep this tab usable. */ } };
  const addAudit = (action: string, target: string, detail = '') => {
    const row: Audit = { id: createId(), actor: user().id, action, target, detail, at: now() };
    data.audits.unshift(row);
    save();
  };
  const work = () => {
    const dates = workDates(now());
    const assignments = data.assignments.filter(x => x.userId === user().id && dates.includes(x.date)).sort((a, b) => a.date.localeCompare(b.date));
    const records = data.attendance.filter(x => x.userId === user().id && dates.includes(x.date));
    return { assignments, records, ...chooseAction(assignments, records, now()) };
  };
  const network = () => data.networks.find(n => n.enabled && (n.cidr === data.sourceIp || n.cidr === data.sourceIp + '/32')) ?? null;
  const access = () => data.devices.find(d => d.userId === user().id && d.state === 'active');
  const addAdjustment = (uid: string, input: Omit<AttendanceRequest, 'id' | 'userId' | 'createdAt' | 'status'>) => {
    const shift = data.assignments.find(x => x.userId === uid && x.date === input.date);
    if (!shift) throw new UIError('Chưa phân ca cho ngày này.');
    const row = calculate(shift, input.checkIn, input.checkOut, true);
    data.attendance = [...data.attendance.filter(x => x.id !== row.id), row];
    addAudit('attendance.adjusted', row.id, input.reason);
    return row;
  };
  const call: Call = async <T>(url: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', values?: object) => {
    const path = new URL(url, 'https://example.test');
    const input = (values ?? {}) as Record<string, unknown>;
    if (path.pathname === '/session') {
      const deviceAccess = role === 'admin' || Boolean(access());
      const session: Session = { user: user(), now: now(), device: role === 'employee'
        ? access() ?? data.devices.find(d => d.userId === user().id) ?? null : null,
        deviceAccess, networkAllowed: Boolean(network()), sourceIp: deviceAccess ? data.sourceIp : null,
        networkName: network()?.name ?? null, workplaceName: data.settings.workplaceName };
      return session as T;
    }
    const inRange = (date: string) => date >= (path.searchParams.get('from') ?? '') && date <= (path.searchParams.get('to') ?? '9999');
    if (path.pathname === '/employee/home') return work() as T;
    if (path.pathname === '/employee/history') return {
      records: data.attendance.filter(r => r.userId === user().id && inRange(r.date)),
      assignments: data.assignments.filter(r => r.userId === user().id && inRange(r.date)),
      requests: data.attendanceRequests.filter(r => r.userId === user().id),
    } as T;
    if (path.pathname === '/employee/adjustments') {
      const draft = input as unknown as AttendanceRequest;
      if (!data.assignments.some(a => a.userId === user().id && a.date === draft.date)) throw new UIError('Không có ca phù hợp với ngày này.');
      if (data.attendanceRequests.some(r => r.userId === user().id && r.date === draft.date && r.status === 'pending')) throw new UIError('Ca này đã có yêu cầu đang chờ.');
      const request: AttendanceRequest = { ...draft, id: createId(), userId: user().id, createdAt: now(), status: 'pending' };
      data.attendanceRequests.unshift(request);
      addAudit('attendance.requested', request.id);
      return request as T;
    }
    const [, scope, collection, id, operation] = path.pathname.split('/');
    if (role !== 'admin' || scope !== 'admin') throw new UIError('Cần quyền quản trị.');
    if (collection === 'snapshot') return structuredClone({ ...data,
      attendance: data.attendance.filter(x => inRange(x.date)), assignments: data.assignments.filter(x => inRange(x.date)) }) as T;
    if (collection === 'audit') return data.audits.filter(row => inRange(workDate(row.at))) as T;
    if (collection === 'network' && id === 'test') return { ip: data.sourceIp, match: network() } as T;
    if (collection === 'employees') {
      if (id) Object.assign(data.staff.find(x => x.id === id) ?? {}, input);
      else {
        if (data.staff.some(u => u.email === input.email)) throw new UIError('Email đã có trong WorkSync.');
        data.staff.push({ id: createId(), name: String(input.name), email: String(input.email), team: String(input.team), createdAt: now(), role: 'employee', enabled: true });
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
      const row = { ...input, cidr: String(input.cidr || data.sourceIp + '/32'), id: id ?? createId(), updatedAt: now() } as Network;
      data.networks = [...data.networks.filter(x => x.id !== row.id), row];
    } else if (collection === 'shifts') {
      const row = { ...input, id: id ?? createId() } as unknown as Shift;
      if (row.start === row.end) throw new UIError('Giờ vào và ra ca phải khác nhau.');
      data.shifts = [...data.shifts.filter(x => x.id !== row.id), row];
    } else if (collection === 'assignments') {
      if (method === 'DELETE') {
        if (data.attendance.some(x => x.id === id)) throw new UIError('Ca đã có bản ghi chấm công.');
        data.assignments = data.assignments.filter(x => x.id !== id);
      } else {
        const shift = data.shifts.find(x => x.id === input.shiftId);
        if (!shift) throw new UIError('Cần chọn ca làm việc.');
        const row = assignmentFor(shift, String(input.userId), String(input.date));
        if (data.attendance.some(x => x.id === row.id)) throw new UIError('Ca đã có bản ghi chấm công.');
        data.assignments = [...data.assignments.filter(x => x.id !== row.id), row];
      }
    } else if (collection === 'attendance' && id) return addAdjustment(id, input as unknown as AttendanceRequest) as T;
    else if (collection === 'attendance-requests') {
      const request = data.attendanceRequests.find(x => x.id === id);
      if (!request || request.status !== 'pending') throw new UIError('Yêu cầu đã được xử lý.');
      if (input.approve) addAdjustment(request.userId, request);
      request.status = input.approve ? 'approved' : 'rejected';
      request.decisionReason = String(input.reason);
      request.decidedAt = now();
    } else if (collection === 'settings') data.settings = input as unknown as Settings;
    else throw new UIError('Không tìm thấy chức năng trong bản demo.');
    addAudit(collection + '.updated', id ?? collection, typeof input.reason === 'string' ? input.reason : '');
    return { ok: true } as T;
  };
  return {
    demo: true, configured: true, watch: cb => { watchers.add(cb); cb(signed); return () => { watchers.delete(cb); }; },
    signIn: async email => { role = email.startsWith('admin') ? 'admin' : 'employee'; signed = true; emit(); },
    signOut: async () => { signed = false; emit(); }, reset: async () => {}, password: async () => {},
    switchRole: next => { role = next; signed = true; emit(); },
    call,
    prepareEnrollment: async (label, reason) => async () => {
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
      if (!network() || !access()) throw new UIError('Cần mạng và thiết bị được duyệt.');
      const current = work();
      if (!current.currentAssignment || current.action !== action) throw new UIError('Ca hiện tại không hỗ trợ thao tác này.');
      const shift = current.currentAssignment;
      const prior = data.attendance.find(r => r.id === assignmentKey(user().id, shift.date));
      const row = calculate(shift, action === 'in' ? now() : prior?.checkIn ?? now(), action === 'out' ? now() : null);
      data.attendance = [...data.attendance.filter(r => r.id !== row.id), row];
      addAudit('attendance.' + action, row.id, workDate(now()));
      return row;
    },
  };
}

