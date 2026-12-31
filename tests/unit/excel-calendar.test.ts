import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { assignmentFor, calculate, instant } from '../../packages/shared/attendance';
import type { MonthlyTimesheet } from '../../packages/types';
import { monthlyWorkbook } from '../../apps/web/src/excel';
import { attendanceCalendar, reconcileMonth } from '../../apps/web/src/timesheet-report';

const staff = [
  { id: 'u1', name: 'An', team: 'A', jobTitle: '=Kho & <Quầy>', createdAt: '2025-01-01T00:00:00Z' },
  { id: 'u2', name: 'An', team: 'B', createdAt: '2025-01-01T00:00:00Z' },
];
const report = (data: Partial<MonthlyTimesheet>, team = '') => reconcileMonth({
  month: '2027-01', generatedAt: instant('2027-02-01', '09:00'), staff,
  assignments: [], records: [], pendingAdjustments: [], approvedLeave: [], ...data,
}, { team, employeeId: '' });
const shift = (date: string, slot = 1, user = 'u1') => {
  const [start, end] = [['07:00', '11:00'], ['13:00', '17:00'], ['22:00', '06:00']][slot - 1];
  return assignmentFor({ id: 's' + slot, name: 'Ca ' + slot, start, end, graceMinutes: 0 }, user, date, slot);
};
const closed = (row: ReturnType<typeof shift>) => calculate(row, row.startsAt, row.endsAt);
const mark = (data: Partial<MonthlyTimesheet>) => attendanceCalendar(report(data)).rows[0].marks[0];

describe('Bảng chấm công theo ngày', () => {
  const date = '2027-01-01';
  const a = shift(date);
  const b = shift(date, 2);
  const leave = { userId: 'u1', date };
  it('chỉ đánh X khi đủ tất cả ca, ca đêm tính vào ngày bắt đầu dù sang tháng', () => {
    const assignments = [3, 1, 2].map(slot => shift('2027-01-31', slot));
    const records = assignments.map(closed);
    const grid = attendanceCalendar(report({ assignments, records }));
    expect(grid.rows[0].marks.filter(Boolean)).toEqual(['X']);
    expect(grid.rows[0].marks[30]).toBe('X');
    expect(grid.rows[1].marks.every(value => !value)).toBe(true);
    expect(mark({ assignments: [a, b], records: [closed(a), closed(b)] })).toBe('X');
    expect(mark({ assignments: [a, b], records: [closed(a)] })).toBe('!');
    expect(mark({ assignments: [a, b], records: [closed(b), calculate(a, a.startsAt, null)] })).toBe('!');
  });

  it('ưu tiên đối soát khi có đơn chờ, mất lịch hoặc trùng nghỉ đã duyệt', () => {
    const done = { assignments: [a], records: [closed(a)] };
    expect(mark({ ...done, pendingAdjustments: [{ ...leave, id: a.id }] })).toBe('!');
    expect(mark({ records: done.records })).toBe('!');
    expect(mark({ ...done, approvedLeave: [leave] })).toBe('!');
    expect(mark({ assignments: [a], approvedLeave: [leave] })).toBe('P');
    expect(mark({ approvedLeave: [leave] })).toBe('P');
    expect(mark({})).toBe('');
  });

  it('không chốt ngày khi còn ca chưa tới, xét ngày hiện tại theo giờ Việt Nam', () => {
    const before = instant('2026-12-31', '23:59');
    expect(mark({ generatedAt: before, approvedLeave: [leave] })).toBe('');
    expect(mark({ generatedAt: instant(date, '00:01'), approvedLeave: [leave] })).toBe('P');
    const noon = { generatedAt: instant(date, '12:00'), assignments: [a, b] };
    expect(mark({ ...noon, records: [closed(a)] })).toBe('');
    expect(mark({ ...noon, records: [calculate(a, a.startsAt, null)] })).toBe('!');
    expect(mark({ generatedAt: before, assignments: [a] })).toBe('');
  });

  it.each([
    ['2027-02', 28, 'AE'], ['2028-02', 29, 'AF'], ['2027-04', 30, 'AG'], ['2027-01', 31, 'AH'],
  ] as const)('xuất đúng số ngày, cột sau Z và thiết lập in cho %s', (month, count, end) => {
    const data = report({ month }, 'A');
    expect(attendanceCalendar(data).days).toHaveLength(count);
    const files = unzipSync(monthlyWorkbook(data));
    const book = strFromU8(files['xl/workbook.xml']);
    expect(book).toContain('name="Bảng chấm công" sheetId="3"');
    expect(book).toContain("localSheetId=\"2\">'Bảng chấm công'!$1:$6");
    const xml = strFromU8(files['xl/worksheets/sheet3.xml']);
    expect(xml).toContain('ref="A1:' + end + '1"');
    expect(xml).toContain('r="AA5"');
    expect(xml).toContain('r="' + end + '7"');
    expect(xml).not.toContain('r="A8"');
    expect(xml).toContain('topLeftCell="D7"');
    expect(xml).toContain('paperSize="9" orientation="landscape" fitToWidth="1"');
    expect(xml).toContain('=Kho &amp; &lt;Quầy&gt;');
    expect(xml).not.toContain('<f>');
    expect(xml).not.toContain('autoFilter');
  });

  it('tô đúng các Chủ nhật, không suy ra chức vụ hoặc ngày nghỉ từ nhóm và thứ', () => {
    const sunday = shift('2027-01-03', 1, 'u2');
    const data = report({ assignments: [sunday], records: [closed(sunday)], approvedLeave: [leave] });
    const { days, rows } = attendanceCalendar(data);
    expect(days[0].weekday).toBe('T6');
    expect(days.filter(d => d.weekday === 'CN').map(d => d.day)).toEqual(['03', '10', '17', '24', '31']);
    expect(rows[1].jobTitle).toBe('');
    const xml = strFromU8(unzipSync(monthlyWorkbook(data))['xl/worksheets/sheet3.xml']);
    expect(xml).toMatch(/r="D7"[^>]*><is><t[^>]*>P</);
    expect(xml).toMatch(/r="F8"[^>]*><is><t[^>]*>X</);
    expect(xml).toMatch(/r="C8" s="\d+"\/>/);
    const style = (cell: string) => xml.split('r="' + cell + '"')[1].split('s="')[1].split('"')[0];
    expect(style('F5')).toBe(style('AH6'));
    expect(style('F5')).not.toBe(style('E5'));
  });
});
