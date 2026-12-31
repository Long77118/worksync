import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Fingerprint, LogOut, ShieldCheck, Smartphone, Wifi, X } from 'lucide-react';
import '@fontsource/nunito/latin-600.css';
import '@fontsource/nunito/latin-700.css';
import '@fontsource/nunito/latin-800.css';
import '@fontsource/nunito/vietnamese-600.css';
import '@fontsource/nunito/vietnamese-700.css';
import '@fontsource/nunito/vietnamese-800.css';
import './employee.css';
import type { Assignment, Attendance, AttendanceRequest, EmployeeHome, LeaveRequest, Session } from '../../../packages/types';
import { employeePasswordMin, passwordMax } from '../../../packages/shared/accounts';
import { dayOffset, duration, MINUTE, workDate, workedFrom } from '../../../packages/shared/attendance';
import { errorText, type Client, UIError } from './client';
import { adjustmentFields, adjustmentInput } from './adjustment-form';
import { taskBadge, unlockSound } from './notification-effects';
import { checkoutNotice, ForgotCheckout } from './forgot-checkout';
import { ShiftReminder } from './shift-reminder';
import { syncBrowserPush } from './notification-client';
import type { NotificationSettings } from '../../../packages/shared/notifications';
import { CompletedWorkNotification, NotificationControls } from './notifications';
import { attendanceView, employeeShiftStatus } from './attendance-view';
import { Status, statusFor } from './overview';
import { asText, Avatar, Badge, dd, Empty, flexWindowLabel, hm, Loading, longDate, Mascot, type ModalContent, Notice, PageTitle, queryDays, shiftLabel, Table } from './ui';

