import { useEffect, useState } from 'react';
import { ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Clock3, Fingerprint, LogIn, LogOut, ShieldCheck, Smartphone, Wifi } from 'lucide-react';
import type { Assignment, Attendance, AttendanceRequest, EmployeeHome, Session } from '../../../packages/types';
import { employeePasswordMin, passwordMax } from '../../../packages/shared/accounts';
import { chooseAction, dayOffset, duration, MINUTE, workDate, workedFrom } from '../../../packages/shared/attendance';
import { errorText, type Client, UIError } from './client';
import { adjustmentFields, adjustmentInput } from './admin';
import { CompletedWorkNotification, NotificationControls } from './notifications';
import { Status, statusFor } from './overview';
import { asText, Avatar, Badge, dd, hm, hms, Loading, longDate, type ModalContent, Notice, PageTitle, queryDays, shiftLabel, Table, ValidationMark } from './ui';

export const employeeTitle: Record<string, string> = { home: 'Trang chủ', history: 'Lịch sử', myDevice: 'Thiết bị', profile: 'Hồ sơ' };
interface Props {
  page: string; client: Client; session: Session; home: EmployeeHome | null; online: boolean;
  refresh(): void; open(content: ModalContent): void; notify(message: string, error?: boolean): void;
  theme: string; setTheme(theme: string): void;
}
function useServerClock(server: string) {
  const [time, setTime] = useState(() => Date.parse(server));
  useEffect(() => {
    const ref = performance.now();
    const update = () => setTime(Date.parse(server) + performance.now() - ref);
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [server]);
  return time;
}
function Home({ client, session, home, online, notify, refresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<(() => Promise<Attendance>)>();
  const clock = useServerClock(session.now);
  const now = new Date(clock).toISOString();
  const state = home && chooseAction(home.assignments, home.records, now);
  const action = state?.action;
  const shift = state?.currentAssignment;
  useEffect(() => { setConfirmation(undefined); }, [action, shift?.id, online, session.now]);
  if (!home) return <Loading />;
  const row = home.records.find(r => r.assignmentId === shift?.id);
  const minutes = row && action === 'out' ? Math.max(0, Math.floor((clock - workedFrom(row)) / MINUTE)) : row?.workedMinutes ?? 0;
  const today = workDate(now);
  const todayIds = new Set(home.assignments.filter(a => a.date === today).map(a => a.id));
  const todayMinutes = home.records.reduce((total, record) => total + (todayIds.has(record.assignmentId) ? record.workedMinutes : 0), 0);
  async function recordTime() {
    if (!action) return;
    setBusy(true);
    try {
      if (!confirmation && !client.demo) {
        const prepared = await client.preparePunch(action);
        setConfirmation(() => prepared);
        setBusy(false);
        return;
      }
      const record = confirmation ? await confirmation() : await (await client.preparePunch(action))();
      notify((action === 'in' ? 'Đã vào ca lúc ' : 'Đã ra ca lúc ') + hm(action === 'in' ? record.checkIn : record.checkOut) + '.');
    } catch (error) { notify(errorText(error), true); }
    setConfirmation(undefined);
    setBusy(false);
    refresh();
  }
  return <>
    <PageTitle title={'Xin chào, ' + session.user.name.split(' ').at(-1) + '!'} subtitle={longDate(now)} />
    <section className="employee-clock">
      <span className="clock-icon"><Clock3 size={25} /></span><time>{hms(clock)}</time><span>Giờ Việt Nam</span>
      <div className="clock-shift"><CalendarDays size={18} />{shift ? shift.name + ' · ' + hm(shift.startsAt) + ' – ' + hm(shift.endsAt)
        + (workDate(shift.startsAt) !== workDate(shift.endsAt) ? ' hôm sau' : '') : 'Hôm nay chưa có ca được phân'}</div>
    </section>
    {!online && <Notice>Mất Internet. WorkSync chưa thể xác thực chấm công.</Notice>}
    <section className="card employee-card"><div className="card-head"><div><h2>Điều kiện chấm công</h2><p>{session.workplaceName}</p></div></div>
      <div className="checks">
        <div><ShieldCheck size={19} /> Tài khoản <Badge tone="green" dot={false}><ValidationMark positive /> Đang hoạt động</Badge></div>
        <div><Smartphone size={19} /> Thiết bị <Badge tone="green" dot={false}><ValidationMark positive /> Đã duyệt</Badge></div>
        <div><Wifi size={19} /> Mạng làm việc <Badge tone={online && session.networkAllowed ? 'green' : 'amber'} dot={false}><ValidationMark positive={online && session.networkAllowed} />
          {online && session.networkAllowed ? 'Đã xác minh' : 'Chưa xác minh'}</Badge></div>
      </div>
      {!session.networkAllowed && <p className="card-note">Kết nối mạng đã được duyệt, sau đó nhấn nút làm mới ở phía trên.</p>}
    </section>
    <section className="card employee-card"><div className="card-head"><div><h2>Ca chấm công</h2><p>{shift ? shiftLabel(shift) : 'Chưa có ca làm'}</p></div>
      {shift && <Status code={statusFor(shift, row, now, home.assignments)} />}</div>
      <div className="employee-times"><div><span>Giờ vào</span><b>{hm(row?.checkIn)}</b></div><div><span>Giờ ra</span><b>{hm(row?.checkOut)}</b></div><div><span>Giờ đã làm trong ca</span><b>{duration(minutes)}</b></div></div>
      {action ? <button className="button primary punch" disabled={!online || !session.networkAllowed || busy} onClick={() => void recordTime()}>
        {busy ? <Fingerprint size={22} className="pulse" /> : action === 'out' ? <LogOut size={20} /> : <LogIn size={20} />}
        {busy ? 'Đang xác minh…' : confirmation ? 'Xác minh passkey' : action === 'out' ? 'Chấm công ra ca' : 'Chấm công vào ca'}</button> :
        <div className="card-note">{row?.checkOut ? 'Bạn đã hoàn tất ca.' : 'Chưa đến thời gian chấm công hoặc ca đã kết thúc.'}</div>}
      {todayIds.size > 0 && <div className="card-note">Tổng giờ các ca đã hoàn tất hôm nay · <b>{duration(todayMinutes)}</b></div>}
    </section>
    <CompletedWorkNotification client={client} now={session.now} />
  </>;
}
interface History { assignments: Assignment[]; records: Attendance[]; requests: AttendanceRequest[] }
function moveMonth(month: string, delta: number) {
  const [year, num] = month.split('-').map(Number);
  return new Date(Date.UTC(year, num - 1 + delta, 1)).toISOString().slice(0, 7);
}
function HistoryPage({ client, session, open, refresh }: Props) {
  const today = workDate(session.now);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [selected, setSelected] = useState('');
  const [data, setData] = useState<History>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const from = month + '-01';
  const to = dayOffset(moveMonth(month, 1) + '-01', -1);
  useEffect(() => {
    let live = true;
    void client.call<History>('/employee/history?' + queryDays({ from, to })).then(result => {
      if (live) { setData(result); setError(''); }
    }).catch(error => {
      if (!live) return;
      if (error instanceof UIError && error.code === 'DEVICE_REQUIRED') { refresh(); return; }
      setError(errorText(error));
    });
    return () => { live = false; };
  }, [client, from, to, session.now, retry, refresh]);
  const monday = (new Date(from + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const rows = data?.records ?? [];
  const byId = new Map(rows.map(r => [r.assignmentId, r]));
  const assignments = data?.assignments ?? [];
  const byAssignment = new Map(assignments.map(shift => [shift.id, shift]));
  const dayRecords = new Map<string, Attendance[]>();
  for (const shift of assignments) {
    const row = byId.get(shift.id);
    if (!row) continue;
    const records = dayRecords.get(shift.date) ?? [];
    records.push(row);
    dayRecords.set(shift.date, records);
  }
  const shown = assignments.filter(shift => !selected || shift.date === selected)
    .sort((a, b) => b.date.localeCompare(a.date) || a.startsAt.localeCompare(b.startsAt));
  const adjust = (shifts: Assignment[], row?: Attendance) => open({
    title: 'Yêu cầu điều chỉnh bảng công', submit: 'Gửi yêu cầu',
    note: 'Quản trị viên sẽ xem xét lý do và giờ vào, ra ca bạn đề xuất.',
    fields: adjustmentFields(shifts.map(shift => ({ value: shift.id, label: dd(shift.date) + ' · ' + shiftLabel(shift) })), row),
    run: async form => { await client.call('/employee/adjustments', 'POST', adjustmentInput(form)); },
  });
  function selectMonth(delta: number) { setMonth(moveMonth(month, delta)); setSelected(''); setError(''); setData(undefined); }
  return <>
    <PageTitle title="Lịch sử chấm công" subtitle="Xem các ca làm và tổng số giờ theo tháng."><button className="button primary" disabled={!shown.length} onClick={() => adjust(shown)}>Yêu cầu điều chỉnh</button></PageTitle>
    {error && <Notice>{error} <button className="link-button" onClick={() => setRetry(i => i + 1)}>Thử lại</button></Notice>}
    {!data && !error && <Loading />}
    {data && <>
      <div className="history-stats">{[
        ['Giờ đã làm', duration(rows.reduce((s, r) => s + r.workedMinutes, 0))], ['Ngày đi làm', String(dayRecords.size)],
        ['Lần đi trễ', String(rows.filter(r => r.lateMinutes).length)], ['Lần về sớm', String(rows.filter(r => r.earlyMinutes).length)],
      ].map(([label, value]) => <div key={label} className="card history-metric"><span>{label}</span><b>{value}</b></div>)}</div>
      <section className="card employee-card"><div className="card-head"><h2>Tháng {month.slice(5)}/{month.slice(0, 4)}</h2><div className="inline-actions">
        <button className="icon-button" aria-label="Tháng trước" onClick={() => selectMonth(-1)}><ChevronLeft size={20} /></button>
        <button className="icon-button" aria-label="Tháng sau" onClick={() => selectMonth(1)}><ChevronRight size={20} /></button>
      </div></div><div className="calendar">
        {['T2','T3','T4','T5','T6','T7','CN'].map(d => <span key={d} className="calendar-label">{d}</span>)}
        {Array.from({ length: monday }, (_, i) => <span key={'pad' + i} />)}
        {Array.from({ length: Number(to.slice(-2)) }, (_, i) => {
          const day = dayOffset(from, i);
          const records = dayRecords.get(day);
          return <button key={day} aria-pressed={day === selected} aria-label={dd(day) + (records ? ', đã vào ' + records.length + ' ca' : '')}
            className={day === today ? 'today' : ''} onClick={() => setSelected(selected === day ? '' : day)}>
            {i + 1}<i className={records ? (records.some(row => row.lateMinutes) ? 'late-dot' : 'work-dot') : ''} /></button>;
        })}</div></section>
      <section className="card employee-card"><div className="card-head"><div><h2>{selected ? 'Ngày ' + dd(selected) : 'Ca làm trong tháng'}</h2>
        {selected && <p>Tổng giờ đã làm · {duration((dayRecords.get(selected) ?? []).reduce((total, row) => total + row.workedMinutes, 0))}</p>}</div></div>
        <Table headers={['Ngày / Ca', 'Giờ vào', 'Giờ ra', 'Trạng thái', 'Yêu cầu']} rows={shown.map(shift => {
          const row = byId.get(shift.id);
          return { key: shift.id, cells: [<div className="stack-cell"><b>{dd(shift.date)}</b><small>{shiftLabel(shift)}</small></div>,
            hm(row?.checkIn), hm(row?.checkOut), <Status code={statusFor(shift, row, session.now)} />,
            <button className="link-button" onClick={() => adjust([shift], row)}>Điều chỉnh</button>] };
        })} /></section>
      {data.requests.length > 0 && <section className="card employee-card"><div className="card-head"><h2>Yêu cầu của bạn</h2></div>
        <Table headers={['Ngày / Ca', 'Lý do', 'Kết quả']} rows={data.requests.map(row => {
          const shift = byAssignment.get(row.id);
          return { key: row.id, cells: [
            <div className="stack-cell"><b>{dd(row.date)}</b><small>{shift ? shiftLabel(shift) : row.id}</small></div>, row.reason,
            <div className="stack-cell"><Badge tone={row.status === 'pending' ? 'amber' : row.status === 'approved' ? 'green' : 'rose'}>
              {row.status === 'pending' ? 'Chờ duyệt' : row.status === 'approved' ? 'Đã duyệt' : 'Từ chối'}</Badge>{row.decisionReason && <small>{row.decisionReason}</small>}</div>,
          ] };
        })} /></section>}
    </>}
  </>;
}
function MyDevice({ session, client, open }: Props) {
  const device = session.device;
  const pending = device?.state === 'pending';
  const enroll = () => open({
    title: session.deviceAccess ? 'Yêu cầu đổi thiết bị' : 'Đăng ký thiết bị',
    note: 'Đặt tên dễ nhận biết và hoàn tất passkey trên thiết bị này. Quản trị viên sẽ xem xét yêu cầu.',
    fields: [{ name: 'label', label: 'Tên thiết bị', placeholder: 'Ví dụ iPhone của Linh', maxLength: 60 },
      { name: 'reason', label: 'Lý do đăng ký', type: 'textarea', minLength: 5 }],
    submit: 'Tiếp tục', verifyLabel: client.demo ? 'Gửi yêu cầu mẫu' : 'Xác minh passkey',
    verifyNote: client.demo ? 'Yêu cầu mẫu sẽ xuất hiện trong bản demo quản trị.' : 'Chạm nút xác minh rồi làm theo hướng dẫn của hệ điều hành.',
    prepare: form => client.prepareEnrollment(asText(form, 'label'), asText(form, 'reason')),
  });
  return <>
    <PageTitle title="Thiết bị của tôi" subtitle="Quản lý trình duyệt được phép chấm công." />
    <section className="card employee-card device-card">
      <span className="metric-icon metric-indigo"><Smartphone size={25} /></span>
      <h2>{device?.label ?? 'Trình duyệt hiện tại'}</h2>
      <Badge tone={session.deviceAccess ? 'green' : pending ? 'amber' : 'gray'}>{session.deviceAccess ? 'Đã duyệt' : pending ? 'Chờ quản trị viên duyệt' : 'Chưa được duyệt'}</Badge>
      {device?.createdAt && <p>Đăng ký ngày {dd(device.createdAt)}</p>}
      {session.deviceIssue === 'fingerprint_changed' && <Notice>Tín hiệu trình duyệt đã thay đổi. Hãy đăng ký lại trên thiết bị của bạn.</Notice>}
      {device?.credentialType === 'multiDevice' && <p>Passkey này có thể đồng bộ. Chấm công vẫn yêu cầu trình duyệt đã được duyệt.</p>}
      <button className="button primary" onClick={enroll}>{session.deviceAccess ? 'Yêu cầu đổi thiết bị' : pending ? 'Gửi lại yêu cầu' : 'Đăng ký thiết bị'} <ArrowRight size={16} /></button>
    </section>
    <Notice>WorkSync lưu mã liên kết trình duyệt và khóa công khai của passkey. Tín hiệu trình duyệt được băm và xóa sau 90 ngày không sử dụng. Thiết bị tự xử lý mở khóa passkey bằng mã PIN hoặc sinh trắc học.</Notice>
  </>;
}
function Profile({ session, client, open, notify, theme, setTheme }: Props) {
  const minimum = session.user.role === 'employee' ? employeePasswordMin : 12;
  const change = () => open({
    title: 'Đổi mật khẩu', fields: [
      { name: 'current', label: 'Mật khẩu hiện tại', type: 'password' },
      { name: 'new', label: 'Mật khẩu mới', type: 'password', minLength: minimum, maxLength: passwordMax, placeholder: 'Tối thiểu ' + minimum + ' ký tự' },
    ], run: async form => { await client.password(asText(form, 'current'), asText(form, 'new')); },
  });
  return <>
    <PageTitle title="Hồ sơ cá nhân" subtitle="Quản lý tài khoản và giao diện." />
    <section className="card employee-card profile-card"><div className="profile-user">
      <Avatar name={session.user.name} /><div><h2>{session.user.name}</h2><p>{session.user.phone ?? session.user.email}</p></div></div>
      <dl className="details"><dt>Bộ phận</dt><dd>{session.user.team}</dd><dt>Vai trò</dt><dd>{session.user.role === 'admin' ? 'Quản trị viên' : 'Nhân viên'}</dd>
        <dt>Giao diện</dt><dd><select aria-label="Giao diện" value={theme} onChange={e => setTheme(e.target.value)}><option value="system">Theo thiết bị</option><option value="light">Sáng</option><option value="dark">Tối</option></select></dd></dl>
      <div className="profile-actions">{!client.demo && <button className="button" onClick={change}>Đổi mật khẩu</button>}
        <button className="button" onClick={() => void client.signOut().catch(error => notify(errorText(error), true))}><LogOut size={16} /> Đăng xuất</button></div>
    </section>
    {session.user.role === 'employee' && <NotificationControls client={client} notify={notify} />}
  </>;
}
export function EmployeePage(props: Props) {
  if (props.page === 'profile') return <Profile {...props} />;
  if (!props.session.deviceAccess || props.page === 'myDevice') return <MyDevice {...props} />;
  if (props.page === 'history') return <HistoryPage {...props} />;
  return <Home {...props} />;
}
