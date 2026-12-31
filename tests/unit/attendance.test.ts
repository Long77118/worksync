import { describe, expect, it } from 'vitest';
import { defaultAttendancePolicy } from '../../packages/shared/attendance-policy';
import { assignmentFor, assignmentKey, calculate, chooseAction, flexibleBreakAfter, instant, recordStatus, requestedTimesFit, workDate, workDates } from '../../packages/shared/attendance';
import { assignmentForm, shiftForm } from '../../packages/validation';
import { matchNetwork, normalizeCidr, sourceIp } from '../../apps/api/src/network';
import type { Env } from '../../apps/api/src/models';
import { monthlyWorkbook, timesheetRows, workbook } from '../../apps/web/src/excel';
import { reconcileMonth } from '../../apps/web/src/timesheet-report';
import { strFromU8, unzipSync } from 'fflate';

const day = '2026-11-27';
const shift = { id: 'night', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 5 };
describe('Quy tắc ca làm', () => {
  it('giữ khóa ca 1 và chấp nhận tối đa ba ca', () => {
    const input = { userId: 'u1', date: day, shiftId: 'night' };
    expect(assignmentKey('u1', day)).toBe('u1~' + day);
    expect(assignmentForm.parse(input).slot).toBe(1);
    for (const slot of [2, 3]) {
      expect(assignmentForm.parse({ ...input, slot }).slot).toBe(slot);
      expect(assignmentFor(shift, 'u1', day, slot).id).toBe('u1~' + day + '~' + slot);
    }
    expect(assignmentForm.safeParse({ ...input, slot: 4 }).success).toBe(false);
  });
  it('ưu tiên ca mở cho tới khi ca đó kết thúc và ca sau mở chấm vào', () => {
    const morning = assignmentFor({ ...shift, start: '08:00', end: '12:00' }, 'u1', day, 3);
    const afternoon = assignmentFor({ ...shift, start: '14:00', end: '18:00' }, 'u1', day, 2);
    const open = calculate(morning, morning.startsAt, null);
    const assignments = [afternoon, morning];
    expect(chooseAction(assignments, [open], instant(day, '12:59'))).toMatchObject({ action: 'out', currentAssignment: morning });
    const nextOpens = instant(day, '13:00');
    expect(chooseAction(assignments, [open], nextOpens)).toMatchObject({ action: 'in', currentAssignment: afternoon });
    expect(recordStatus(open, morning, nextOpens, assignments)).toBe('missing-out');
    expect(recordStatus(open, morning, nextOpens, [morning, { ...afternoon, userId: 'other' }])).toBe('working');
    const nextOpen = calculate(afternoon, nextOpens, null);
    expect(chooseAction(assignments, [open, nextOpen], instant(day, '14:00'))).toMatchObject({ action: 'out', currentAssignment: afternoon });
  });
  it('không tính giờ chấm vào sớm hoặc phút âm', () => {
    const afternoon = assignmentFor({ ...shift, start: '13:00', end: '17:00' }, 'u1', day, 2);
    const checkIn = instant(day, '12:10');
    expect(calculate(afternoon, checkIn, afternoon.endsAt).workedMinutes).toBe(240);
    expect(calculate(afternoon, checkIn, instant(day, '12:30')).workedMinutes).toBe(0);
  });
  it('mở ca giữa từ giờ theo lịch khi chưa có lượt ra ca đầu', () => {
    const first = assignmentFor({ id: 'first', ...shiftForm.parse({
      name: 'Ca đầu', start: '06:00', end: '11:00', graceMinutes: 5, flex: { action: 'out' },
    }) }, 'u1', day);
    const middle = assignmentFor({ id: 'middle', ...shiftForm.parse({
      name: 'Ca giữa', start: '13:00', end: '16:00', graceMinutes: 5, flex: { action: 'in' },
    }) }, 'u1', day, 2);
    const open = calculate(first, first.startsAt, null);
    expect(chooseAction([first, middle], [open], instant(day, '12:59'))).toMatchObject({ action: 'out', currentAssignment: first });
    expect(chooseAction([first, middle], [open], instant(day, '13:00'))).toMatchObject({ action: 'in', currentAssignment: middle });
    expect(recordStatus(open, first, instant(day, '13:00'), [first, middle])).toBe('missing-out');
  });
  it('xác định ngày Việt Nam ở nửa đêm', () => {
    expect(workDate('2026-11-27T16:59:59Z')).toBe(day);
    expect(workDate('2026-11-27T17:00:00Z')).toBe('2026-11-28');
  });
  it('tính ca qua đêm, trễ và tăng ca', () => {
    const s = assignmentFor(shift, 'u1', day);
    const checkIn = instant(day, '22:09');
    const checkOut = instant('2026-11-28', '07:15');
    const row = calculate(s, checkIn, checkOut);
    expect(s.endsAt).toBe('2026-11-27T23:00:00.000Z');
    expect([row.lateMinutes, row.workedMinutes, row.overtimeMinutes]).toEqual([9, 546, 75]);
    expect(chooseAction([s], [calculate(s, checkIn, null)], checkOut).action).toBe('out');
    expect(chooseAction([s], [row], checkOut).action).toBeNull();
  });
  it('nhận diện ca thiếu giờ vào hoặc ra và giờ về sớm', () => {
    const s = assignmentFor(shift, 'u1', day);
    const checkIn = instant(day, '22:04');
    const now = instant('2026-11-28', '11:00');
    const record = calculate(s, checkIn, null);
    expect(record.lateMinutes).toBe(0);
    expect(recordStatus(undefined, s, now)).toBe('missing-in');
    expect(recordStatus(record, s, now)).toBe('missing-out');
    expect(calculate(s, checkIn, instant('2026-11-28', '05:43')).earlyMinutes).toBe(17);
    expect(requestedTimesFit(s, checkIn, instant('2026-11-28', '06:00'), now)).toBe(true);
    expect(requestedTimesFit(s, checkIn, instant('2026-11-28', '12:00'), now)).toBe(false);
  });
  it('tìm ca dài còn cửa sổ checkout sau hai lần qua nửa đêm', () => {
    const s = assignmentFor({ ...shift, start: '23:45', end: '23:30' }, 'u1', day);
    const now = instant('2026-11-29', '01:00');
    expect(workDates(now)).toContain(day);
    expect(chooseAction([s], [calculate(s, s.startsAt, null)], now).action).toBe('out');
  });
});
describe('Chính sách mạng', () => {
  it('dùng /32 cho IP hiện tại IPv4 và /64 cho IPv6, giữ prefix nhập tay', () => {
    expect(normalizeCidr('203.0.113.24', 64)).toBe('203.0.113.24/32');
    expect(normalizeCidr('::ffff:203.0.113.24', 64)).toBe('203.0.113.24/32');
    expect(normalizeCidr('::ffff:203.0.113.24/120')).toBe('203.0.113.0/24');
    expect(normalizeCidr('2001:db8:51:2:abcd::22', 64)).toBe('2001:db8:51:2::/64');
    expect(normalizeCidr('2001:db8:51:2:abcd::22')).toBe('2001:db8:51:2:abcd::22/128');
    expect(normalizeCidr('2001:db8:51:2:abcd::22/56', 64)).toBe('2001:db8:51::/56');
  });
  it('chuẩn hóa và so khớp IPv4, IPv6, CIDR và mạng tắt', () => {
    const base = { id: 'n', name: 'Văn phòng', enabled: true, updatedAt: '' };
    const v4 = { ...base, cidr: normalizeCidr('203.0.113.24/24') };
    const v6 = { ...base, cidr: normalizeCidr('2001:db8:51::22/48') };
    expect(v4.cidr).toBe('203.0.113.0/24');
    expect(matchNetwork('203.0.113.250', [v4])).toEqual(v4);
    expect(matchNetwork('2001:db8:51:2::1', [v6])).toEqual(v6);
    expect(matchNetwork('203.0.114.5', [v4, v6])).toBeNull();
    expect(matchNetwork('203.0.113.9', [{ ...v4, enabled: false }])).toBeNull();
    expect(matchNetwork('::ffff:203.0.113.250', [v4])).toEqual(v4);
    expect(matchNetwork('203.0.113.24', [{ ...v4, cidr: '203.0.113.0/33' }, v4])).toEqual(v4);
  });
  it('yêu cầu địa chỉ hoặc prefix hợp lệ và Cloudflare đáng tin', () => {
    expect(() => normalizeCidr('1.2.3.4/0')).toThrow();
    expect(() => normalizeCidr('2001:db8::1/129')).toThrow();
    expect(() => normalizeCidr('::ffff:203.0.113.24/96')).toThrow();
    expect(() => normalizeCidr('203.000.113.24')).toThrow();
    expect(() => normalizeCidr('127')).toThrow();
    const request = new Request('https://api.example.test/v1/session', { headers: { 'CF-Connecting-IP': '203.0.113.24' } });
    expect(sourceIp(request, { APP_ENV: 'production', API_ORIGIN: 'https://api.example.test' } as Env)).toBeNull();
    const staging = { APP_ENV: 'staging', API_ORIGIN: 'https://api.example.test', DEV_SOURCE_IP: '127.0.0.1' } as Env;
    expect(sourceIp(request, staging)).toBeNull();
    Object.defineProperty(request, 'cf', { value: { colo: 'test' } });
    expect(sourceIp(request, staging)).toBe('203.0.113.24');
    expect(sourceIp(request, { APP_ENV: 'development', DEV_SOURCE_IP: '127.0.0.1' } as Env)).toBe('127.0.0.1');
  });
  it('chỉ dùng IP Cloudflare trên origin API chính xác và loại IP đại diện của Worker', () => {
    const env = { APP_ENV: 'production', API_ORIGIN: 'https://api.example.test' } as Env;
    function edge(headers: HeadersInit, url = env.API_ORIGIN) {
      return Object.assign(new Request(url, { headers }), { cf: { colo: 'test' } });
    }
    const direct = { 'CF-Connecting-IP': '2001:db8:51:2::22', 'X-Forwarded-For': '203.0.113.24', 'X-Real-IP': '203.0.113.24' };
    expect(sourceIp(edge(direct), env)).toBe('2001:db8:51:2::22');
    expect(sourceIp(edge(direct, 'https://other.example.test'), env)).toBeNull();
    expect(sourceIp(edge({ ...direct, 'CF-Worker': 'example.test' }), env)).toBeNull();
    expect(sourceIp(edge({ 'CF-Connecting-IP': '2a06:98c0:3600:0:0:0:0:103' }), env)).toBeNull();
    expect(sourceIp(edge({ 'CF-Connecting-IP': '240.16.0.1', 'CF-Connecting-IPv6': direct['CF-Connecting-IP'] }), env)).toBeNull();
    expect(sourceIp(edge({ 'X-Forwarded-For': '203.0.113.24' }), env)).toBeNull();
  });
});
it('đóng gói Excel với ô văn bản và giờ tính theo số', () => {
  const files = unzipSync(workbook([['27/11/2026', '=Linh & Bình', 'Ca đêm', '22:00', '06:00', 480, 0, 0, 0, 'Đã ra ca']]));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  expect(sheet).toContain('=Linh &amp; Bình</t>');
  expect(sheet).toContain('<c r="F2"><v>480</v></c>');
  expect(sheet).not.toContain('<f>');
});
it('xuất từng ca và ghi tổng phút của người trong ngày đúng một lần', () => {
  const morning = assignmentFor({ ...shift, name: 'Sáng', start: '08:00', end: '12:00' }, 'u1', day);
  const afternoon = assignmentFor({ ...shift, name: 'Chiều', start: '13:00', end: '18:00' }, 'u1', day, 2);
  const other = assignmentFor(shift, 'u2', day);
  const records = [
    calculate(afternoon, instant(day, '12:35'), afternoon.endsAt),
    calculate(other, other.startsAt, other.endsAt),
    calculate(morning, morning.startsAt, morning.endsAt),
  ];
  const entries = [morning, afternoon, other].map(shift => ({ shift, status: 'Đã ra ca' }));
  const files = unzipSync(workbook(timesheetRows(entries, records, uid => uid)));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  expect(sheet).toContain('Ca 1 · Sáng');
  expect(sheet).toContain('Ca 2 · Chiều');
  expect(sheet).toContain('<c r="F2"><v>240</v></c>');
  expect(sheet).toContain('<c r="F3"><v>300</v></c>');
  expect(sheet).toContain('<c r="K2"><v>540</v></c>');
  expect(sheet).toContain('<c r="K3" t="inlineStr">');
  expect(sheet).toContain('<c r="K4"><v>480</v></c>');
  const filtered = strFromU8(unzipSync(workbook(timesheetRows(entries.slice(0, 1), records, uid => uid)))['xl/worksheets/sheet1.xml']);
  expect(filtered).toContain('<c r="K2"><v>240</v></c>');
});

