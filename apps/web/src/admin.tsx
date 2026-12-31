import { useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Download, Pencil, Plus, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import type {
  AdminSnapshot, Assignment, Attendance, AttendanceRequest, Audit as AuditRow, DeviceRequest, DeviceView, LeaveRequest, PasswordResetResult, Session, Shift, User,
} from '../../../packages/types';
import { employeePasswordMin, normalizePhone, passwordMax } from '../../../packages/shared/accounts';
import { breakWarning } from '../../../packages/shared/attendance-policy';
import { adjustmentBaseVersion, assignmentKey, assignmentSlots, dayOffset, duration, flexibleBreakAfter, monthDates, workDate } from '../../../packages/shared/attendance';
import { actionButton, deleteButton, EditSection, editButton, textField } from './admin-controls';
import { adjustmentFields, adjustmentInput, asDateTime, reasonField } from './adjustment-form';
import type { Client } from './client';
import { errorText, UIError } from './client';
import { AttendancePolicySettings } from './attendance-policy';
import { FixedSchedule } from './fixed-schedule';
import { MonthlyTimesheetExport } from './monthly-timesheet';
import { AdminNotifications } from './notifications';
import { RotationSettings } from './rotations';
import { auditLabel, Overview, Person, personName, Status, statusFor, statusLabel } from './overview';
import { asText, Badge, dd, flexWindowLabel, hm, type ModalContent, Notice, PageTitle, queryDays, shiftLabel, shiftTemplateLabel, Table } from './ui';

interface Props {
  page: string; client: Client; data: AdminSnapshot; session: Session; navigate(page: string): void;
  open(content: ModalContent): void; notify(message: string, error?: boolean): void;
  range: { from: string; to: string }; setRange(range: { from: string; to: string }): void; loading: boolean; refresh(): void;
}
const employeeOptions = (staff: User[]) => staff.map(u => ({ value: u.id, label: u.name }));
const employeeId = (value: FormData) => asText(value, 'userId');
function EmployeeList({ client, data, open }: Props) {
  const [query, setQuery] = useState('');
  const change = (u?: User) => open({
    title: u ? 'Chỉnh sửa nhân viên' : 'Tạo tài khoản nhân viên',
    submit: u ? 'Lưu thay đổi' : 'Tạo tài khoản',
    fields: [
      textField('name', 'Họ và tên', u?.name), textField('team', 'Bộ phận', u?.team),
      { ...textField('jobTitle', 'Chức vụ (tùy chọn)', u?.jobTitle), required: false, placeholder: 'Ví dụ Quản lý kho' },
      ...(u ? [{ name: 'enabled', label: 'Tài khoản đang hoạt động', type: 'checkbox', value: u.enabled }]
        : [{ name: 'phone', label: 'Số điện thoại', type: 'tel', placeholder: '0912345678 hoặc +84912345678', maxLength: 40 },
          { name: 'password', label: 'Mật khẩu ban đầu', type: 'password', minLength: employeePasswordMin, maxLength: passwordMax,
            placeholder: 'Tối thiểu ' + employeePasswordMin + ' ký tự' }]),
    ],
    run: async form => {
      const base = { name: asText(form, 'name'), team: asText(form, 'team'), jobTitle: asText(form, 'jobTitle').trim() };
      if (u) await client.call('/admin/employees/' + u.id, 'PUT', { ...base, enabled: form.has('enabled') });
      else {
        const phone = normalizePhone(asText(form, 'phone'));
        if (!phone) throw new UIError('Hãy nhập số điện thoại hợp lệ, ví dụ 0912345678 hoặc +84912345678.');
        await client.call('/admin/employees', 'POST', { ...base, phone, password: asText(form, 'password') });
      }
    },
  });
  const resetPassword = (u: User) => {
    let operationId = crypto.randomUUID();
    let submitted: string | undefined;
    open({
      title: 'Đặt lại mật khẩu',
      note: 'Đặt mật khẩu mới cho ' + u.name + ' (' + u.phone + '). Nhân viên sẽ phải đăng nhập lại.',
      submit: 'Đặt lại mật khẩu',
      success: 'Đã đặt lại mật khẩu cho ' + u.name + '.',
      fields: [
        { name: 'password', label: 'Mật khẩu mới', type: 'password', autoComplete: 'new-password', minLength: employeePasswordMin, maxLength: passwordMax },
        { name: 'confirmPassword', label: 'Nhập lại mật khẩu mới', type: 'password', autoComplete: 'new-password', minLength: employeePasswordMin, maxLength: passwordMax },
      ],
      run: async form => {
        const password = asText(form, 'password');
        if (password !== asText(form, 'confirmPassword')) throw new UIError('Hai mật khẩu chưa khớp.');
        if (submitted !== undefined && submitted !== password) operationId = crypto.randomUUID();
        submitted = password;
        const { status } = await client.call<PasswordResetResult>('/admin/employees/' + u.id + '/reset-password', 'POST', { password, operationId });
        if (status === 'audit_pending') throw new UIError('Firebase đã đổi mật khẩu. Nhật ký đang chờ đồng bộ. Giữ nguyên mật khẩu và thử lại sau khoảng 30 giây để hoàn tất.');
        if (status === 'checking') throw new UIError('Đang chờ xác nhận từ Firebase. Giữ nguyên mật khẩu và thử lại sau khoảng 30 giây.');
        if (status === 'previous_confirmed') throw new UIError('Đã đồng bộ lần đặt mật khẩu trước. Mật khẩu vừa nhập chưa được áp dụng. Bấm lại nếu muốn áp dụng mật khẩu này.');
        if (status === 'retry') throw new UIError('Đã kết thúc yêu cầu cũ chưa được xác nhận. Bấm lại để gửi yêu cầu hiện tại.');
      },
    });
  };
  const remove = (u: User) => open({
    title: 'Xóa nhân viên', submit: 'Xóa nhân viên', danger: true, fields: [],
    note: 'Xóa ' + u.name + ' khỏi danh sách và thu hồi quyền đăng nhập. Lịch đã phân và lịch sử chấm công vẫn dùng được để đối soát.',
    run: async () => { await client.call('/admin/employees/' + u.id, 'DELETE'); },
  });
  const search = query.trim().toLocaleLowerCase('vi');
  const phoneSearch = normalizePhone(search);
  const staff = data.staff.filter(u => !u.deletedAt);
  const filtered = staff.filter(u => (phoneSearch !== null && u.phone === phoneSearch)
    || [u.name, u.phone, u.email, u.team, u.jobTitle].join(' ').toLocaleLowerCase('vi').includes(search));
  return <>
    <PageTitle title="Nhân viên" subtitle="Quản lý tài khoản và quyền truy cập của nhân viên."><button className="button primary" onClick={() => change()}><Plus size={17} /> Thêm nhân viên</button></PageTitle>
    <EditSection title="Danh sách nhân viên" subtitle={staff.length + ' tài khoản'}
      action={<label className="search"><Search size={17} /><input aria-label="Tìm nhân viên" placeholder="Tìm nhân viên" value={query} onChange={e => setQuery(e.target.value)} /></label>}>
      <Table mobileCards headers={['Họ và tên', 'Chức vụ', 'Tài khoản', 'Trạng thái', 'Ngày tạo', 'Thao tác']} rows={filtered.map((u, i) => ({
        key: u.id, cells: [<Person user={u} fallback={u.name} index={i} />, u.jobTitle || '—', u.phone ?? u.email ?? '—',
          <Badge tone={u.deletionRequestedAt ? 'amber' : u.enabled ? 'green' : 'gray'}>
            {u.deletionRequestedAt ? 'Đang xóa' : u.enabled ? 'Hoạt động' : 'Vô hiệu hóa'}</Badge>,
          dd(u.createdAt), <div className="inline-actions">
            {!u.deletionRequestedAt && editButton('Sửa ' + u.name, () => change(u))}
            {u.phone && !u.deletionRequestedAt && actionButton('Đặt lại mật khẩu', () => resetPassword(u))}
            {deleteButton('Xóa nhân viên ' + u.name, () => remove(u))}
          </div>],
      }))} empty="Không tìm thấy nhân viên." />
    </EditSection>
  </>;
}
function DeviceList({ client, data, open, navigate }: Props) {
  const revoke = (d: DeviceView) => open({
    title: 'Thu hồi thiết bị', note: d.label + ' sẽ mất quyền chấm công ngay sau khi thu hồi.', fields: [reasonField], danger: true, submit: 'Thu hồi',
    run: async form => { await client.call('/admin/devices/' + d.id + '/revoke', 'POST', { reason: asText(form, 'reason') }); },
  });
  const states = { active: ['green', 'Đang hoạt động'], pending: ['amber', 'Chờ duyệt'], rejected: ['rose', 'Đã từ chối'], revoked: ['gray', 'Đã thu hồi'] };
  return <>
    <PageTitle title="Thiết bị" subtitle="Theo dõi các trình duyệt và passkey đã đăng ký."><button className="button primary" onClick={() => navigate('approvals')}><ShieldCheck size={17} /> Duyệt thiết bị</button></PageTitle>
    <EditSection title="Thiết bị đã đăng ký">
      <Table mobileCards headers={['Thiết bị', 'Nhân viên', 'Passkey', 'Đăng ký', 'Trạng thái', 'Thao tác']} rows={data.devices.map(d => ({
        key: d.id, cells: [<div className="stack-cell"><b>{d.label}</b>{d.collision && <small className="attention">Tín hiệu trùng · cần kiểm tra</small>}</div>,
          personName(data.staff, d.userId), d.credentialType === 'multiDevice' ? (d.backedUp ? 'Đã đồng bộ' : 'Có thể đồng bộ') : 'Một trình xác thực',
          dd(d.createdAt), <Badge tone={states[d.state][0]}>{states[d.state][1]}</Badge>,
          d.state === 'active' ? actionButton('Thu hồi', () => revoke(d)) : d.state === 'pending' ? actionButton('Xem yêu cầu', () => navigate('approvals')) : '—'],
      }))} />
    </EditSection>
  </>;
}
function AssignmentPreview({ client, userId, date, range, assignments, template, slot }: {
  client: Client; userId: string; date: string; range: Props['range']; assignments: Assignment[]; template?: Shift; slot: number;
}) {
  const [remote, setRemote] = useState<{ date: string; rows: Assignment[] | null }>();
  const local = date >= range.from && date <= range.to;
  useEffect(() => {
    if (!userId || !date || local) return;
    let live = true;
    void client.call<AdminSnapshot>('/admin/snapshot?' + queryDays({ from: date, to: date })).then(data => {
      if (live) setRemote({ date, rows: data.assignments });
    }).catch(() => { if (live) setRemote({ date, rows: null }); });
    return () => { live = false; };
  }, [client, date, local, userId]);
  if (!userId || !date) return null;
  const rows = local ? assignments : remote?.date === date ? remote.rows : undefined;
  const forDay = rows?.filter(row => row.date === date && row.userId === userId);
  return <div className="assignment-preview" aria-live="polite">
    <strong>Lịch trong ngày</strong>
    {rows === undefined ? <p>Đang tải lịch…</p> : rows === null ? <p>Chưa tải được lịch ngày này.</p>
      : <ul>{assignmentSlots.map(position => {
        const existing = forDay?.find(row => (row.slot ?? 1) === position);
        return <li key={position}><span>Ca {position}{position === slot ? ' (đang chọn)' : ''}</span>
          <strong>{existing ? existing.name + ' · ' + hm(existing.startsAt) + '–' + hm(existing.endsAt) : 'Còn trống'}</strong></li>;
      })}</ul>}
    {template && <p>Mẫu đã chọn: {template.start}–{template.end}{template.end < template.start ? ' hôm sau' : ''}.</p>}
  </div>;
}
function Shifts({ client, data, open, session, range, setRange, refresh }: Props) {
  const today = workDate(session.now);
  const [date, setDate] = useState(today);
  const [scheduleVersion, setScheduleVersion] = useState(0);
  const change = (shift?: Shift) => open({
    title: shift ? 'Sửa mẫu ca' : 'Tạo mẫu ca',
    fields: [textField('name', 'Tên ca', shift?.name), { name: 'start', label: 'Giờ bắt đầu', type: 'time', value: shift?.start ?? '08:00' },
      { name: 'end', label: 'Giờ kết thúc', type: 'time', value: shift?.end ?? '17:00' },
      { name: 'grace', label: 'Dung sai đi trễ (phút)', type: 'number', value: shift?.graceMinutes ?? 5 },
      ...(data.settings.flexibleBreakEnabled || shift?.flex ? [
        { name: 'flexAction', label: 'Khung linh hoạt', required: false, value: shift?.flex?.action, emptyOption: 'Giờ cố định', options: [
          { value: 'out', label: 'Ra ca đầu (ca 1)' }, { value: 'in', label: 'Vào ca giữa (ca 2)' },
        ] },
        { name: 'flexFrom', label: 'Khung linh hoạt từ', type: 'time', required: false, value: shift?.flex?.byPunch ? undefined : shift?.flex?.from },
        { name: 'flexTo', label: 'Khung linh hoạt đến', type: 'time', required: false, value: shift?.flex?.byPunch ? undefined : shift?.flex?.to },
      ] : [])],
    note: data.settings.flexibleBreakEnabled || shift?.flex
      ? 'Có thể để trống cả hai ô giờ để tính nghỉ từ lượt chấm thực tế. Nếu đặt khung, hãy nhập đủ hai giờ trong ngày và bao gồm giờ theo lịch.'
      : 'Giờ kết thúc sớm hơn giờ bắt đầu sẽ được tính sang ngày hôm sau.',
    run: async form => {
      const action = asText(form, 'flexAction');
      const from = asText(form, 'flexFrom');
      const to = asText(form, 'flexTo');
      if (action && Boolean(from) !== Boolean(to)) throw new UIError('Hãy nhập đủ hai giờ hoặc để trống cả hai ô.');
      await client.call('/admin/shifts' + (shift ? '/' + shift.id : ''), shift ? 'PUT' : 'POST', {
        name: asText(form, 'name'), start: asText(form, 'start'), end: asText(form, 'end'), graceMinutes: Number(asText(form, 'grace')),
        ...(action && { flex: { action, ...(from && to && { from, to }) } }),
      });
    },
  });
  const removeTemplate = (shift: Shift) => open({
    title: 'Xóa mẫu ca', submit: 'Xóa mẫu ca', danger: true, fields: [],
    note: 'Xóa mẫu ' + shift.name + ' khỏi danh sách mẫu. Các ca đã phân vẫn giữ tên, giờ và dung sai đã lưu.',
    run: async () => { await client.call('/admin/shifts/' + shift.id, 'DELETE'); },
  });
  const assign = (a?: Assignment) => open({
    title: a ? 'Cập nhật phân ca' : 'Phân ca cho nhân viên',
    alternate: a ? undefined : { label: 'Lặp theo ngày trong tuần', select: fixedSchedule },
    note: a ? personName(data.staff, a.userId) + ' · ' + dd(a.date) + ' · ' + shiftLabel(a) : undefined,
    fields: [...(a ? [] : [
      { name: 'userId', label: 'Nhân viên', options: employeeOptions(data.staff.filter(u => u.enabled)) },
      { name: 'date', label: 'Ngày bắt đầu ca', type: 'date', value: date },
      { name: 'slot', label: 'Thứ tự ca', value: 1, options: assignmentSlots.map(slot => ({ value: String(slot), label: 'Ca ' + slot })) },
    ]),
      { name: 'shiftId', label: 'Mẫu ca', options: data.shifts.map(s => ({ label: shiftTemplateLabel(s), value: s.id })), value: a?.shiftId }],
    preview: form => <AssignmentPreview client={client} userId={a?.userId ?? employeeId(form)} date={a?.date ?? asText(form, 'date')}
      range={range} assignments={data.assignments} template={data.shifts.find(shift => shift.id === asText(form, 'shiftId'))}
      slot={a?.slot ?? Number(asText(form, 'slot'))} />,
    run: async form => {
      const date = a?.date ?? asText(form, 'date');
      const userId = a?.userId ?? employeeId(form);
      const slot = a ? a.slot ?? 1 : Number(asText(form, 'slot'));
      await client.call('/admin/assignments', 'POST', { userId, date, shiftId: asText(form, 'shiftId'), slot, createOnly: !a });
      selectDate(date);
    },
  });
  function fixedSchedule() {
    open({
      title: 'Lặp theo ngày trong tuần',
      alternate: { label: 'Phân ca một ngày', select: () => assign() },
      custom: setBusy => <FixedSchedule client={client} today={today} startDate={date >= today ? date : today}
        shifts={data.shifts} staff={data.staff} setBusy={setBusy} saved={day => {
          selectDate(day); setScheduleVersion(value => value + 1); refresh();
        }} />,
    });
  }
  function selectDate(value: string) {
    setDate(value);
    if (value && (value < range.from || value > range.to)) setRange({ from: value, to: value });
  }
  const remove = (a: Assignment) => open({
    title: 'Gỡ ca đã phân', note: a.name + ' · ' + personName(data.staff, a.userId) + ' · ' + dd(a.date), fields: [],
    danger: true, submit: 'Gỡ ca', run: async () => { await client.call('/admin/assignments/' + a.id, 'DELETE'); },
  });
  return <>
    <PageTitle title="Ca làm việc" subtitle="Thiết lập mẫu ca và phân lịch cho nhân viên."><button className="button primary" onClick={() => assign()}><CalendarDays size={17} /> Phân ca</button></PageTitle>
    <RotationSettings client={client} staff={data.staff} shifts={data.shifts} today={today} done={refresh} revision={scheduleVersion} />
    <EditSection title="Mẫu ca làm việc" action={<button className="button" onClick={() => change()}><Plus size={17} /> Tạo mẫu ca</button>}>
      <Table mobileCards headers={['Tên ca', 'Bắt đầu', 'Kết thúc', 'Dung sai', 'Thao tác']} rows={data.shifts.map(s => ({
        key: s.id, cells: [<b>{s.name}</b>, s.start, s.end + (s.end < s.start ? ' · hôm sau' : ''), s.graceMinutes + ' phút',
          <div className="inline-actions">
            {editButton('Sửa ' + s.name, () => change(s))}
            {deleteButton('Xóa mẫu ca ' + s.name, () => removeTemplate(s))}
          </div>],
      }))} />
    </EditSection>
    <EditSection title="Lịch đã phân" action={<input type="date" aria-label="Ngày làm việc" value={date} onChange={event => selectDate(event.target.value)} />}>
      <Table mobileCards headers={['Nhân viên', 'Ca làm việc', 'Bắt đầu', 'Kết thúc', 'Thao tác']} rows={data.assignments.filter(a => a.date === date).map(a => ({
        key: a.id, cells: [personName(data.staff, a.userId), <div className="stack-cell"><b>{shiftLabel(a)}</b>{a.flex && <small>{flexWindowLabel(a)}</small>}</div>, hm(a.startsAt), hm(a.endsAt),
          <div className="inline-actions">{editButton('Sửa ca', () => assign(a))}
            <button className="icon-button" aria-label="Gỡ ca" title="Gỡ ca" onClick={() => remove(a)}><X size={16} /></button></div>],
      }))} empty="Chưa có ca trong ngày đang chọn." />
    </EditSection>
  </>;
}
const attendancePageSize = 20;
function AttendancePage({ page, data, session, range, setRange, open, client, notify, loading }: Props) {
  const [person, setPerson] = useState('');
  const [status, setStatus] = useState('');
  const [day, setDay] = useState(page === 'attendance' ? workDate(session.now) : '');
  const [month, setMonth] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [exporting, setExporting] = useState(false);
  const worksheet = page === 'timesheet';
  const index = new Map(data.attendance.map(r => [r.assignmentId, r]));
  function filteredRows(snapshot: AdminSnapshot, records: ReadonlyMap<string, Attendance>, now: string) {
    const byShift = new Map(snapshot.assignments.map(shift => [shift.id, shift]));
    return snapshot.assignments.map(shift => {
      const row = records.get(shift.id);
      const preceding = assignmentKey(shift.userId, shift.date);
      const before = records.get(preceding);
      const longBreak = flexibleBreakAfter(shift, byShift.get(preceding), row, before)?.exceeded
        ? breakWarning(before) : undefined;
      return { shift, row, longBreak, code: statusFor(shift, records, now) };
    }).filter(({ shift, row, code, longBreak }) => shift.date >= range.from && shift.date <= range.to && (!person || shift.userId === person)
    && (!status || code === status || (status === 'closed' && row?.checkOut) || (status === 'working' && code === 'late' && !row?.checkOut)
      || (status === 'long-break' && longBreak))
    && (!month || shift.date.startsWith(month)) && (!day || shift.date === day))
    .sort((a, b) => b.shift.date.localeCompare(a.shift.date)
      || personName(snapshot.staff, a.shift.userId).localeCompare(personName(snapshot.staff, b.shift.userId), 'vi')
      || a.shift.startsAt.localeCompare(b.shift.startsAt));
  }
  const rows = filteredRows(data, index, session.now);
  const pages = Math.max(1, Math.ceil(rows.length / attendancePageSize));
  const currentPage = Math.min(pageNumber, pages);
  const startAt = (currentPage - 1) * attendancePageSize;
  const shown = rows.slice(startAt, startAt + attendancePageSize);
  const scopeLabel = day ? dd(day) : month ? 'tháng ' + month.slice(5) + '/' + month.slice(0, 4) : dd(range.from) + ' – ' + dd(range.to);
  const adjust = (shift?: Assignment, row?: Attendance) => {
    const shifts = shift ? [shift] : rows.map(r => r.shift);
    open({
      title: 'Điều chỉnh bảng công', submit: 'Ghi điều chỉnh',
      fields: adjustmentFields(shifts.map(a => ({
        value: a.id, label: personName(data.staff, a.userId) + ' · ' + dd(a.date) + ' · ' + shiftLabel(a),
      })), row),
      run: async form => {
        const input = adjustmentInput(form);
        const target = shifts.find(a => a.id === input.assignmentId);
        if (!target) throw new UIError('Hãy chọn ca làm việc cần điều chỉnh.');
        const prior = index.get(target.id);
        if (row && asText(form, 'checkIn') === asDateTime(row.checkIn)) input.checkIn = row.checkIn;
        if (row && asText(form, 'checkOut') === asDateTime(row.checkOut)) input.checkOut = row.checkOut;
        await client.call('/admin/attendance/' + target.userId, 'PUT', {
          ...input, expected: prior ? { checkIn: prior.checkIn, checkOut: prior.checkOut } : null,
        });
      },
    });
  };
  const remove = (shift: Assignment, row: Attendance) => {
    const pending = data.attendanceRequests.some(request => request.id === shift.id && request.status === 'pending');
    open({
      title: 'Xóa bản ghi chấm công', submit: 'Xóa bản ghi', danger: true,
      note: 'Xóa giờ chấm công của ' + personName(data.staff, shift.userId) + ' · ' + dd(shift.date) + ' · ' + shiftLabel(shift) + '.'
        + (pending ? ' Yêu cầu điều chỉnh đang chờ của ca này sẽ được từ chối.' : ''),
      fields: [reasonField], success: 'Đã xóa bản ghi chấm công.',
      run: async form => {
        await client.call('/admin/attendance/' + shift.id, 'DELETE', {
          reason: asText(form, 'reason'), expected: { checkIn: row.checkIn, checkOut: row.checkOut },
        });
      },
    });
  };
  const reschedule = (shift: Assignment) => open({
    title: 'Đổi ngày ca làm',
    submit: 'Chuyển ca',
    note: personName(data.staff, shift.userId) + ' · ' + dd(shift.date) + ' · ' + shiftLabel(shift)
      + ' (' + hm(shift.startsAt) + '–' + hm(shift.endsAt) + ')',
    fields: [{ name: 'date', label: 'Ngày mới', type: 'date' }],
    success: 'Đã chuyển ca sang ngày mới.',
    run: async form => {
      const date = asText(form, 'date');
      const moved = await client.call<Assignment>('/admin/assignments/' + shift.id + '/reschedule', 'POST', {
        date, expected: adjustmentBaseVersion(shift, null),
      });
      setStatus('');
      filterDay(moved.date);
    },
  });
  function filterDay(value: string) {
    setDay(value);
    setMonth('');
    setPageNumber(1);
    setRange(value ? { from: value, to: value } : { from: dayOffset(workDate(session.now), -30), to: workDate(session.now) });
  }
  function filterMonth(value: string) {
    setMonth(value); setDay('');
    setPageNumber(1);
    setRange(value ? monthDates(value) : { from: dayOffset(workDate(session.now), -30), to: workDate(session.now) });
  }
  async function exportExcel() {
    setExporting(true);
    try {
      const [fresh, current, { saveWorkbook, timesheetRows, workbook }] = await Promise.all([
        client.call<AdminSnapshot>('/admin/snapshot?' + queryDays(range)), client.call<Session>('/session'), import('./excel'),
      ]);
      const selected = filteredRows(fresh, new Map(fresh.attendance.map(row => [row.assignmentId, row])), current.now);
      if (!selected.length) throw new UIError('Không còn ca phù hợp với bộ lọc để xuất.');
      const file = workbook(timesheetRows(selected.map(({ shift, code, longBreak }) => ({
        shift, status: statusLabel[code][1] + (longBreak ? ' · ' + longBreak : ''),
      })),
        fresh.attendance, uid => fresh.staff.find(user => user.id === uid)?.name ?? uid));
      saveWorkbook(file, 'WorkSync-BangCong-Loc-' + range.from + '_' + range.to + '.xlsx');
      notify('Đã xuất ' + selected.length + ' ca trong phạm vi đã lọc.');
    } catch (error) { notify(errorText(error), true); }
    finally { setExporting(false); }
  }
  return <>
    <PageTitle title={worksheet ? 'Bảng công' : 'Chấm công'} subtitle={worksheet ? 'Đối chiếu giờ làm và xuất dữ liệu theo bộ lọc.' : 'Theo dõi các lượt vào ca, ra ca và ca thiếu chấm công.'}>
      {worksheet && <button className="button" disabled={!rows.length || loading || exporting} onClick={() => void exportExcel()}><Download size={17} />
        {exporting ? 'Đang xuất…' : 'Xuất kết quả đang lọc'}</button>}
      {worksheet && <button className="button primary" disabled={!rows.length || loading} onClick={() => adjust()}><Pencil size={16} /> Điều chỉnh</button>}
    </PageTitle>
    {worksheet && <MonthlyTimesheetExport client={client} now={session.now} staff={data.staff} notify={notify} />}
    <section className="card admin-records"><div className="filters">
      <label>Ngày <input type="date" value={day} onChange={e => filterDay(e.target.value)} /></label>
      <label>Tháng <input type="month" value={month} onChange={e => filterMonth(e.target.value)} /></label>
      <select aria-label="Lọc theo nhân viên" value={person} onChange={e => { setPerson(e.target.value); setPageNumber(1); }}><option value="">Tất cả nhân viên</option>
        {data.staff.map(u => <option value={u.id} key={u.id}>{u.name}</option>)}</select>
      <select aria-label="Lọc theo trạng thái" value={status} onChange={e => { setStatus(e.target.value); setPageNumber(1); }}><option value="">Mọi trạng thái</option>
        {Object.entries(statusLabel).map(([value, [, label]]) => <option value={value} key={value}>{label}</option>)}
        <option value="long-break">Nghỉ quá thời gian quy định</option></select>
      {day || month || person || status ? <button className="button button-sm" onClick={() => {
        setDay(''); setMonth(''); setPerson(''); setStatus('');
        setPageNumber(1);
        setRange({ from: dayOffset(workDate(session.now), -30), to: workDate(session.now) });
      }}>Xóa bộ lọc</button> : null}
    </div>
    <div className="admin-result-summary" aria-live="polite"><strong>{loading ? 'Đang tải bảng công…' : rows.length + ' ca'}</strong>
      <span>{scopeLabel}{worksheet && !loading && rows.length > 0 ? ' · Excel gồm tất cả ca trong bộ lọc' : ''}</span></div>
    <Table mobileCards headers={['Nhân viên', 'Ngày', 'Ca làm', 'Giờ vào', 'Giờ ra', 'Số giờ', 'Trạng thái', 'Thao tác']}
      rows={shown.map(({ shift, row, code, longBreak }, i) => ({
        key: shift.id, cells: [<Person user={data.staff.find(u => u.id === shift.userId)} fallback={shift.userId} index={i} />,
          dd(shift.date), shiftLabel(shift), hm(row?.checkIn), hm(row?.checkOut),
          row?.checkOut ? <div className="stack-cell"><b>{duration(row.workedMinutes)}</b>{row.earlyMinutes > 0 && <small>Về sớm {row.earlyMinutes}p</small>}{row.overtimeMinutes > 0 && <small>Tăng ca {row.overtimeMinutes}p</small>}</div> : '—',
          <div className="stack-cell"><Status code={code} />{longBreak && <Badge tone="amber">{longBreak}</Badge>}</div>, <div className="inline-actions attendance-actions">
            <button className="button button-sm" disabled={loading} onClick={() => adjust(shift, row)}><Pencil size={14} />
              {worksheet ? 'Điều chỉnh' : row ? 'Sửa giờ' : 'Ghi giờ'}</button>
            {row && <button className="button button-sm" disabled={loading} onClick={() => remove(shift, row)}><Trash2 size={14} /> Xóa bản ghi</button>}
            {!worksheet && !row && <button className="button button-sm" disabled={loading} onClick={() => reschedule(shift)}><CalendarDays size={14} /> Đổi ngày</button>}
          </div>],
      }))} empty="Không có ca phù hợp với bộ lọc." />
    {pages > 1 && <div className="admin-pagination" aria-label="Phân trang bảng công">
      <span>{startAt + 1}–{startAt + shown.length} / {rows.length} ca</span>
      <div className="inline-actions">
        <button className="icon-button" aria-label="Trang trước" disabled={currentPage === 1} onClick={() => setPageNumber(currentPage - 1)}><ChevronLeft size={19} /></button>
        <span>Trang {currentPage}/{pages}</span>
        <button className="icon-button" aria-label="Trang sau" disabled={currentPage === pages} onClick={() => setPageNumber(currentPage + 1)}><ChevronRight size={19} /></button>
      </div></div>}
    </section>
  </>;
}
function Approvals({ client, data, open }: Props) {
  const assignments = new Map(data.assignments.map(shift => [shift.id, shift]));
  const [scope, setScope] = useState<'pending' | 'all'>('pending');
  const deviceRequests = [...data.deviceRequests].filter(row => scope === 'all' || row.status === 'pending')
    .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt.localeCompare(a.createdAt));
  const attendanceRequests = [...data.attendanceRequests].filter(row => scope === 'all' || row.status === 'pending')
    .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt.localeCompare(a.createdAt));
  const leaveRequests = data.leaveRequests.filter(row => scope === 'all' || row.status === 'pending')
    .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt.localeCompare(a.createdAt));
  const pending = [...data.deviceRequests, ...data.attendanceRequests, ...data.leaveRequests].filter(row => row.status === 'pending').length;
  const decision = (type: 'device' | 'attendance' | 'leave', row: DeviceRequest | AttendanceRequest | LeaveRequest, approve: boolean) => open({
    title: (approve ? 'Duyệt ' : 'Từ chối ') + { device: 'thiết bị', attendance: 'điều chỉnh', leave: 'đơn nghỉ' }[type],
    note: type === 'leave' && 'date' in row
      ? personName(data.staff, row.userId) + ' · ' + dd(row.date) + ' · ' + row.reason
        + (approve ? ' WorkSync sẽ bỏ ngày này khi tính lượt A/B. Các ca phân tay được quản lý trong Ca làm việc.' : '')
      : row.reason + (type === 'device' && approve ? ' Việc duyệt sẽ thu hồi thiết bị đang hoạt động của nhân viên.' : ''),
    fields: [reasonField], submit: approve ? 'Phê duyệt' : 'Từ chối', danger: !approve,
    success: approve ? 'Đã duyệt yêu cầu.' : 'Đã từ chối yêu cầu.',
    run: async form => {
      await client.call('/admin/' + type + '-requests/' + row.id, 'POST', {
        approve, reason: asText(form, 'reason'), ...(type === 'leave' ? { expectedCreatedAt: row.createdAt } : {}),
      });
    },
  });
  const badge = (value: string) => <Badge tone={value === 'pending' ? 'amber' : value === 'approved' ? 'green' : 'rose'}>
    {value === 'pending' ? 'Chờ duyệt' : value === 'approved' ? 'Đã duyệt' : 'Đã từ chối'}</Badge>;
  const controls = (type: 'device' | 'attendance' | 'leave', row: DeviceRequest | AttendanceRequest | LeaveRequest) => row.status !== 'pending' ? row.decisionReason || '—' :
    <div className="inline-actions">{actionButton('Từ chối', () => decision(type, row, false))}{actionButton('Duyệt', () => decision(type, row, true))}</div>;
  return <>
    <PageTitle title="Yêu cầu phê duyệt" subtitle="Xem xét đơn nghỉ, thiết bị và điều chỉnh giờ làm.">
      <div className="segmented" aria-label="Bộ lọc yêu cầu">
        <button aria-pressed={scope === 'pending'} onClick={() => setScope('pending')}>Chờ xử lý ({pending})</button>
        <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>Tất cả</button>
      </div>
    </PageTitle>
    <EditSection title="Đơn xin nghỉ"><Table mobileCards empty="Không có đơn xin nghỉ trong mục này."
      headers={['Nhân viên', 'Ngày xin nghỉ', 'Lý do', 'Ngày gửi', 'Trạng thái', 'Quyết định']}
      rows={leaveRequests.map(row => ({
        key: row.id, cells: [personName(data.staff, row.userId), dd(row.date), row.reason, dd(row.createdAt), badge(row.status), controls('leave', row)],
      }))} /></EditSection>
    <EditSection title="Yêu cầu thiết bị"><Table mobileCards empty="Không có yêu cầu thiết bị trong mục này."
      headers={['Nhân viên', 'Thiết bị', 'Lý do', 'Ngày gửi', 'Trạng thái', 'Quyết định']}
      rows={deviceRequests.map(row => {
        const device = data.devices.find(d => d.id === row.deviceId);
        return { key: row.id, cells: [personName(data.staff, row.userId), <div className="stack-cell"><b>{device?.label ?? 'Thiết bị'}</b>
          {device?.collision && <small className="attention">Tín hiệu trùng · xác minh với nhân viên</small>}{device?.credentialType === 'multiDevice' && <small>Passkey có thể đồng bộ</small>}</div>,
          row.reason, dd(row.createdAt), badge(row.status), controls('device', row)] };
      })} /></EditSection>
    <EditSection title="Yêu cầu điều chỉnh bảng công"><Table mobileCards empty="Không có yêu cầu điều chỉnh trong mục này."
      headers={['Nhân viên', 'Ngày / Ca', 'Giờ vào / ra', 'Lý do', 'Trạng thái', 'Quyết định']}
      rows={attendanceRequests.map(row => {
        const shift = assignments.get(row.id);
        return { key: row.id, cells: [personName(data.staff, row.userId),
          <div className="stack-cell"><b>{dd(row.date)}</b><small>{shift ? shiftLabel(shift) : row.id}</small></div>,
          hm(row.checkIn) + ' / ' + hm(row.checkOut), row.forgotCheckout
            ? <div className="stack-cell"><b>Quên chấm ra</b><span>{row.reason}</span></div> : row.reason,
          badge(row.status), controls('attendance', row)] };
      })} /></EditSection>
  </>;
}
function Audit({ client, data, session, notify }: Props) {
  const [scope, setScope] = useState('');
  const [day, setDay] = useState('');
  const [history, setHistory] = useState<AuditRow[]>();
  useEffect(() => {
    if (!day) return;
    let live = true;
    void client.call<AuditRow[]>('/admin/audit?' + queryDays({ from: day, to: day }))
      .then(result => { if (live) setHistory(result); })
      .catch(error => { if (live) notify(errorText(error), true); });
    return () => { live = false; };
  }, [day, client, session.now, notify]);
  const rows = (day ? history ?? [] : data.audits).filter(row => !scope || row.action.startsWith(scope));
  return <>
    <PageTitle title="Nhật ký bảo mật" subtitle="Kiểm tra các thay đổi liên quan đến tài khoản, mạng và bảng công." />
    <EditSection title={day ? 'Sự kiện ngày ' + dd(day) : 'Sự kiện gần đây'} action={<div className="inline-actions audit-filters"><input type="date" aria-label="Ngày nhật ký" value={day}
      onChange={e => { setHistory(undefined); setDay(e.target.value); }} /><select aria-label="Nhóm sự kiện" value={scope} onChange={e => setScope(e.target.value)}>
      <option value="">Tất cả sự kiện</option><option value="device">Thiết bị</option><option value="attendance">Chấm công</option><option value="leave">Xin nghỉ</option><option value="network">Mạng</option><option value="employee">Nhân viên</option><option value="security">Từ chối truy cập</option>
      <option value="notification">Thông báo</option><option value="shift">Ca làm việc</option>
    </select></div>}><Table mobileCards headers={['Thời gian', 'Người thao tác', 'Sự kiện', 'Chi tiết']}
      rows={rows.map(row => ({ key: row.id, cells: [dd(row.at) + ' ' + hm(row.at), row.actor === session.user.id ? session.user.name : personName(data.staff, row.actor),
        auditLabel[row.action] ?? row.action, <div className="audit-detail">{row.detail && <p>{row.detail}</p>}
          <details><summary>Mã bản ghi</summary><code className="wrap-code">{row.target}</code></details></div>] }))} /></EditSection>
  </>;
}
function SettingsPage({ data, open, client }: Props) {
  return <>
    <PageTitle title="Cài đặt" subtitle="Quản lý thông tin nơi làm việc." />
    <EditSection title="Địa điểm làm việc" action={editButton('Sửa thông tin nơi làm việc', () => open({
      title: 'Thông tin nơi làm việc', fields: [textField('name', 'Tên địa điểm', data.settings.workplaceName),
        { name: 'address', label: 'Địa chỉ', value: data.settings.address, maxLength: 240, required: false }],
      run: async form => { await client.call('/admin/settings', 'PUT', { workplaceName: asText(form, 'name'), address: asText(form, 'address') }); },
    }))}><dl className="details"><dt>Tên nơi làm việc</dt><dd>{data.settings.workplaceName}</dd><dt>Địa chỉ</dt><dd>{data.settings.address || 'Chưa đặt'}</dd>
      <dt>Múi giờ bảng công</dt><dd>Asia/Ho_Chi_Minh (UTC+07:00)</dd></dl></EditSection>
    <AttendancePolicySettings settings={data.settings} open={open} client={client} />
    <EditSection title="Phân ca linh hoạt" action={editButton('Đổi trạng thái phân ca linh hoạt', () => open({
      title: data.settings.flexibleBreakEnabled ? 'Tạm dừng phân ca linh hoạt' : 'Bật phân ca linh hoạt',
      note: data.settings.flexibleBreakEnabled
        ? 'Dừng phân thêm ca linh hoạt và tạm ngưng bổ sung từ lịch lặp. Nhân viên vẫn chấm công theo các ca đã phân.'
        : 'Cho phép tạo mẫu ra ca đầu và vào ca giữa theo khung giờ. Các lịch đã phân tiếp tục theo cấu hình đã lưu.',
      fields: [], submit: data.settings.flexibleBreakEnabled ? 'Tạm dừng' : 'Bật',
      run: async () => { await client.call('/admin/settings', 'PUT', { flexibleBreakEnabled: !data.settings.flexibleBreakEnabled }); },
    }))}><p>{data.settings.flexibleBreakEnabled ? 'Đang bật' : 'Đang tạm dừng'}</p></EditSection>
    <Notice>WorkSync dùng tín hiệu trình duyệt để hỗ trợ xác minh thiết bị. Tín hiệu được băm và xóa sau 90 ngày không chấm công.</Notice>
  </>;
}
export function AdminPage(props: Props) {
  const { page, data, session, navigate } = props;
  if (page === 'overview') return <Overview snapshot={data} session={session} navigate={navigate} />;
  if (page === 'employees') return <EmployeeList {...props} />;
  if (page === 'devices') return <DeviceList {...props} />;
  if (page === 'shifts') return <Shifts {...props} />;
  if (page === 'attendance' || page === 'timesheet') return <AttendancePage {...props} key={page} />;
  if (page === 'approvals') return <Approvals {...props} />;
  if (page === 'notifications') return <AdminNotifications client={props.client} open={props.open} notify={props.notify}
    person={uid => uid === session.user.id ? session.user.name : personName(data.staff, uid)} />;
  if (page === 'audit') return <Audit {...props} />;
  return <SettingsPage {...props} />;
}