interface Props {
  page: string; client: Client; session: Session; home: EmployeeHome | null; online: boolean;
  refresh(): void; refreshing: boolean; navigate(page: string): void; open(content: ModalContent): void; notify(message: string, error?: boolean): void;
  theme: string; setTheme(theme: string): void;
}
function useServerClock(offset: number) {
  const [time, setTime] = useState(() => offset + performance.now());
  useEffect(() => {
    const update = () => setTime(offset + performance.now());
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [offset]);
  return time;
}
function shiftHours(shift: Assignment) {
  if (shift.flex?.action === 'out') return 'Vào ' + hm(shift.startsAt) + ' · ' + flexWindowLabel(shift);
  if (shift.flex) return flexWindowLabel(shift) + ' · Ra ' + hm(shift.endsAt);
  return hm(shift.startsAt) + ' – ' + hm(shift.endsAt) + (workDate(shift.startsAt) !== workDate(shift.endsAt) ? ' hôm sau' : '');
}

const installHintKey = 'ws:dismiss-ios-install';
function canShowIosInstallHint() {
  const { userAgent, platform, maxTouchPoints, standalone } = navigator as Navigator & { standalone?: boolean };
  const ios = /iP(?:hone|ad|od)/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
  const safari = /Version\/[\d.]+.*Safari\//i.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|GSA/i.test(userAgent);
  if (!ios || !safari || standalone || window.matchMedia('(display-mode: standalone)').matches) return false;
  try { return localStorage.getItem(installHintKey) !== '1'; } catch { return true; }
}
function IosInstallHint() {
  const [visible, setVisible] = useState(canShowIosInstallHint);
  if (!visible) return null;
  return <aside className="card employee-install-hint" aria-label="Cài WorkSync trên iPhone hoặc iPad">
    <Smartphone size={20} aria-hidden="true" />
    <div><strong>Thêm WorkSync vào Màn hình chính</strong>
      <p>Trong Safari, chọn Chia sẻ rồi Thêm vào Màn hình chính. Mở từ biểu tượng WorkSync trước khi đăng ký thiết bị.</p></div>
    <button className="icon-button" aria-label="Đóng gợi ý cài WorkSync" type="button" onClick={() => {
      try { localStorage.setItem(installHintKey, '1'); } catch { /* Dismiss for this view. */ }
      setVisible(false);
    }}><X size={18} aria-hidden="true" /></button>
  </aside>;
}

function PunchDone({ row, close }: { row: Attendance; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);
  return <dialog ref={dialog} className="employee-punch-done" aria-labelledby="employee-punch-result"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="employee-punch-done-content">
      <span className="employee-done-icon"><Check size={32} strokeWidth={2.8} aria-hidden="true" /></span>
      <Mascot mood="happy" />
      <h2 id="employee-punch-result">{row.checkOut ? 'Đã ra ca ' : 'Đã vào ca '}{hm(row.checkOut ?? row.checkIn)}</h2>
      <p>{row.shiftName}</p>
      <button className="button primary" type="button" autoFocus onClick={close}>Xong</button>
    </div>
  </dialog>;
}

function punchError(error: unknown) {
  if (error instanceof UIError) {
    if (error.code === 'DEVICE_REQUIRED') return 'Thiết bị này cần được duyệt. Mở mục Thiết bị để kiểm tra trạng thái.';
    if (error.code === 'NETWORK_REQUIRED' || error.code === 'OFFLINE') {
      return 'Chưa thể ghi giờ. Kết nối Wi-Fi công ty rồi bấm Kiểm tra lại.';
    }
  }
  if (error instanceof Error && ['NotAllowedError', 'AbortError'].includes(error.name)) {
    return 'Xác minh đã hủy hoặc hết thời gian. Hãy chạm nút chấm công để thử lại.';
  }
  return errorText(error);
}

export function ShiftList({ shifts, today, ready, noticeId, onAdjust }: {
  shifts: ReturnType<typeof attendanceView>['shifts']; today: string; ready?: string; noticeId?: string;
  onAdjust(shift: Assignment, row?: Attendance): void;
}) {
  if (!shifts.length) return <Empty>Lịch hôm nay đang trống.</Empty>;
  return <ul className="employee-shifts" aria-label="Các ca hôm nay">{shifts.map(({ shift, row, breakWarning, status, opens }, index) => (
    <li key={shift.id} data-color={index % 3}>
      <span className="employee-shift-number" aria-label={'Ca ' + (shift.slot ?? index + 1)}>{shift.slot ?? index + 1}</span>
      <div className="employee-shift-info"><strong>{shift.name}</strong>
        <p>{shiftHours(shift)}{shift.date !== today ? ' · Ngày công ' + dd(shift.date) : ''}</p>
        {row?.checkIn && <p>Vào {hm(row.checkIn)}{row.checkOut && ' · Ra ' + hm(row.checkOut)}</p>}
        {breakWarning && <p className="employee-shift-warning">{breakWarning}{!row && ' · Gửi điều chỉnh để quản trị viên kiểm tra.'}</p>}
        {status === 'missing-out' && <p className="employee-shift-warning">Bạn chưa chấm ra ca</p>}
        {shift.id !== noticeId && (status === 'missing-in' || status === 'missing-out') && <button className="link-button" type="button" onClick={() => onAdjust(shift, row)}>Gửi điều chỉnh</button>}
      </div>
      <span className="employee-shift-state">{shift.id === ready ? 'Sẵn sàng vào ca' : status === 'scheduled'
        ? shift.flex?.action === 'in' && shift.flex.byPunch ? 'Sau ca đầu' : 'Mở lúc ' + hm(opens)
        : status === 'working' ? 'Đang làm' : status === 'closed' ? 'Đã xong' : employeeShiftStatus[status]}</span>
    </li>
  ))}</ul>;
}
function Home({ client, session, home, online, navigate, refresh, refreshing, open, settings, clockOffset }: Props & {
  settings?: NotificationSettings; clockOffset: number;
}) {
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<(() => Promise<Attendance>)>();
  const [recorded, setRecorded] = useState<{ row: Attendance; snapshot: EmployeeHome }>();
  const [success, setSuccess] = useState<Attendance>();
  const [error, setError] = useState('');
  const inProgress = useRef(false);
  const clock = useServerClock(clockOffset);
  const local = recorded?.snapshot === home ? recorded?.row : undefined;
  const now = new Date(Math.max(clock, local ? Date.parse(local.checkOut ?? local.checkIn) : 0)).toISOString();
  const visibleHome = home && local ? { ...home, records: [...home.records.filter(row => row.id !== local.id), local] } : home;
  const state = visibleHome && attendanceView(visibleHome, now);
  const action = state?.action;
  const shift = state?.current?.shift;
  useEffect(() => { setConfirmation(undefined); }, [action, shift?.id, online, session.now]);
  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    let timer: number | undefined;
    const recheck = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (document.visibilityState === 'visible' && navigator.onLine && !inProgress.current && !confirmation) refresh();
      }, 400);
    };
    // Browsers can report speed changes as well as network switches.
    let lastChange = -Infinity;
    const onChange = () => {
      if (performance.now() - lastChange < 3000) return;
      lastChange = performance.now();
      recheck();
    };
    connection?.addEventListener('change', onChange);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearTimeout(timer);
      connection?.removeEventListener('change', onChange);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [confirmation, refresh]);
  if (!state) return <Loading />;
  const { current, next, shifts, missing, receipt, completedMinutes, between } = state;
  const today = workDate(now);
  const blocked = !online || !session.networkAllowed;
  const receiptMatches = Boolean(recorded && receipt?.at === (recorded.row.checkOut ?? recorded.row.checkIn));
  async function recordTime() {
    if (!action || !home || blocked || inProgress.current) return;
    inProgress.current = true;
    setBusy(true);
    setError('');
    try {
      if (!confirmation && !client.demo) {
        const prepared = await client.preparePunch(action);
        setConfirmation(() => prepared);
        return;
      }
      const record = confirmation ? await confirmation() : await (await client.preparePunch(action))();
      setRecorded({ row: record, snapshot: home });
      void taskBadge(false);
      setSuccess(record);
      setConfirmation(undefined);
      refresh();
    } catch (error) {
      setError(punchError(error));
      if (confirmation || (error instanceof UIError && ['NETWORK_REQUIRED', 'DEVICE_REQUIRED', 'NETWORK_SOURCE'].includes(error.code))) {
        setConfirmation(undefined);
        refresh();
      }
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  }
  const notice = visibleHome && checkoutNotice(visibleHome, now);
  const checkoutActive = Boolean(notice && action === 'out' && shift?.id === notice.shift.id);
  const waitingToLeave = !action && current?.status === 'working' && shift?.flex?.action === 'out';
  const headline = action || waitingToLeave ? shift?.name : next ? (between ? 'Nghỉ giữa hai ca' : 'Sắp tới ca của bạn')
    : missing.length ? 'Ca cần kiểm tra' : shifts.length ? 'Đã xong các ca hôm nay' : 'Hôm nay bạn không có ca';
  const detail = (action || waitingToLeave) && shift ? shiftHours(shift) : next
    ? next.shift.flex?.action === 'in' && next.shift.flex.byPunch
      ? 'Ca giữa mở sau khi bạn chấm ra ca đầu. Nếu thiếu lượt ra, ca giữa mở từ giờ vào theo lịch.'
      : 'Mở chấm công lúc ' + hm(next.opens) + ' (còn ' + Math.max(1, Math.ceil((Date.parse(next.opens) - Date.parse(now)) / MINUTE)) + ' phút).'
    : missing.length ? 'Kiểm tra lượt chấm còn thiếu trong lịch hôm nay.' : undefined;
  return <>
    <header className="employee-welcome">
      <div><h1>Xin chào, {session.user.name.trim().split(/\s+/).at(-1)}!</h1>
        <p>{longDate(now)}</p><p className="employee-wish">Chúc bạn một ngày làm việc vui vẻ!</p></div>
      <Mascot mood={shifts.length ? 'wave' : 'rest'} />
    </header>
    {notice && <ForgotCheckout notice={notice} client={client} open={open} canPunch={checkoutActive} now={now}
      online={online} blocked={blocked} busy={busy} confirming={Boolean(confirmation)} punch={() => void recordTime()} />}
    {visibleHome && <ShiftReminder hideFixed={checkoutActive} home={visibleHome} view={state} now={now} settings={settings}
      blocked={blocked} busy={busy} confirming={Boolean(confirmation)} punch={() => void recordTime()} />}
    <div className="employee-day-basics">
      <section className="card employee-clock-card" aria-label="Đồng hồ">
        <span><Clock3 size={17} aria-hidden="true" /> Giờ Việt Nam</span>
        <time dateTime={now}>{hm(now)}</time>
      </section>
      <section className="employee-trust" aria-label="Trạng thái chấm công">
        <span className={blocked ? 'employee-chip employee-chip-wait' : 'employee-chip'}><Wifi size={16} aria-hidden="true" />
          {blocked ? 'Mạng chưa xác minh' : session.networkName ?? 'Mạng đã duyệt'}</span>
        <span className="employee-chip"><ShieldCheck size={16} aria-hidden="true" /> Thiết bị đã duyệt</span>
      </section>
    </div>
    {blocked && <div className="attendance-connection" role="status"><Wifi size={19} aria-hidden="true" /><div>
      <p>{!online ? 'Mất Internet. WorkSync chưa thể xác thực chấm công.' : 'IP hiện tại chưa nằm trong dải được phép. Hãy kiểm tra Wi-Fi, tắt dữ liệu di động rồi bấm Kiểm tra lại.'}</p>
      {online && session.sourceIp && <p>IP hiện tại <code>{session.sourceIp}</code>. Bạn có thể gửi IP này cho quản trị viên.</p>}
      <button className="link-button" type="button" onClick={refresh} disabled={!online || refreshing}>
        {refreshing ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
      </button>
    </div></div>}
    <section className="card day-schedule employee-today" aria-labelledby="attendance-action-title">
      <div className="card-head"><h2 id="attendance-action-title"><CalendarDays size={19} aria-hidden="true" />Ca làm hôm nay</h2>
        <button className="link-button" type="button" onClick={() => navigate('leave')}>Xin nghỉ</button></div>
      <div className="employee-day-message">
        <h3>{headline}</h3>
        {detail && <p>{detail}</p>}
        {action === 'out' && current?.row && <p>Vào lúc <b>{hm(current.row.checkIn)}</b>
          {' · Đã làm ' + duration(Math.max(0, Math.floor((clock - workedFrom(current.row)) / MINUTE)))}</p>}
      </div>
      <ShiftList shifts={shifts} today={today} noticeId={notice?.shift.id} ready={action === 'in' ? shift?.id : undefined}
        onAdjust={(entry, row) => openAdjustment(client, open, [entry], row)} />
      {shifts.length > 0 && <p className="schedule-total">Tổng giờ các ca đã chấm ra <strong>{duration(completedMinutes)}</strong></p>}
    </section>
    {receipt && <section className={'punch-receipt' + (receiptMatches ? ' punch-receipt-new' : '')} aria-label="Lượt chấm gần nhất" role="status" key={receipt.at}>
      <span className="receipt-icon"><Check size={20} strokeWidth={2.7} aria-hidden="true" /></span>
      <div><strong>{receipt.row.checkOut ? 'Đã ra ca lúc ' : 'Đã vào ca lúc '}{hm(receipt.at)}</strong>
        <p>{receipt.row.shiftName}{receipt.row.date !== today ? ' · Ngày công ' + dd(receipt.row.date) : ''}
          {receiptMatches && receipt.row.checkOut ? ' · Xong ca rồi, nghỉ tay chút nha!' : ''}</p></div>
    </section>}
    <IosInstallHint />
    <CompletedWorkNotification client={client} now={session.now} />
    <div className="employee-punch-dock">
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button primary punch employee-punch" disabled={!action || blocked || busy} onClick={() => void recordTime()}>
        <Fingerprint size={24} className={busy ? 'pulse' : undefined} aria-hidden="true" />
        {busy ? 'Đang xác minh…' : confirmation ? 'Xác minh passkey' : action === 'out' ? 'Chấm công ra ca'
          : action === 'in' ? 'Chấm công vào ca' : next ? 'Chưa đến giờ chấm công' : 'Không có lượt chấm'}
      </button>
      <p>{action && !blocked ? (confirmation ? 'Chạm để mở xác minh passkey.' : 'Sau khi chạm, mở khóa bằng vân tay hoặc khuôn mặt để xác nhận.')
        : blocked ? 'Kết nối mạng làm việc để chấm công.' : next ? 'Mở lúc ' + hm(next.opens)
          : missing.length ? 'Xem ca cần kiểm tra trong lịch phía trên.' : 'Bạn không có ca nào cần chấm lúc này.'}</p>
    </div>
    {success && <PunchDone row={success} close={() => setSuccess(undefined)} />}
  </>;
}
function openAdjustment(client: Client, open: Props['open'], shifts: Assignment[], row?: Attendance) {
  open({
    title: 'Yêu cầu điều chỉnh bảng công', submit: 'Gửi yêu cầu', success: 'Đã gửi yêu cầu điều chỉnh.',
    note: 'Quản trị viên sẽ xem lý do và giờ vào, ra ca bạn đề xuất.',
    fields: adjustmentFields(shifts.map(shift => ({ value: shift.id, label: dd(shift.date) + ' · ' + shiftLabel(shift) })), row),
    run: async form => { await client.call('/employee/adjustments', 'POST', adjustmentInput(form)); },
  });
}
interface History { assignments: Assignment[]; records: Attendance[]; requests: AttendanceRequest[] }
function moveMonth(month: string, delta: number) {
  const [year, num] = month.split('-').map(Number);
  return new Date(Date.UTC(year, num - 1 + delta, 1)).toISOString().slice(0, 7);
}
function HistoryPage({ client, session, open, refresh }: Props) {
  const today = workDate(session.now);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [selected, setSelected] = useState(today);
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
  const dayAssignments = new Map<string, number>();
  for (const shift of assignments) {
    dayAssignments.set(shift.date, (dayAssignments.get(shift.date) ?? 0) + 1);
    const row = byId.get(shift.id);
    if (!row) continue;
    const records = dayRecords.get(shift.date) ?? [];
    records.push(row);
    dayRecords.set(shift.date, records);
  }
  const shown = assignments.filter(shift => !selected || shift.date === selected)
    .sort((a, b) => b.date.localeCompare(a.date) || a.startsAt.localeCompare(b.startsAt));
  function selectMonth(delta: number) {
    const next = moveMonth(month, delta);
    setMonth(next);
    setSelected(next === today.slice(0, 7) ? today : next + '-01');
    setError('');
    setData(undefined);
  }
  return <>
    <PageTitle title="Lịch sử chấm công" subtitle="Chọn một ngày để xem từng ca và gửi điều chỉnh." />
    {error && <Notice>{error} <button className="link-button" onClick={() => setRetry(i => i + 1)}>Thử lại</button></Notice>}
    {!data && !error && <Loading />}
    {data && <>
      <div className="history-stats history-essentials" aria-label="Tổng kết tháng">{[
        ['Giờ đã làm trong tháng', duration(rows.reduce((s, r) => s + r.workedMinutes, 0))], ['Ngày đi làm', String(dayRecords.size)],
      ].map(([label, value]) => <div key={label} className="card history-metric"><span>{label}</span><b>{value}</b></div>)}</div>
      <div className="history-layout">
      <section className="card employee-card"><div className="card-head"><h2>Tháng {month.slice(5)}/{month.slice(0, 4)}</h2><div className="inline-actions">
        <button className="icon-button" aria-label="Tháng trước" onClick={() => selectMonth(-1)}><ChevronLeft size={20} /></button>
        <button className="icon-button" aria-label="Tháng sau" onClick={() => selectMonth(1)}><ChevronRight size={20} /></button>
      </div></div><p className="calendar-count-label">Số ca đã phân / đã chấm</p><div className="calendar">
        {['T2','T3','T4','T5','T6','T7','CN'].map(d => <span key={d} className="calendar-label">{d}</span>)}
        {Array.from({ length: monday }, (_, i) => <span key={'pad' + i} />)}
        {Array.from({ length: Number(to.slice(-2)) }, (_, i) => {
          const day = dayOffset(from, i);
          const records = dayRecords.get(day);
          const planned = dayAssignments.get(day) ?? 0;
          const punched = records?.length ?? 0;
          const late = records?.filter(row => row.lateMinutes > 0).length ?? 0;
          return <button key={day} aria-pressed={day === selected} aria-current={day === today ? 'date' : undefined}
            aria-label={dd(day) + ', đã phân ' + planned + ' ca, đã chấm ' + punched + ' ca' + (late ? ', đi trễ ' + late + ' ca' : '')}
            className={day === today ? 'today' : ''} onClick={() => setSelected(day)}>
            {i + 1}{planned > 0 && <span className="calendar-count" aria-hidden="true">{planned}/{punched}</span>}
            <i className={late ? 'work-dot late-dot' : records ? 'work-dot' : ''} aria-hidden="true" /></button>;
        })}</div></section>
      <section className="card employee-card"><div className="card-head"><div><h2>{selected ? 'Ngày ' + dd(selected) : 'Ca làm trong tháng'}</h2>
        {selected && <><p>Đã phân {dayAssignments.get(selected) ?? 0} ca · Đã chấm {dayRecords.get(selected)?.length ?? 0} ca</p>
          <p>Tổng giờ đã làm · {duration((dayRecords.get(selected) ?? []).reduce((total, row) => total + row.workedMinutes, 0))}</p></>}</div>
        <button className="link-button" aria-pressed={!selected} onClick={() => setSelected(selected ? '' : today.startsWith(month) ? today : from)}>
          {selected ? 'Xem cả tháng' : 'Về một ngày'}</button></div>
        {shown.length ? <ul className="employee-history-list" aria-label="Các ca làm">{shown.map(shift => {
          const row = byId.get(shift.id);
          return <li key={shift.id}><article aria-label={shiftLabel(shift) + ' ngày ' + dd(shift.date)}>
            <div className="history-shift-head"><div><h3>{shiftLabel(shift)}</h3><p>{!selected && dd(shift.date) + ' · '}{shiftHours(shift)}</p></div>
              <Status code={statusFor(shift, byId, session.now)} /></div>
            <dl className="history-stamps"><div><dt>Giờ vào</dt><dd>{hm(row?.checkIn)}</dd></div><div><dt>Giờ ra</dt><dd>{hm(row?.checkOut)}</dd></div>
              <div><dt>Giờ đã ghi</dt><dd>{row?.checkOut ? duration(row.workedMinutes) : '—'}</dd></div></dl>
            {data.requests.some(request => request.id === shift.id && request.status === 'pending')
              ? <Badge tone="amber">Đang chờ duyệt điều chỉnh</Badge>
              : <button className="link-button" onClick={() => openAdjustment(client, open, [shift], row)}>Điều chỉnh</button>}
          </article></li>;
        })}</ul> : <Empty>{selected ? 'Ngày này không có ca được phân.' : 'Tháng này chưa có ca được phân.'}</Empty>}</section>
      </div>
      {data.requests.length > 0 && <section className="card employee-card"><div className="card-head"><h2>Yêu cầu của bạn</h2></div>
        <ul className="employee-history-list">{data.requests.map(row => {
          const shift = byAssignment.get(row.id);
          return <li key={row.id}><article aria-label={(shift ? shiftLabel(shift) : 'Yêu cầu điều chỉnh') + ' ngày ' + dd(row.date)}>
            <div className="history-shift-head"><div><h3>{shift ? shiftLabel(shift) : 'Yêu cầu điều chỉnh'}</h3><p>{dd(row.date)}</p></div>
              <Badge tone={row.status === 'pending' ? 'amber' : row.status === 'approved' ? 'green' : 'rose'}>
                {row.status === 'pending' ? 'Chờ duyệt' : row.status === 'approved' ? 'Đã duyệt' : 'Từ chối'}</Badge></div>
            {row.forgotCheckout && <p>Quên chấm ra · Đề xuất ra lúc {hm(row.checkOut)}</p>}
            <p>{row.reason}</p>{row.decisionReason && <p className="history-note">Phản hồi: {row.decisionReason}</p>}
          </article></li>;
        })}</ul></section>}
    </>}
  </>;
}
function MyDevice({ session, client, open, refresh, refreshing, online, notify }: Props) {
  const [recovering, setRecovering] = useState(false);
  const device = session.device;
  const needsReverification = session.deviceIssue === 'fingerprint_changed' && Boolean(client.prepareDeviceReverification);
  const pending = !session.deviceAccess && !needsReverification && session.hasPendingDevice;
  const unapprovedBrowser = session.hasApprovedDevice && !session.deviceAccess && !needsReverification && !pending;
  const savedEnrollment = client.hasPendingEnrollment?.() ?? false;
  const enrollLabel = session.hasApprovedDevice ? 'Yêu cầu đổi thiết bị' : 'Đăng ký thiết bị';
  const status = session.deviceAccess ? 'Đã duyệt' : needsReverification ? 'Cần xác minh lại'
    : pending ? 'Chờ quản trị viên duyệt' : unapprovedBrowser ? 'Trình duyệt chưa được duyệt' : 'Chưa đăng ký';
  const recover = async () => {
    setRecovering(true);
    try {
      const restored = await client.resumeEnrollment?.();
      if (restored) notify(restored.state === 'active' ? 'Đã khôi phục liên kết thiết bị.' : 'Đã khôi phục yêu cầu đăng ký. Hãy chờ quản trị viên duyệt.');
      else notify('Lượt đăng ký đã hết hạn. Hãy kiểm tra lại trạng thái thiết bị.', true);
      refresh();
    } catch (error) { notify(errorText(error), true); }
    finally { setRecovering(false); }
  };
  const enroll = () => open({
    title: enrollLabel,
    note: session.hasApprovedDevice && !needsReverification
      ? 'Thiết bị đang được duyệt vẫn có thể chấm công cho đến khi quản trị viên duyệt yêu cầu đổi thiết bị.'
      : 'Đặt tên dễ nhận biết và hoàn tất passkey trên thiết bị này. Quản trị viên sẽ xem xét yêu cầu.',
    fields: [{ name: 'label', label: 'Tên thiết bị', placeholder: 'Ví dụ iPhone của Linh', maxLength: 60 },
      { name: 'reason', label: 'Lý do đăng ký', type: 'textarea', minLength: 5 }],
    submit: 'Tiếp tục', verifyLabel: client.demo ? 'Gửi yêu cầu mẫu' : 'Xác minh passkey',
    verifyNote: client.demo ? 'Yêu cầu mẫu sẽ xuất hiện trong bản demo quản trị.' : 'Chạm nút xác minh rồi làm theo hướng dẫn của hệ điều hành.',
    prepare: form => client.prepareEnrollment(asText(form, 'label'), asText(form, 'reason')),
  });
  const reverify = () => {
    if (!client.prepareDeviceReverification) return;
    open({
      title: 'Xác minh lại thiết bị', fields: [], submit: 'Tiếp tục',
      note: 'Dùng passkey đã đăng ký để xác minh lại tín hiệu của trình duyệt này.',
      verifyLabel: 'Xác minh passkey',
      verifyNote: 'Chạm nút xác minh rồi làm theo hướng dẫn của hệ điều hành.',
      success: 'Đã xác minh lại thiết bị.',
      prepare: client.prepareDeviceReverification,
    });
  };
  return <>
    <PageTitle title="Thiết bị của tôi" />
    <IosInstallHint />
    <section className="card device-overview">
      <div className="device-heading"><span className="device-symbol"><Smartphone size={25} /></span><div>
        <Badge tone={session.deviceAccess ? 'green' : pending || needsReverification ? 'amber' : 'gray'}>{status}</Badge>
        <h2>{device?.label ?? 'Trình duyệt hiện tại'}</h2>
      </div></div>
      {savedEnrollment ? <Notice>Có lượt xác minh đã lưu trên trình duyệt này. Hãy khôi phục để lấy lại kết quả và tiếp tục dùng yêu cầu hiện có.</Notice>
        : session.deviceAccess ? <p>Bạn có thể chấm công trên trình duyệt này. Nếu cần đổi thiết bị, hãy mở WorkSync trên trình duyệt bạn muốn dùng.</p>
        : needsReverification ? <Notice>Tín hiệu của trình duyệt đã thay đổi. Hãy dùng passkey đã đăng ký để xác minh lại. Nếu không dùng được passkey, bạn có thể yêu cầu đổi thiết bị.</Notice>
        : pending ? <Notice>{device?.state === 'pending'
          ? 'Yêu cầu đã gửi. Sau khi quản trị viên duyệt, hãy kiểm tra lại trạng thái để chấm công.'
          : 'Tài khoản đã có yêu cầu chờ duyệt. Hãy mở lại WorkSync trên trình duyệt đã gửi yêu cầu hoặc liên hệ quản trị viên nếu cần hủy.'}</Notice>
        : unapprovedBrowser ? <Notice>{session.deviceIssue === 'binding_missing' ? 'Không tìm thấy mã liên kết trên trình duyệt này.' : 'Mã liên kết không còn khớp thiết bị đã duyệt.'} Hãy mở đúng trình duyệt hoặc biểu tượng WorkSync đã đăng ký, cho phép lưu dữ liệu trang web rồi kiểm tra lại. Nếu mất liên kết, hãy yêu cầu quản trị viên duyệt lại.</Notice>
        : <p>Đăng ký trình duyệt này và xác minh passkey. Quản trị viên sẽ duyệt trước khi bạn chấm công.</p>}
      {(savedEnrollment || !session.deviceAccess) && <div className="notification-actions">
        {savedEnrollment ? <button className="button primary" disabled={!online || recovering} onClick={() => void recover()}>
          {recovering ? 'Đang khôi phục…' : 'Khôi phục đăng ký'}</button>
          : pending ? <button className="button primary" disabled={!online || refreshing} onClick={refresh}>Kiểm tra lại trạng thái</button>
          : <>
            {needsReverification && <>
              <button className="button primary" disabled={!online || refreshing} onClick={reverify}>Xác minh lại bằng passkey</button>
              <button className="button" disabled={!online || refreshing} onClick={refresh}>Kiểm tra lại trạng thái</button>
            </>}
            {unapprovedBrowser && <button className="button" disabled={!online || refreshing} onClick={refresh}>Kiểm tra lại liên kết</button>}
            <button className={session.hasApprovedDevice ? 'button' : 'button primary'} disabled={!online || refreshing} onClick={enroll}>
              {enrollLabel} <ArrowRight size={16} /></button>
          </>}
      </div>}
      <details className="notification-guides"><summary>Thông tin passkey và quyền riêng tư</summary>
        {device?.createdAt && <p>Đăng ký ngày {dd(device.createdAt)}</p>}
        {device?.credentialType === 'multiDevice' && <p>Passkey có thể đồng bộ giữa các thiết bị. Bạn chấm công bằng trình duyệt đã được duyệt.</p>}
        <p>WorkSync lưu mã liên kết trình duyệt và khóa công khai của passkey. Tín hiệu trình duyệt được băm và xóa sau 90 ngày kể từ lần ghi nhận cuối. Thiết bị xử lý mã PIN hoặc sinh trắc học.</p>
      </details>
    </section>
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
      <dl className="details"><dt>Bộ phận</dt><dd>{session.user.team}</dd>
        {session.user.jobTitle && <><dt>Chức vụ</dt><dd>{session.user.jobTitle}</dd></>}
        <dt>Vai trò</dt><dd>{session.user.role === 'admin' ? 'Quản trị viên' : 'Nhân viên'}</dd>
        <dt>Giao diện</dt><dd><select aria-label="Giao diện" value={theme} onChange={e => setTheme(e.target.value)}><option value="system">Theo thiết bị</option><option value="light">Sáng</option><option value="dark">Tối</option></select></dd></dl>
      <div className="profile-actions">{!client.demo && <button className="button" onClick={change}>Đổi mật khẩu</button>}
        <button className="button" onClick={() => void client.signOut().catch(error => notify(errorText(error), true))}><LogOut size={16} /> Đăng xuất</button></div>
    </section>
    {session.user.role === 'employee' && <NotificationControls client={client} notify={notify} />}
  </>;
}
function LeavePage({ client, open, online, refresh, refreshing, session }: Props) {
  const [rows, setRows] = useState<LeaveRequest[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void client.call<LeaveRequest[]>('/employee/leave').then(value => {
      if (live) { setRows(value); setError(''); }
    }).catch(error => { if (live) setError(errorText(error)); });
    return () => { live = false; };
  }, [client, session.now]);
  const send = () => open({
    title: 'Gửi đơn xin nghỉ', submit: 'Gửi đơn', success: 'Đã gửi đơn xin nghỉ.',
    fields: [
      { name: 'date', label: 'Ngày xin nghỉ', type: 'date', value: workDate(session.now) },
      { name: 'reason', label: 'Lý do xin nghỉ', type: 'textarea', minLength: 5, maxLength: 400 },
    ],
    run: async form => {
      await client.call('/employee/leave', 'POST', { date: asText(form, 'date'), reason: asText(form, 'reason') });
    },
  });
  return <>
    <PageTitle title="Xin nghỉ" subtitle="Gửi đơn nghỉ cả ngày và theo dõi quyết định.">
      <button className="button" disabled={!online || refreshing} onClick={refresh}>Làm mới trạng thái</button>
      <button className="button primary" disabled={!online} onClick={send}>Tạo đơn xin nghỉ</button>
    </PageTitle>
    {error && <Notice>{error}</Notice>}
    {!rows && !error && <Loading />}
    {rows && <section className="card employee-card">
      <Table mobileCards headers={['Ngày xin nghỉ', 'Lý do', 'Trạng thái', 'Phản hồi']}
        rows={rows.map(row => ({
          key: row.id, cells: [dd(row.date), row.reason, <Badge tone={row.status === 'pending' ? 'amber' : row.status === 'approved' ? 'green' : 'rose'}>
            {row.status === 'pending' ? 'Chờ duyệt' : row.status === 'approved' ? 'Đã duyệt' : 'Đã từ chối'}</Badge>, row.decisionReason ?? '—'],
        }))} empty="Bạn chưa có đơn xin nghỉ." />
    </section>}
  </>;
}