it('tổng hợp tháng từ chi tiết và giữ ngày giờ ca đêm qua tháng trong ô Excel', () => {
  const night = assignmentFor(shift, 'u1', '2026-11-30', 2);
  const morning = assignmentFor({ ...shift, name: 'Sáng', start: '08:00', end: '12:00' }, 'u1', night.date);
  const missing = assignmentFor(shift, 'u1', day);
  const report = reconcileMonth({
    month: '2026-11', generatedAt: '2026-12-01T01:00:00.000Z',
    staff: [{ id: 'u1', name: 'Cùng tên', team: 'A', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'u2', name: 'Cùng tên', team: 'B', createdAt: '2026-01-01T00:00:00Z' }],
    assignments: [night, morning, missing],
    records: [calculate(night, night.startsAt, night.endsAt, true), calculate(morning, morning.startsAt, morning.endsAt)],
    pendingAdjustments: [{ id: missing.id, userId: 'u1', date: day }],
    approvedLeave: [{ userId: 'u1', date: '2026-11-29' }, { userId: 'u1', date: '2026-11-29' }],
  }, { team: 'A', employeeId: '' });
  expect(report.activePeriod).toBe(false);
  expect(report.employees).toMatchObject([{ id: 'u1', worked: 720, planned: 3, complete: 2, leaves: 1, flagged: 1 }]);
  expect(report.pendingRows).toMatchObject([{ status: 'Thiếu giờ vào', adjustment: 'Chờ điều chỉnh', worked: undefined }]);
  const files = unzipSync(monthlyWorkbook(report));
  expect(strFromU8(files['xl/workbook.xml'])).toContain('name="Tổng hợp tháng"');
  expect(strFromU8(files['xl/workbook.xml'])).toContain('name="Chi tiết đối soát"');
  const summary = strFromU8(files['xl/worksheets/sheet1.xml']);
  expect(summary).toContain('<c r="F6" s="4"><v>0.5</v></c>');
  expect(summary).toContain('Mã nhân viên');
  expect(summary).not.toContain('>u2<');
  const detail = strFromU8(files['xl/worksheets/sheet2.xml']);
  expect(detail).not.toContain('Mã nhân viên');
  expect(detail).not.toContain('Mã ca');
  expect(detail).not.toContain('>u1<');
  expect(detail).not.toContain(night.id);
  expect(detail).toContain('<autoFilter ref="A5:Q9"/>');
  expect(detail).toMatch(/r="B9"[^>]*><is><t[^>]*>Cùng tên</);
  expect(detail).toContain('<c r="D9"><v>2</v></c>');
  expect(detail).toContain('<c r="J6"/>');
  expect(detail).toContain('<c r="J9"><v>480</v></c>');
  expect(detail).toContain('Nghỉ đã duyệt');
  expect(detail).toContain('Đã điều chỉnh');
  const time = (cell: string) => Number(detail.match(new RegExp('r="' + cell + '" s="3"><v>([0-9.]+)'))?.[1]);
  expect(Math.floor(time('I9')) - Math.floor(time('H9'))).toBe(1);
});

