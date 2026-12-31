import { useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import type { MonthlyTimesheet, User } from '../../../packages/types';
import { workDate } from '../../../packages/shared/attendance';
import { errorText, type Client } from './client';
import { reconcileMonth, type ReconciledMonth } from './timesheet-report';
import { dd, hm, Table } from './ui';

export function MonthlyTimesheetExport({ client, now, staff, notify }: {
  client: Client; now: string; staff: User[]; notify(message: string, error?: boolean): void;
}) {
  const [month, setMonth] = useState(workDate(now).slice(0, 7));
  const [team, setTeam] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [report, setReport] = useState<ReconciledMonth>();
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const teams = [...new Set(staff.map(user => user.team).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'));
  const employees = staff.filter(user => !team || user.team === team)
    .sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.id.localeCompare(b.id));

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(''); setReport(undefined);
    try {
      const result = await client.call<MonthlyTimesheet>('/admin/timesheet/month?' + new URLSearchParams({ month }));
      setReport(reconcileMonth(result, { team, employeeId }));
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function download() {
    if (!report) return;
    setDownloading(true);
    try {
      const { monthlyWorkbook, saveWorkbook } = await import('./excel');
      const draft = report.activePeriod || report.pendingRows.length > 0;
      saveWorkbook(monthlyWorkbook(report), 'WorkSync-BangCong-' + report.month + (draft ? '-DoiSoat' : '') + '.xlsx');
      notify('Đã xuất bảng công tháng ' + report.month + '.');
    } catch (error) { notify(errorText(error), true); }
    finally { setDownloading(false); }
  }

  return <section className="card section-card monthly-timesheet" aria-labelledby="monthly-timesheet-title">
    <h2 id="monthly-timesheet-title">Bảng công cuối tháng</h2>
    <form onSubmit={review} onChange={() => { setReport(undefined); setError(''); }}>
      <fieldset className="filters" disabled={busy}>
        <label>Kỳ bảng công <input type="month" required value={month} onChange={event => setMonth(event.target.value)} /></label>
        <label>Nhóm <select value={team} onChange={event => { setTeam(event.target.value); setEmployeeId(''); }}>
          <option value="">Tất cả nhóm</option>
          {teams.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label>Nhân viên trong kỳ <select value={employeeId} onChange={event => setEmployeeId(event.target.value)}>
          <option value="">Tất cả nhân viên</option>
          {employees.map(user => <option key={user.id} value={user.id}>{user.name} · {user.team || 'Chưa có nhóm'} · {user.id}</option>)}
        </select></label>
        <button type="submit" className="button">{busy ? 'Đang rà soát…' : report ? 'Rà soát lại' : 'Rà soát tháng'}</button>
      </fieldset>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {report && <div className="monthly-timesheet-review">
      <p role="status"><strong>{dd(report.from)} – {dd(report.to)}</strong> · {report.employees.length} nhân viên · {report.plannedCount} ca đã phân
        {' · '}{report.pendingRows.length} mục cần xử lý · Dữ liệu lúc {hm(report.generatedAt)} {dd(report.generatedAt)}</p>
      {report.activePeriod && <p>Kỳ chưa kết thúc. File tải xuống sẽ ghi là bản đối soát.</p>}
      {report.pendingRows.length > 0 && <details>
        <summary>Xem {report.pendingRows.length} mục cần xử lý</summary>
        <Table mobileCards headers={['Ngày công', 'Nhân viên', 'Ca làm', 'Trạng thái', 'Điều chỉnh']} rows={report.pendingRows.map(row => ({
          key: row.id, cells: [dd(row.date), report.staff.get(row.userId)?.name ?? row.userId, row.name || row.id, row.status, row.adjustment || '—'],
        }))} />
      </details>}
      <p>File Excel gồm Tổng hợp tháng, Chi tiết đối soát và Bảng chấm công theo ngày.</p>
      <button type="button" className="button primary" disabled={downloading || !report.employees.length} onClick={() => void download()}>
        <Download size={17} />{downloading ? 'Đang xuất…' : report.activePeriod || report.pendingRows.length ? 'Tải bản đối soát Excel' : 'Xuất bảng công tháng'}
      </button>
    </div>}
  </section>;
}
