import { useEffect, useState, type FormEvent } from 'react';
import type { RotationConfig, RotationPreview, Shift, ShiftRotation, User } from '../../../packages/types';
import { dayOffset } from '../../../packages/shared/attendance';
import { scheduleActiveOn } from '../../../packages/shared/rotations';
import { errorText, type Client } from './client';
import { asText, dd, Fields, hm, Loading, Notice, Table } from './ui';

const weekdays = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

interface ConfigurationProps {
  client: Client; employeeId: string; today: string; shifts: Shift[];
  initial: ShiftRotation | null; done(): void;
}
function Configuration({ client, employeeId, today, shifts, initial, done }: ConfigurationProps) {
  const path = '/admin/rotations/' + employeeId;
  const [revision, setRevision] = useState(initial?.revision ?? null);
  const [daysOff, setDaysOff] = useState(initial?.config.daysOff ?? []);
  const [offDate, setOffDate] = useState('');
  const [preview, setPreview] = useState<{ config: RotationConfig; result: RotationPreview }>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const config = initial?.config.mode !== 'fixed' ? initial?.config : undefined;
  const available = [...new Map([...Object.values(config ? initial?.shifts ?? {} : {}), ...shifts].map(shift => [shift.id, shift])).values()];
  const options = available.map(shift => ({ value: shift.id, label: shift.name + ' (' + shift.start + '–' + shift.end + ')' }));
  function invalidate() { setPreview(undefined); setSaved(false); setError(''); }
  async function showPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    invalidate();
    const fields = new FormData(event.currentTarget);
    const input: RotationConfig = {
      startDate: asText(fields, 'startDate'), endDate: asText(fields, 'endDate') || null,
      first: fields.get('first') === 'B' ? 'B' : 'A', enabled: fields.has('enabled'),
      cadence: fields.get('cadence') === 'week' ? 'week' : 'workday',
      a: [asText(fields, 'a1'), asText(fields, 'a2')], b: [asText(fields, 'b1'), asText(fields, 'b2')],
      weekdaysOff: fields.getAll('weekdaysOff').map(Number), daysOff,
    };
    if (input.endDate && input.endDate < input.startDate) { setError('Ngày kết thúc phải từ ngày bắt đầu trở đi.'); return; }
    if (input.weekdaysOff.length === 7) { setError('Hãy chọn ít nhất một ngày đi làm trong tuần.'); return; }
    setBusy(true);
    try {
      const result = await client.call<RotationPreview>(path + '/preview', 'POST', input);
      setPreview({ config: input, result });
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!preview) return;
    setBusy(true); setError('');
    try {
      const value = await client.call<{ rotation: ShiftRotation; preview: RotationPreview }>(path, 'PUT', {
        config: preview.config, expectedRevision: revision,
      });
      setRevision(value.rotation.revision); setPreview({ ...preview, result: value.preview }); setSaved(true);
      done();
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <>
    {!available.length && <Notice>Hãy tạo mẫu ca trước khi lập lịch lặp.</Notice>}
    <form onSubmit={showPreview} onChange={event => {
      if (!(event.target instanceof HTMLInputElement && event.target.name === 'offDate')) invalidate();
    }}>
      <fieldset disabled={busy}>
        <div className="rotation-fields"><Fields fields={[
          { name: 'startDate', label: 'Ngày bắt đầu', type: 'date', value: config?.startDate ?? dayOffset(today, 1) },
          { name: 'endDate', label: 'Ngày kết thúc (tùy chọn)', type: 'date', required: false, value: config?.endDate ?? '' },
          { name: 'cadence', label: 'Chu kỳ A/B', options: [{ label: 'Theo ngày đi làm', value: 'workday' },
            { label: 'Theo tuần', value: 'week' }], value: config?.cadence ?? 'workday' },
          { name: 'first', label: 'Lượt đầu', options: [{ label: 'Lịch A', value: 'A' }, { label: 'Lịch B', value: 'B' }], value: config?.first ?? 'A' },
        ]} /></div>
        <div className="rotation-fields"><Fields fields={[
          { name: 'a1', label: 'Lịch A · Ca 1', options, value: config?.a[0] },
          { name: 'a2', label: 'Lịch A · Ca 2', options, value: config?.a[1] },
          { name: 'b1', label: 'Lịch B · Ca 1', options, value: config?.b[0] },
          { name: 'b2', label: 'Lịch B · Ca 2', options, value: config?.b[1] },
        ]} /></div>
        <fieldset className="rotation-weekdays">
          <legend>Ngày nghỉ hằng tuần</legend>
          {weekdays.map((label, index) => <label className="check-field" key={label}>
            <input type="checkbox" name="weekdaysOff" value={index} defaultChecked={config?.weekdaysOff.includes(index) ?? false} />
            {label}
          </label>)}
        </fieldset>
        <div className="rotation-off">
          <label className="field">Ngày nghỉ thêm<input type="date" name="offDate" value={offDate} onChange={event => setOffDate(event.target.value)} /></label>
          <button type="button" className="button" disabled={!offDate || daysOff.includes(offDate)} onClick={() => {
            setDaysOff([...daysOff, offDate].sort()); setOffDate(''); invalidate();
          }}>Thêm ngày nghỉ</button>
        </div>
        {daysOff.length > 0 && <div className="rotation-off-list">
          {daysOff.map(date => <button className="button button-sm" type="button" key={date} aria-label={'Bỏ ngày nghỉ ' + dd(date)}
            onClick={() => { setDaysOff(daysOff.filter(day => day !== date)); invalidate(); }}>{dd(date)} ×</button>)}
        </div>}
        <Fields fields={[{ name: 'enabled', label: 'Tự tạo ca theo lịch A/B', type: 'checkbox', value: config?.enabled ?? true }]} />
        <div className="inline-actions rotation-actions">
          <button type="submit" className="button" disabled={!available.length}>Xem trước</button>
          <button type="button" className="button primary" disabled={!preview || saved} onClick={() => void save()}>Xác nhận lịch</button>
        </div>
        {!preview && available.length > 0 && <p className="rotation-confirmation-hint">Xem trước để kiểm tra ca trước khi xác nhận.</p>}
      </fieldset>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {preview && <div className="rotation-preview">
      <p role="status">{saved ? 'Đã áp dụng lịch. ' : ''}Đến {dd(preview.result.through)} · {preview.result.saved} ca tạo hoặc cập nhật
        {' · '}{preview.result.removed} ca tự động gỡ khỏi lịch</p>
      <Table mobileCards headers={['Ngày', 'Lượt', 'Ca làm việc', 'Ghi chú']} rows={preview.result.days.map(day => ({
        key: day.date,
        cells: [dd(day.date), day.phase ?? '—', <span className="stack-cell">{day.shifts.map(shift =>
          <span key={shift.id}>{shift.name} · {hm(shift.startsAt)}–{hm(shift.endsAt)}</span>)}</span>,
          day.issue ?? (day.phase ? 'Sẵn sàng' : preview.config.enabled ? 'Nghỉ hoặc ngoài kỳ lặp' : 'Đã tắt lịch lặp')],
      }))} empty="Lịch chưa đến phạm vi tạo ca 30 ngày." />
    </div>}
  </>;
}

function EmployeeRotation({ client, employeeId, today, shifts, done }: Omit<ConfigurationProps, 'initial'>) {
  const [rotation, setRotation] = useState<ShiftRotation | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void client.call<ShiftRotation | null>('/admin/rotations/' + employeeId).then(value => {
      if (active) setRotation(value);
    }).catch(error => { if (active) setError(errorText(error)); });
    return () => { active = false; };
  }, [client, employeeId]);
  if (error) return <Notice>{error}</Notice>;
  if (rotation?.config.mode === 'fixed' && scheduleActiveOn(rotation.config, today)) {
    return <Notice>Nhân viên đang dùng lịch ca cố định. Mở Phân ca → Lặp theo ngày trong tuần để tắt lịch trước khi chuyển sang A/B.</Notice>;
  }
  return rotation === undefined ? <Loading /> : <Configuration client={client} employeeId={employeeId} today={today}
    shifts={shifts} initial={rotation} done={done} />;
}

export function RotationSettings({ client, staff, today, shifts, done, revision }: {
  client: Client; staff: User[]; today: string; shifts: Shift[]; done(): void; revision: number;
}) {
  const [employeeId, setEmployeeId] = useState('');
  return <details className="card section-card rotation-settings">
    <summary>Lịch lặp A/B</summary>
    <p>Mỗi ngày đi làm có hai ca. Lịch tự bổ sung đến 30 ngày tới. Chế độ theo tuần đổi lượt vào thứ Hai, kể cả khi có ngày nghỉ.</p>
    <label className="field">Nhân viên lập lịch<select value={employeeId} onChange={event => setEmployeeId(event.target.value)}>
      <option value="">Chọn nhân viên</option>
      {staff.filter(user => user.enabled).map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
    </select></label>
    {employeeId && <EmployeeRotation key={employeeId + ':' + revision} client={client} employeeId={employeeId} today={today} shifts={shifts} done={done} />}
  </details>;
}
