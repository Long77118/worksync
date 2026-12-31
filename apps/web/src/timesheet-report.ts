import { breakWarning } from '../../../packages/shared/attendance-policy';
import { assignmentKey, flexibleBreakAfter, monthDates, recordStatus, workDate } from '../../../packages/shared/attendance';
import type { MonthlyTimesheet } from '../../../packages/types';

export interface TimesheetScope { team: string; employeeId: string }

export function reconcileMonth(data: MonthlyTimesheet, scope: TimesheetScope) {
  const { from, to } = monthDates(data.month);
  const staff = new Map(data.staff.map(row => [row.id, row]));
  const peopleWithRows = new Set([
    ...data.assignments.map(row => row.userId), ...data.records.map(row => row.userId),
    ...data.pendingAdjustments.map(row => row.userId), ...data.approvedLeave.map(row => row.userId),
  ]);
  for (const id of peopleWithRows) {
    if (!staff.has(id)) staff.set(id, { id, name: id, team: '', createdAt: '' });
  }
  const employees = [...staff.values()].filter(person =>
    (!scope.team || person.team === scope.team) && (!scope.employeeId || person.id === scope.employeeId)
    && (peopleWithRows.has(person.id) || ((!person.createdAt || workDate(person.createdAt) <= to)
      && (!person.deletedAt || workDate(person.deletedAt) >= from))))
    .sort((a, b) => a.team.localeCompare(b.team, 'vi') || a.name.localeCompare(b.name, 'vi') || a.id.localeCompare(b.id));
  const selected = new Set(employees.map(person => person.id));
  const approved = new Map(data.approvedLeave.filter(row => selected.has(row.userId)).map(row => [assignmentKey(row.userId, row.date), row]));
  const records = new Map(data.records.map(row => [row.assignmentId, row]));
  const pending = new Map(data.pendingAdjustments.map(row => [row.id, row]));
  const assignments = new Map(data.assignments.map(row => [row.id, row]));
  const statusLabels = {
    closed: 'Đủ giờ vào/ra', working: 'Đang làm, chưa có giờ ra', scheduled: 'Chưa đến ca',
    'missing-in': 'Thiếu giờ vào', 'missing-out': 'Thiếu giờ ra',
  };
  const detail = Array.from(new Set([...assignments.keys(), ...records.keys(), ...pending.keys()])).flatMap(id => {
    const shift = assignments.get(id);
    const record = records.get(id);
    const request = pending.get(id);
    const source = shift ?? record ?? request;
    if (!source || !selected.has(source.userId)) return [];
    const onLeave = approved.has(assignmentKey(source.userId, source.date));
    if (onLeave && !record && !request) return [];
    const preceding = assignmentKey(source.userId, source.date);
    const status = shift ? recordStatus(record, shift, data.generatedAt, [], records.get(preceding)) : undefined;
    const rest = shift && flexibleBreakAfter(shift, assignments.get(preceding), record, records.get(preceding));
    const flagged = !shift || onLeave || Boolean(request) || Boolean(rest?.exceeded)
      || status === 'missing-in' || status === 'missing-out' || status === 'working';
    return [{
      id, userId: source.userId, date: source.date, slot: shift?.slot ?? (shift ? 1 : undefined),
      kind: 'shift' as const, planned: Boolean(shift), complete: Boolean(record?.checkIn && record.checkOut),
      name: shift?.name ?? record?.shiftName ?? '',
      startsAt: shift?.startsAt ?? record?.startsAt, endsAt: shift?.endsAt ?? record?.endsAt,
      checkIn: record?.checkIn, checkOut: record?.checkOut ?? undefined,
      worked: record?.checkOut ? record.workedMinutes : undefined, late: record?.lateMinutes,
      early: record?.checkOut ? record.earlyMinutes : undefined, overtime: record?.checkOut ? record.overtimeMinutes : undefined,
      status: (status ? statusLabels[status] : 'Thiếu lịch phân ca') + (onLeave ? ' · Trùng nghỉ đã duyệt' : '')
        + (rest?.exceeded ? ' · ' + breakWarning(records.get(preceding)) : ''),
      breakMinutes: rest?.minutes,
      adjustment: request ? 'Chờ điều chỉnh' : record?.adjusted ? 'Đã điều chỉnh' : '',
      flagged,
    }];
  });
  const leaveRows = [...approved.entries()].map(([id, row]) => ({
    ...row, id, kind: 'leave' as const, planned: false, complete: false, name: '', status: 'Nghỉ đã duyệt', adjustment: '', flagged: false,
    slot: undefined, startsAt: undefined, endsAt: undefined, checkIn: undefined, checkOut: undefined,
    worked: undefined, late: undefined, early: undefined, overtime: undefined, breakMinutes: undefined,
  }));
  const rows = [...detail, ...leaveRows].sort((a, b) => a.date.localeCompare(b.date)
    || (staff.get(a.userId)?.name ?? '').localeCompare(staff.get(b.userId)?.name ?? '', 'vi')
    || a.userId.localeCompare(b.userId) || (a.slot ?? 0) - (b.slot ?? 0) || a.id.localeCompare(b.id));
  const summaries = new Map(employees.map(person => [person.id, {
    ...person, planned: 0, complete: 0, worked: 0, late: 0, early: 0, overtime: 0, leaves: 0, flagged: 0,
  }]));
  for (const row of rows) {
    const summary = summaries.get(row.userId)!;
    summary.planned += Number(row.planned);
    summary.complete += Number(row.complete);
    summary.worked += row.worked ?? 0;
    summary.late += row.late ?? 0;
    summary.early += row.early ?? 0;
    summary.overtime += row.overtime ?? 0;
    summary.leaves += Number(row.kind === 'leave');
    summary.flagged += Number(row.flagged);
  }
  const pendingRows = rows.filter(row => row.flagged);
  return {
    ...data, ...scope, from, to, staff, rows, employees: [...summaries.values()], pendingRows,
    plannedCount: detail.filter(row => row.planned).length,
    activePeriod: workDate(data.generatedAt) <= to,
  };
}

export type ReconciledMonth = ReturnType<typeof reconcileMonth>;

type DayMark = 'X' | 'P' | '!' | '';
type MonthRow = ReconciledMonth['rows'][number];

function dayMark(rows: MonthRow[]): DayMark {
  if (rows.some(row => row.flagged)) return '!';
  if (rows.some(row => row.kind === 'leave')) return 'P';
  return rows.length > 0 && rows.every(row => row.complete) ? 'X' : '';
}

export function attendanceCalendar(report: ReconciledMonth) {
  const today = workDate(report.generatedAt);
  const byDay = new Map<string, MonthRow[]>();
  for (const row of report.rows) {
    if (row.date > today) continue;
    const key = assignmentKey(row.userId, row.date);
    const group = byDay.get(key) ?? [];
    group.push(row);
    byDay.set(key, group);
  }
  const days = Array.from({ length: Number(report.to.slice(-2)) }, (_, index) => {
    const day = String(index + 1).padStart(2, '0');
    const date = report.month + '-' + day;
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
    return { date, day, weekday: weekday ? 'T' + (weekday + 1) : 'CN' };
  });
  const rows = report.employees.map(person => ({
    name: person.name, jobTitle: person.jobTitle ?? '',
    marks: days.map(({ date }) => dayMark(byDay.get(assignmentKey(person.id, date)) ?? [])),
  }));
  return { days, rows };
}
