import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Download, Pencil, Plus, Search, ShieldCheck, Trash2, Wifi, X } from 'lucide-react';
import type {
  AdminSnapshot, Assignment, Attendance, AttendanceRequest, Audit as AuditRow, DeviceRequest, DeviceView, LeaveRequest, Network, NetworkIpPreview, NetworkPageData, PasswordResetResult, Session, Shift, User,
} from '../../../packages/types';
import { employeePasswordMin, normalizePhone, passwordMax } from '../../../packages/shared/accounts';
import { adjustmentBaseVersion, assignmentSlots, dayOffset, duration, monthDates, workDate } from '../../../packages/shared/attendance';
import { canonicalCidr, matchNetwork } from '../../../packages/shared/network';
import type { Client } from './client';
import { errorText, UIError } from './client';
import { saveWorkbook, timesheetRows, workbook } from './excel';
import { MonthlyTimesheetExport } from './monthly-timesheet';
import { AdminNotifications } from './notifications';
import { RotationSettings } from './rotations';
import { auditLabel, Overview, Person, personName, Status, statusFor, statusLabel } from './overview';
import { asText, Badge, dd, hm, localTime, type ModalContent, type Field, Notice, PageTitle, queryDays, shiftLabel, Table } from './ui';

export const adminTitle: Record<string, string> = {
  overview: 'Tổng quan', employees: 'Nhân viên', attendance: 'Chấm công', devices: 'Thiết bị', networks: 'Mạng làm việc',
  shifts: 'Ca làm việc', timesheet: 'Bảng công', approvals: 'Yêu cầu phê duyệt', notifications: 'Thông báo', audit: 'Nhật ký bảo mật', settings: 'Cài đặt',
};
interface Props {
  page: string; client: Client; data: AdminSnapshot; session: Session; navigate(page: string): void;
  open(content: ModalContent): void; notify(message: string, error?: boolean): void;
  range: { from: string; to: string }; setRange(range: { from: string; to: string }): void; loading: boolean; refresh(): void;
}
const reasonField: Field = { name: 'reason', label: 'Lý do', type: 'textarea', minLength: 5, placeholder: 'Nhập lý do để lưu vào nhật ký' };
const employeeOptions = (staff: User[]) => staff.map(u => ({ value: u.id, label: u.name }));
const employeeId = (value: FormData) => asText(value, 'userId');
const textField = (name: string, label: string, value?: string): Field => ({ name, label, value, maxLength: 100 });
function actionButton(text: string, onClick: () => void) { return <button className="button button-sm" onClick={onClick}>{text}</button>; }
function editButton(label: string, onClick: () => void) {
  return <button className="icon-button" type="button" aria-label={label} title={label} onClick={onClick}><Pencil size={16} /></button>;
}
function deleteButton(label: string, onClick: () => void) {
  return <button className="icon-button" type="button" aria-label={label} title={label} onClick={onClick}><Trash2 size={16} /></button>;
}
function EditSection({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="card section-card"><div className="card-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}
function EmployeeList({ client, data, open }: Props) {
  const [query, setQuery] = useState('');
  const change = (u?: User) => open({
    title: u ? 'Chỉnh sửa nhân viên' : 'Tạo tài khoản nhân viên',
    submit: u ? 'Lưu thay đổi' : 'Tạo tài khoản',
    fields: [
      textField('name', 'Họ và tên', u?.name), textField('team', 'Bộ phận', u?.team),
      ...(u ? [{ name: 'enabled', label: 'Tài khoản đang hoạt động', type: 'checkbox', value: u.enabled }]
        : [{ name: 'phone', label: 'Số điện thoại', type: 'tel', placeholder: '0912345678 hoặc +84912345678', maxLength: 40 },
          { name: 'password', label: 'Mật khẩu ban đầu', type: 'password', minLength: employeePasswordMin, maxLength: passwordMax,
            placeholder: 'Tối thiểu ' + employeePasswordMin + ' ký tự' }]),
    ],
    run: async form => {
      const base = { name: asText(form, 'name'), team: asText(form, 'team') };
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
    || [u.name, u.phone, u.email, u.team].join(' ').toLocaleLowerCase('vi').includes(search));
  return <>
    <PageTitle title="Nhân viên" subtitle="Quản lý tài khoản và quyền truy cập của nhân viên."><button className="button primary" onClick={() => change()}><Plus size={17} /> Thêm nhân viên</button></PageTitle>
    <EditSection title="Danh sách nhân viên" subtitle={staff.length + ' tài khoản'}
      action={<label className="search"><Search size={17} /><input aria-label="Tìm nhân viên" placeholder="Tìm nhân viên" value={query} onChange={e => setQuery(e.target.value)} /></label>}>
      <Table mobileCards headers={['Họ và tên', 'Tài khoản', 'Trạng thái', 'Ngày tạo', 'Thao tác']} rows={filtered.map((u, i) => ({
        key: u.id, cells: [<Person user={u} fallback={u.name} index={i} />, u.phone ?? u.email ?? '—',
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
export function Networks({ client, data, open, notify }: Pick<Props, 'client' | 'open' | 'notify'> & { data: NetworkPageData }) {
  const [probe, setProbe] = useState<{ snapshot: NetworkPageData; ip: string | null; match: Network | null }>();
  const [checking, setChecking] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = probe?.snapshot === data ? probe : { ip: data.sourceIp, match: matchNetwork(data.sourceIp, data.networks) };
  const currentCidr = current.ip && canonicalCidr(current.ip, 64);
  const actors = new Map(data.actors.map(actor => [actor.id, actor.name]));
  const change = (network?: Network, useCurrent = false) => open({
    title: network ? 'Chỉnh sửa mạng' : useCurrent ? 'Đăng ký mạng hiện tại' : 'Thêm mạng làm việc',
    note: useCurrent ? 'Dải dự kiến ' + currentCidr + '. Hãy dùng kết nối bạn muốn cho phép. Máy chủ kiểm tra lại IP qua Cloudflare khi lưu.'
      : 'Nhập IPv4, IPv6 công cộng hoặc một dải CIDR. Nếu mạng có cả IPv4 và IPv6, hãy kiểm tra và thêm từng dải.',
    fields: [textField('name', 'Tên mạng', network?.name),
      ...(!useCurrent ? [textField('cidr', 'IP hoặc CIDR', network?.cidr)] : []),
      { name: 'enabled', label: 'Cho phép chấm công từ mạng này', type: 'checkbox', value: network?.enabled ?? true }],
    run: async form => {
      const input = { name: asText(form, 'name'), cidr: useCurrent ? '' : asText(form, 'cidr'), enabled: form.has('enabled'),
        expectedCidr: useCurrent ? currentCidr || undefined : undefined, expectedUpdatedAt: network?.updatedAt };
      await client.call('/admin/networks' + (network ? '/' + network.id : ''), network ? 'PUT' : 'POST', input);
    },
  });
  const remove = (network: Network) => open({
    title: 'Xóa mạng làm việc', submit: 'Xóa mạng', danger: true, fields: [],
    note: 'Xóa ' + network.name + ' (' + network.cidr + ') khỏi danh sách mạng được phép chấm công.',
    run: async () => { await client.call('/admin/networks/' + network.id, 'DELETE'); },
  });
  async function test() {
    setChecking(true);
    try {
      const result = await client.call<{ ip: string | null; match: Network | null }>('/admin/network/test');
      if (mounted.current) {
        setProbe({ snapshot: data, ...result });
        notify(result.match ? 'Kết nối được phép qua ' + result.match.name + '.' : 'Kết nối hiện tại chưa được cấp quyền.', !result.match);
      }
    } catch (error) { if (mounted.current) notify(errorText(error), true); }
    finally { if (mounted.current) setChecking(false); }
  }
  async function updateFromConnection(id: string) {
    setChecking(true);
    const path = '/admin/networks/' + id + '/current-ip';
    try {
      const { network, cidr } = await client.call<NetworkIpPreview>(path);
      if (!mounted.current) return;
      if (network.cidr === cidr) {
        notify('Mạng ' + network.name + ' đã dùng dải IP hiện tại.');
        return;
      }
      const familyChanged = network.cidr.includes(':') !== cidr.includes(':');
      open({
        title: 'Cập nhật theo IP hiện tại',
        submit: familyChanged ? 'Xác nhận đổi loại IP' : 'Cập nhật IP',
        success: 'Đã cập nhật IP cho ' + network.name + '.',
        fields: [],
        note: 'Mạng ' + network.name + ' sẽ dùng IP của kết nối bạn đang mở WorkSync.',
        preview: () => <div className="network-ip-preview">
          <p>Đang lưu <code>{network.cidr}</code></p>
          <p>Dải IP mới <code>{cidr}</code></p>
          {familyChanged && <Notice>Đang đổi giữa IPv4 và IPv6. Thiết bị chỉ có dải IP cũ có thể mất quyền chấm công qua mục này.</Notice>}
          {!network.enabled && <Notice>Mạng này đang tắt.</Notice>}
        </div>,
        run: async () => {
          await client.call(path, 'PUT', { expectedCidr: cidr, expectedUpdatedAt: network.updatedAt });
        },
      });
    } catch (error) { if (mounted.current) notify(errorText(error), true); }
    finally { if (mounted.current) setChecking(false); }
  }
  return <>
    <PageTitle title="Mạng làm việc" subtitle="Cấu hình các kết nối Internet được phép chấm công."><button className="button primary" onClick={() => change()}><Plus size={17} /> Thêm mạng</button></PageTitle>
    <section className="card network-card"><span className="metric-icon metric-indigo"><Wifi size={21} /></span><div><h2>Kết nối hiện tại</h2>
      <p aria-live="polite">{current.ip ?? 'Không nhận được IP nguồn'} · {current.match?.name ?? 'Chưa được cấp quyền'}</p></div>
      <div className="inline-actions"><button className="button" disabled={checking} onClick={() => void test()}>{checking ? 'Đang kiểm tra…' : 'Kiểm tra kết nối'}</button>
        <button className="button" disabled={checking || !currentCidr} onClick={() => change(undefined, true)}>Đăng ký IP hiện tại</button></div>
    </section>
    {!data.networks.some(n => n.enabled) && <Notice>Chưa có mạng làm việc đang bật. Nhân viên cần ít nhất một mạng được bật để chấm công.</Notice>}
    <EditSection title="Danh sách mạng"><Table mobileCards headers={['Tên mạng', 'IP / CIDR', 'Trạng thái', 'Cập nhật', 'Thao tác']} rows={data.networks.map(n => ({
      key: n.id, cells: [<b>{n.name}</b>, <code>{n.cidr}</code>, <Badge tone={n.enabled ? 'green' : 'gray'}>{n.enabled ? 'Đang bật' : 'Đã tắt'}</Badge>,
        dd(n.updatedAt), <div className="inline-actions network-row-actions">
          <button className="button button-sm" disabled={checking} aria-label={'Cập nhật theo IP hiện tại cho ' + n.name}
            onClick={() => void updateFromConnection(n.id)}>Cập nhật theo IP hiện tại</button>
          {editButton('Sửa mạng ' + n.name, () => change(n))}
          {deleteButton('Xóa mạng ' + n.name, () => remove(n))}
        </div>],
    }))} /></EditSection>
    <EditSection title="Lịch sử thay đổi mạng"><Table mobileCards headers={['Thời gian', 'Người thao tác', 'Thay đổi']} rows={data.networkHistory.map(a => ({
      key: a.id, cells: [dd(a.at) + ' ' + hm(a.at), actors.get(a.actor) ?? a.actor, a.detail || 'Cập nhật cấu hình'],
    }))} /></EditSection>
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
  const change = (shift?: Shift) => open({
    title: shift ? 'Sửa mẫu ca' : 'Tạo mẫu ca',
    fields: [textField('name', 'Tên ca', shift?.name), { name: 'start', label: 'Giờ bắt đầu', type: 'time', value: shift?.start ?? '08:00' },
      { name: 'end', label: 'Giờ kết thúc', type: 'time', value: shift?.end ?? '17:00' },
      { name: 'grace', label: 'Dung sai đi trễ (phút)', type: 'number', value: shift?.graceMinutes ?? 5 }],
    note: 'Giờ kết thúc sớm hơn giờ bắt đầu sẽ được tính sang ngày hôm sau.',
    run: async form => { await client.call('/admin/shifts' + (shift ? '/' + shift.id : ''), shift ? 'PUT' : 'POST', {
      name: asText(form, 'name'), start: asText(form, 'start'), end: asText(form, 'end'), graceMinutes: Number(asText(form, 'grace')),
    }); },
  });
  const removeTemplate = (shift: Shift) => open({
    title: 'Xóa mẫu ca', submit: 'Xóa mẫu ca', danger: true, fields: [],
    note: 'Xóa mẫu ' + shift.name + ' khỏi danh sách mẫu. Các ca đã phân vẫn giữ tên, giờ và dung sai đã lưu.',
    run: async () => { await client.call('/admin/shifts/' + shift.id, 'DELETE'); },
  });
  const assign = (a?: Assignment) => open({
    title: a ? 'Cập nhật phân ca' : 'Phân ca cho nhân viên',
    note: a ? personName(data.staff, a.userId) + ' · ' + dd(a.date) + ' · ' + shiftLabel(a) : undefined,
    fields: [...(a ? [] : [
      { name: 'userId', label: 'Nhân viên', options: employeeOptions(data.staff.filter(u => u.enabled)) },
      { name: 'date', label: 'Ngày bắt đầu ca', type: 'date', value: date },
      { name: 'slot', label: 'Thứ tự ca', value: 1, options: assignmentSlots.map(slot => ({ value: String(slot), label: 'Ca ' + slot })) },
    ]),
      { name: 'shiftId', label: 'Mẫu ca', options: data.shifts.map(s => ({ label: s.name + ' (' + s.start + '–' + s.end + ')', value: s.id })), value: a?.shiftId }],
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
    <RotationSettings client={client} staff={data.staff} shifts={data.shifts} today={today} done={refresh} />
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
        key: a.id, cells: [personName(data.staff, a.userId), shiftLabel(a), hm(a.startsAt), hm(a.endsAt),
          <div className="inline-actions">{editButton('Sửa ca', () => assign(a))}
            <button className="icon-button" aria-label="Gỡ ca" title="Gỡ ca" onClick={() => remove(a)}><X size={16} /></button></div>],
      }))} empty="Chưa có ca trong ngày đang chọn." />
    </EditSection>
  </>;
}
function asDateTime(iso?: string | null) { return iso ? workDate(iso) + 'T' + hm(iso) : ''; }
export function adjustmentFields(options: { value: string; label: string }[], row?: Attendance): Field[] {
  return [{ name: 'assignmentId', label: 'Ca làm việc', options, value: options.length === 1 ? options[0].value : undefined },
    { name: 'checkIn', label: 'Giờ vào ca (giờ Việt Nam)', type: 'datetime-local', value: asDateTime(row?.checkIn) },
    { name: 'checkOut', label: 'Giờ ra ca (giờ Việt Nam)', type: 'datetime-local', value: asDateTime(row?.checkOut), required: false },
    reasonField];
}
export const adjustmentInput = (data: FormData) => ({
  assignmentId: asText(data, 'assignmentId'), checkIn: localTime(asText(data, 'checkIn')),
  checkOut: asText(data, 'checkOut') ? localTime(asText(data, 'checkOut')) : null, reason: asText(data, 'reason'),
});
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
    return snapshot.assignments.map(shift => {
      const row = records.get(shift.id);
      return { shift, row, code: statusFor(shift, row, now) };
    }).filter(({ shift, row, code }) => shift.date >= range.from && shift.date <= range.to && (!person || shift.userId === person)
    && (!status || code === status || (status === 'closed' && row?.checkOut) || (status === 'working' && code === 'late' && !row?.checkOut))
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
      const [fresh, current] = await Promise.all([
        client.call<AdminSnapshot>('/admin/snapshot?' + queryDays(range)), client.call<Session>('/session'),
      ]);
      const selected = filteredRows(fresh, new Map(fresh.attendance.map(row => [row.assignmentId, row])), current.now);
      if (!selected.length) throw new UIError('Không còn ca phù hợp với bộ lọc để xuất.');
      const file = workbook(timesheetRows(selected.map(({ shift, code }) => ({ shift, status: statusLabel[code][1] })),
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
        {Object.entries(statusLabel).map(([value, [, label]]) => <option value={value} key={value}>{label}</option>)}</select>
      {day || month || person || status ? <button className="button button-sm" onClick={() => {
        setDay(''); setMonth(''); setPerson(''); setStatus('');
        setPageNumber(1);
        setRange({ from: dayOffset(workDate(session.now), -30), to: workDate(session.now) });
      }}>Xóa bộ lọc</button> : null}
    </div>
    <div className="admin-result-summary" aria-live="polite"><strong>{loading ? 'Đang tải bảng công…' : rows.length + ' ca'}</strong>
      <span>{scopeLabel}{worksheet && !loading && rows.length > 0 ? ' · Excel gồm tất cả ca trong bộ lọc' : ''}</span></div>
    <Table mobileCards headers={['Nhân viên', 'Ngày', 'Ca làm', 'Giờ vào', 'Giờ ra', 'Số giờ', 'Trạng thái', 'Thao tác']}
      rows={shown.map(({ shift, row, code }, i) => ({
        key: shift.id, cells: [<Person user={data.staff.find(u => u.id === shift.userId)} fallback={shift.userId} index={i} />,
          dd(shift.date), shiftLabel(shift), hm(row?.checkIn), hm(row?.checkOut),
          row?.checkOut ? <div className="stack-cell"><b>{duration(row.workedMinutes)}</b>{row.earlyMinutes > 0 && <small>Về sớm {row.earlyMinutes}p</small>}{row.overtimeMinutes > 0 && <small>Tăng ca {row.overtimeMinutes}p</small>}</div> : '—',
          <Status code={code} />, <div className="inline-actions attendance-actions">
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
          hm(row.checkIn) + ' / ' + hm(row.checkOut), row.reason, badge(row.status), controls('attendance', row)] };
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