it('cộng riêng giờ từng ca, đánh dấu vượt 120 phút và xuất thời gian nghỉ vào Excel', () => {
  const morning = assignmentFor({ id: 'first', name: 'Ca đầu', start: '06:00', end: '11:00', graceMinutes: 5,
    flex: { action: 'out', from: '10:30', to: '11:30' } }, 'u1', day);
  const middle = assignmentFor({ id: 'mid', name: 'Ca giữa', start: '13:00', end: '16:00', graceMinutes: 0,
    flex: { action: 'in', from: '12:30', to: '13:30' } }, 'u1', day, 2);
  const first = calculate(morning, morning.startsAt, instant(day, '10:50'));
  const middleAt = (at: string) => calculate(middle, instant(day, at), middle.endsAt);
  expect(flexibleBreakAfter(middle, morning, middleAt('12:50'), first)).toEqual({ minutes: 120, exceeded: false });
  expect(flexibleBreakAfter(middle, morning, middleAt('12:51'), first)).toEqual({ minutes: 121, exceeded: true });
  expect(flexibleBreakAfter(middle, morning, middleAt('12:51'), { ...first, checkOut: null })).toBeUndefined();
  expect(chooseAction([middle], [], instant(day, '13:30')).action).toBe('in');
  expect(chooseAction([middle], [], instant(day, '13:31')).action).toBeNull();
  const report = reconcileMonth({
    month: '2026-11', generatedAt: '2026-12-01T00:00:00.000Z',
    staff: [], assignments: [morning, middle], records: [first, middleAt('13:20')], pendingAdjustments: [], approvedLeave: [],
  }, { team: '', employeeId: '' });
  expect(report.employees).toMatchObject([{ worked: 450, flagged: 1 }]);
  expect(report.pendingRows).toMatchObject([{ id: middle.id, breakMinutes: 150, worked: 160, late: 0 }]);
  const detail = strFromU8(unzipSync(monthlyWorkbook(report))['xl/worksheets/sheet2.xml']);
  expect(detail).toContain('Nghỉ giữa ca quá 120 phút');
  expect(detail).toContain('<c r="Q7"><v>150</v></c>');
  const custom = { ...first, policy: { ...defaultAttendancePolicy, breakMinutes: 90 } };
  const updated = reconcileMonth({
    month: '2026-11', generatedAt: '2026-12-01T00:00:00.000Z',
    staff: [], assignments: [morning, middle], records: [custom, middleAt('12:30')], pendingAdjustments: [], approvedLeave: [],
  }, { team: '', employeeId: '' });
  expect(updated.pendingRows).toMatchObject([{ id: middle.id, breakMinutes: 100, worked: 210 }]);
  expect(strFromU8(unzipSync(monthlyWorkbook(updated))['xl/worksheets/sheet2.xml'])).toContain('Nghỉ giữa ca quá 90 phút');
});

