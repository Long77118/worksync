import { expect, it } from 'vitest';
import { attendanceView } from '../../apps/web/src/attendance-view';
import { assignmentFor, calculate, chooseAction, instant, openFirstShift } from '../../packages/shared/attendance';
import type { Assignment, Attendance } from '../../packages/types';

function view(assignments: Assignment[], records: Attendance[], now: string) {
  return attendanceView({ assignments, records, ...chooseAction(assignments, records, now) }, now);
}
const uid = 'u1';
const day = '2026-11-27';
const tomorrow = '2026-11-28';
const morning = assignmentFor({ id: 'm', name: 'Ca sáng', start: '08:00', end: '12:00', graceMinutes: 5 }, uid, day);
const afternoon = assignmentFor({ id: 'a', name: 'Ca chiều', start: '14:00', end: '18:00', graceMinutes: 5 }, uid, day, 2);
const night = assignmentFor({ id: 'n', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 5 }, uid, day, 3);

it('chỉ theo dõi ca đầu của ngày nhiều ca, không thay đổi ca đơn hoặc ca đêm hôm trước', () => {
  const row = calculate(morning, morning.startsAt, null);
  const now = instant(day, '12:15');
  expect(openFirstShift([morning], [row], now)).toBeUndefined();
  expect(openFirstShift([morning, afternoon], [], now)).toBeUndefined();
  expect(openFirstShift([night, afternoon, morning], [row], now)).toEqual({ shift: morning, row, next: afternoon });
  expect(openFirstShift([morning, afternoon], [{ ...row, checkOut: now }], now)).toBeUndefined();
  expect(openFirstShift([night, afternoon, morning], [row], instant(tomorrow, '01:00'))).toBeUndefined();
});

it('hiện biên nhận ca đã đóng cùng mốc mở chấm vào của ca sau', () => {
  const row = calculate(morning, morning.startsAt, morning.endsAt);
  expect(view([afternoon, morning], [row], instant(day, '12:15'))).toMatchObject({
    between: true, action: null, next: { shift: afternoon, opens: instant(day, '13:00') },
    receipt: { at: morning.endsAt, row }, completedMinutes: 240,
  });
});
it('giữ ca qua đêm với ngày công gốc và cung cấp đường điều chỉnh sau khi hết cửa sổ chấm', () => {
  const open = calculate(night, night.startsAt, null);
  expect(view([night], [open], instant(tomorrow, '05:45'))).toMatchObject({ action: 'out', current: { shift: night } });
  expect(view([night], [open], instant(tomorrow, '10:05'))).toMatchObject({ action: null, missing: [{ shift: night, status: 'missing-out' }] });
  const closed = calculate(night, night.startsAt, instant(tomorrow, '06:00'));
  expect(view([night], [closed], instant(tomorrow, '06:05'))).toMatchObject({ receipt: { row: closed }, completedMinutes: 0 });
});