export function EmployeePage(props: Props) {
  const { session: { deviceAccess, user, now }, client, page } = props;
  const [settings, setSettings] = useState<NotificationSettings>();
  useEffect(() => {
    if (!settings?.preferences.chime || !deviceAccess) return;
    window.addEventListener('pointerdown', unlockSound);
    window.addEventListener('keydown', unlockSound);
    return () => {
      window.removeEventListener('pointerdown', unlockSound);
      window.removeEventListener('keydown', unlockSound);
    };
  }, [settings?.preferences.chime, deviceAccess]);
  const synced = useRef<string | undefined>(undefined);
  const clockOffset = useMemo(() => Date.parse(now) - performance.now(), [now]);
  useEffect(() => {
    if (!deviceAccess || (page !== 'home' && synced.current === user.id)) return;
    let alive = true;
    void client.call<NotificationSettings>('/notifications/settings').then(async settings => {
      if (!alive) return;
      setSettings(settings);
      if (!client.demo && synced.current !== user.id && settings.preferences.enabled) {
        await syncBrowserPush(client.call, user.id, settings);
      }
      if (alive) synced.current = user.id;
    }).catch(() => { /* Push must never block attendance. */ });
    return () => { alive = false; };
  }, [client, deviceAccess, user.id, now, page]);
  if (props.page === 'profile') return <Profile {...props} />;
  if (!props.session.deviceAccess || props.page === 'myDevice') return <MyDevice {...props} />;
  if (props.page === 'leave') return <LeavePage {...props} />;
  if (props.page === 'history') return <HistoryPage {...props} />;
  return <Home {...props} settings={settings} clockOffset={clockOffset} />;
}
