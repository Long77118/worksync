import {
  ArrowRight, CalendarDays, ChevronDown, ClipboardCheck, Clock3, DoorOpen, History,
  Smartphone, Timer, UserCheck, UserRoundX, UsersRound, type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { assignmentKey, dayOffset, recordStatus, workDate } from '../../../packages/shared/attendance';
import type { AdminSnapshot, Assignment, Attendance, Session, User } from '../../../packages/types';
import { Avatar, Badge, dd, Empty, hm, longDate, PageTitle, shiftLabel, Table } from './ui';

export const statusLabel: Record<string, [string, string]> = {
  closed: ['blue', 'Đã ra ca'], 'missing-out': ['amber', 'Quên ra ca'], working: ['green', 'Đang làm việc'],
  'missing-in': ['rose', 'Quên vào ca'], scheduled: ['gray', 'Chưa vào ca'], late: ['amber', 'Đi trễ'],
};
export const auditLabel: Record<string, string> = {
  'attendance.in': 'đã vào ca', 'attendance.out': 'đã ra ca', 'attendance.adjusted': 'đã điều chỉnh bảng công',
  'attendance.deleted': 'đã xóa bản ghi chấm công',
  'attendance.missing_out': 'quên ra ca',
  'attendance.requested': 'đã gửi yêu cầu điều chỉnh', 'device.requested': 'đã gửi yêu cầu thiết bị',
  'device.collision_review': 'có tín hiệu trình duyệt trùng', 'device.approved': 'đã duyệt thiết bị',
  'device.fingerprint_refreshed': 'đã xác minh lại thiết bị',
  'device.revoked': 'đã thu hồi thiết bị', 'device.rejected': 'đã từ chối thiết bị', 'device.replaced': 'đã thay thế thiết bị',
  'device.request_superseded': 'đã gửi lại yêu cầu thiết bị', 'device.registration_started': 'đã bắt đầu đăng ký thiết bị',
  'network.updated': 'đã cập nhật mạng làm việc', 'network.deleted': 'đã xóa mạng làm việc', 'employee.created': 'đã tạo tài khoản',
  'employee.provisioning': 'đang tạo tài khoản', 'employee.updated': 'đã cập nhật nhân viên',
  'employee.password_reset': 'đã đặt lại mật khẩu nhân viên',
  'employee.enabled': 'đã kích hoạt tài khoản', 'employee.disabled': 'đã vô hiệu hóa tài khoản',
  'employee.deletion_started': 'đã yêu cầu xóa nhân viên', 'employee.deleted': 'đã xóa nhân viên',
  'shift.saved': 'đã lưu mẫu ca', 'shift.deleted': 'đã xóa mẫu ca',
  'shift.assigned': 'đã phân ca', 'shift.reassigned': 'đã đổi ca', 'shift.unassigned': 'đã gỡ ca',
  'shift.rescheduled': 'đã chuyển ngày làm việc',
  'shift.rotation_saved': 'đã lưu lịch lặp A/B', 'shift.rotation_generated': 'đã bổ sung lịch lặp A/B',
  'shift.fixed_schedule_saved': 'đã lưu lịch ca cố định', 'shift.fixed_schedule_generated': 'đã bổ sung lịch ca cố định',
  'shift.flex_enabled': 'đã bật phân ca linh hoạt', 'shift.flex_paused': 'đã tạm dừng phân ca linh hoạt',
  'leave.requested': 'đã gửi đơn xin nghỉ', 'leave.approved': 'đã duyệt đơn nghỉ', 'leave.rejected': 'đã từ chối đơn nghỉ',
  'security.denied': 'bị từ chối thao tác', 'admin.initialized': 'đã khởi tạo quản trị viên',
  'settings.updated': 'đã cập nhật cài đặt', 'attendance.request_approved': 'đã duyệt điều chỉnh', 'attendance.request_rejected': 'đã từ chối điều chỉnh',
  'notification.config_updated': 'đã chỉnh lịch nhắc chấm công', 'notification.template_created': 'đã thêm mẫu thông báo',
  'notification.template_updated': 'đã sửa mẫu thông báo', 'notification.template_deleted': 'đã xóa mẫu thông báo',
};
export function statusFor(shift: Assignment, records: ReadonlyMap<string, Attendance>, now: string) {
  const row = records.get(shift.id);
  const status = recordStatus(row, shift, now, [], records.get(assignmentKey(shift.userId, shift.date)));
  return row?.lateMinutes && (status === 'closed' || status === 'working') ? 'late' : status;
}
export function Status({ code }: { code: string }) {
  const [tone, text] = statusLabel[code] ?? ['gray', code];
  return <Badge tone={tone}>{text}</Badge>;
}
export const personName = (staff: User[], id: string) => staff.find(x => x.id === id)?.name ?? 'Quản trị viên';
export function Person({ user, fallback, index = 0 }: { user?: User; fallback: string; index?: number }) {
  const name = user?.name ?? fallback;
  return <div className="person"><Avatar name={name} color={index} small /><span><b>{name}</b>{user?.team && <small>{user.team}</small>}</span></div>;
}
function KPI({ label, value, description, icon: Icon, variant }: { label: string; value: number; description: string; icon: LucideIcon; variant: string }) {
  return <div className="card kpi"><div className="kpi-head"><span className={'metric-icon metric-' + variant}><Icon size={19} /></span><span>{label}</span></div>
    <div className="kpi-count">{value.toLocaleString('vi-VN', { minimumIntegerDigits: 2 })}</div><div className="kpi-caption">{description}</div></div>;
}
function Chart({ data, date }: { data: AdminSnapshot; date: string }) {
  const [days, setDays] = useState(7);
  const dt = new Intl.DateTimeFormat('vi-VN', { weekday: 'short', timeZone: 'UTC' });
  const attendance = new Map(data.attendance.map(row => [row.assignmentId, row]));
  const counts = new Map<string, { total: number; late: number }>();
  for (const shift of data.assignments) {
    const row = attendance.get(shift.id);
    if (!row) continue;
    const count = counts.get(shift.date) ?? { total: 0, late: 0 };
    count.total++;
    if (row.lateMinutes > 0) count.late++;
    counts.set(shift.date, count);
  }
  const values = Array.from({ length: days }, (_, i) => {
    const day = dayOffset(date, i - days + 1);
    return { day, ...(counts.get(day) ?? { total: 0, late: 0 }) };
  });
  const max = Math.max(4, Math.ceil(Math.max(...values.map(r => r.total)) / 4) * 4);
  return <section className="card chart-card" aria-label="Biểu đồ chấm công">
    <div className="card-head"><div><h2>Thống kê chấm công</h2><p>Số lượt vào ca theo ngày</p></div>
      <label className="select-small"><span className="sr-only">Khoảng biểu đồ</span><select value={days} onChange={e => setDays(Number(e.target.value))}><option value={7}>7 ngày qua</option><option value={14}>14 ngày qua</option></select><ChevronDown size={14} /></label></div>
    <div className="chart-plot">
      <div className="chart-axis" aria-hidden="true">{[4,3,2,1,0].map(n => <span key={n}>{max * n / 4}</span>)}</div>
      <div className="chart-body">
        <div className="chart-guide" aria-hidden="true">{[4,3,2,1,0].map(n => <i key={n} />)}</div>
        <div className="chart-bars">{values.map(({ day, total, late }) => <div className="chart-slot" key={day}>
          <div className="chart-bar-pair" title={dd(day) + ' · ' + total + ' lượt, ' + late + ' đi trễ'} aria-label={dd(day) + ' có ' + total + ' lượt, ' + late + ' đi trễ'}>
            <i className="bar bar-main" style={{ height: ((total - late) / max * 100) + '%' }} />
            <i className="bar bar-late" style={{ height: (late / max * 100) + '%' }} />
          </div>
          <span>{days > 7 ? day.slice(-2) : dt.format(new Date(day))}</span>
        </div>)}</div>
      </div>
    </div>
    <div className="chart-legend"><span><i /> Đúng giờ</span><span><i /> Đi trễ</span></div>
  </section>;
}
export function Overview({ snapshot, session, navigate }: { snapshot: AdminSnapshot; session: Session; navigate: (page: string) => void }) {
  const today = workDate(session.now);
  const assigned = snapshot.assignments.filter(shift => shift.date === today);
  const byId = new Map(snapshot.attendance.map(row => [row.assignmentId, row]));
  const rows = assigned.flatMap(shift => {
    const row = byId.get(shift.id);
    return row ? [row] : [];
  });
  const scheduledPeople = new Set(assigned.map(shift => shift.userId)).size;
  const checkedInPeople = new Set(rows.map(row => row.userId)).size;
  const late = rows.filter(r => r.lateMinutes > 0).length;
  const closed = rows.filter(r => r.checkOut).length;
  const pending = [...snapshot.deviceRequests, ...snapshot.attendanceRequests, ...snapshot.leaveRequests].filter(r => r.status === 'pending').length;
  const missing = assigned.filter(shift => statusFor(shift, byId, session.now).startsWith('missing')).length;
  const activities = snapshot.audits.slice(0, 4);
  return <>
    <PageTitle title="Tổng quan" subtitle={snapshot.settings.workplaceName}>
      <div className="date-chip"><CalendarDays size={16} />{longDate(session.now)}</div>
    </PageTitle>
    <section className="card admin-attention">
      <div className="card-head"><h2>Việc cần xử lý</h2><button className="link-button" onClick={() => navigate('timesheet')}>Xem bảng công</button></div>
      <div className="attention-links">
        <button onClick={() => navigate('approvals')}><span className="metric-icon metric-indigo"><ClipboardCheck size={18} /></span>
          <span><strong>{pending} yêu cầu chờ duyệt</strong><small>Thiết bị và điều chỉnh bảng công</small></span><ArrowRight size={16} /></button>
        <button onClick={() => navigate('attendance')}><span className="metric-icon metric-amber"><Clock3 size={18} /></span>
          <span><strong>{missing} ca thiếu lượt chấm</strong><small>Trong ngày công hôm nay</small></span><ArrowRight size={16} /></button>
      </div>
    </section>
    <section className="kpi-grid" aria-label="Chỉ số chấm công hôm nay">
      <KPI label="Nhân viên đã vào ca" value={checkedInPeople} description={scheduledPeople + ' người được phân ca hôm nay'} icon={UsersRound} variant="indigo" />
      <KPI label="Lượt vào ca" value={rows.length} description={closed + ' ca đã chấm ra'} icon={UserCheck} variant="green" />
      <KPI label="Ca chưa chấm vào" value={assigned.length - rows.length} description={assigned.length + ' ca được phân'} icon={UserRoundX} variant="blue" />
      <KPI label="Lượt vào trễ" value={late} description={rows.length - late + ' lượt vào ca đúng giờ'} icon={Timer} variant="amber" />
    </section>
    <div className="insight-grid">
      <Chart data={snapshot} date={today} />
      <section className="card activity-card">
        <div className="card-head"><div><h2>Hoạt động gần đây</h2><p>Cập nhật từ hệ thống</p></div><button className="icon-button history-button" title="Nhật ký bảo mật" aria-label="Nhật ký bảo mật" onClick={() => navigate('audit')}><History size={18} /></button></div>
        <div className="activity-list">{activities.length ? activities.map(entry => {
          const Icon = entry.action.startsWith('device') ? Smartphone : entry.action === 'attendance.out' ? DoorOpen : Clock3;
          return <div className="activity" key={entry.id}><span className={'metric-icon ' + (entry.action.startsWith('device') ? 'metric-indigo' : 'metric-green')}><Icon size={17} /></span>
            <div><b>{entry.actor === session.user.id ? session.user.name : personName(snapshot.staff, entry.actor)}</b><p>{auditLabel[entry.action] ?? entry.action}</p></div><time>{hm(entry.at)}</time></div>;
        }) : <Empty>Chưa có hoạt động.</Empty>}</div>
      </section>
    </div>
    <section className="card"><div className="card-head"><div><h2>Chấm công hôm nay</h2><p>Ca làm được phân trong ngày</p></div><button className="button" onClick={() => navigate('attendance')}>Xem tất cả <ArrowRight size={15} /></button></div>
      <Table mobileCards headers={['Nhân viên', 'Ca làm việc', 'Giờ vào', 'Giờ ra', 'Trạng thái']} rows={assigned.slice(0, 6).map((a, i) => ({
        key: a.id, cells: [<Person user={snapshot.staff.find(u => u.id === a.userId)} fallback={a.userId} index={i} />, shiftLabel(a), hm(byId.get(a.id)?.checkIn), hm(byId.get(a.id)?.checkOut), <Status code={statusFor(a, byId, session.now)} />],
      }))} />
    </section>
  </>;
}

