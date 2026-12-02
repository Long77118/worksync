import { useEffect, useState, type FormEvent } from 'react';
import type { CheckedRotationPreview, FixedScheduleConfig, Shift, ShiftRotation, User } from '../../../packages/types';
import { assignmentSlots } from '../../../packages/shared/attendance';
import { fixedScheduleSlots, scheduleActiveOn } from '../../../packages/shared/rotations';
import { errorText, type Client, UIError } from './client';
import { ScheduleChanges, ScheduleDaySummary } from './rotations';
import { asText, dd, Fields, Loading, Notice, Table } from './ui';

const weekdays = [
  [1, 'Thứ Hai'], [2, 'Thứ Ba'], [3, 'Thứ Tư'], [4, 'Thứ Năm'], [5, 'Thứ Sáu'], [6, 'Thứ Bảy'], [0, 'Chủ nhật'],
] as const;

interface ScheduleProps {
  client: Client;
  today: string;
  startDate: string;
  shifts: Shift[];
  setBusy(busy: boolean): void;
  saved(date: string): void;
}

function ScheduleForm({ client, employeeId, initial, startDate, shifts, setBusy, saved }: ScheduleProps & {
  employeeId: string; initial: ShiftRotation | null;
}) {
  const current = initial?.config.mode === 'fixed' ? initial.config : undefined;
  const [revision, setRevision] = useState(initial?.revision ?? null);
  const [preview, setPreview] = useState<{ config: FixedScheduleConfig; plan: CheckedRotationPreview }>();
  const [busy, setWorking] = useState(false);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState('');
  const path = '/admin/rotations/' + employeeId;
  const available = new Map(shifts.map(shift => [shift.id, shift]));
  const slots = current ? fixedScheduleSlots(current) : [];
  for (const slot of slots) {
    const savedShift = initial?.shifts[slot.shiftId];
    if (savedShift && !available.has(savedShift.id)) available.set(savedShift.id, savedShift);
  }
  const options = [...available.values()].map(shift => ({ value: shift.id, label: shift.name + ' (' + shift.start + '–' + shift.end + ')' }));

  function invalidate() {
    setPreview(undefined); setApplied(false); setError('');
  }
  function working(value: boolean) {
    setWorking(value); setBusy(value);
  }
  async function showPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    invalidate();
    const fields = new FormData(event.currentTarget);
    const selected = new Set(fields.getAll('workdays').map(Number));
    const planned = assignmentSlots.map(slot => ({ slot, shiftId: asText(fields, 'shift' + slot) })).filter(slot => slot.shiftId);
    const config: FixedScheduleConfig = {
      mode: 'fixed', slots: planned,
      startDate: asText(fields, 'startDate'), endDate: asText(fields, 'endDate') || null,
      enabled: fields.has('enabled'), weekdaysOff: weekdays.map(([day]) => day).filter(day => !selected.has(day)),
      daysOff: current?.daysOff ?? [],
    };
    if (!planned.length) { setError('Hãy chọn ít nhất một mẫu ca.'); return; }
    if (!selected.size) { setError('Hãy chọn ít nhất một ngày đi làm trong tuần.'); return; }
    if (config.endDate && config.endDate < config.startDate) { setError('Ngày kết thúc phải từ ngày bắt đầu trở đi.'); return; }
    working(true);
    try {
      const plan = await client.call<CheckedRotationPreview>(path + '/preview', 'POST', config);
      setPreview({ config, plan });
    } catch (failure) { setError(errorText(failure)); }
    finally { working(false); }
  }
  async function save() {
    if (busy || applied || !preview) return;
    working(true); setError('');
    try {
      const { rotation, preview: plan } = await client.call<{ rotation: ShiftRotation; preview: CheckedRotationPreview }>(
        path, 'PUT', { config: preview.config, expectedRevision: revision, confirmation: preview.plan.confirmation });
      setRevision(rotation.revision);
      setPreview({ ...preview, plan });
      setApplied(true);
      saved(plan.days.find(day => day.changes.some(change => change.action === 'add' || change.action === 'update'))?.date
        ?? plan.days.find(day => day.shifts.length > 0)?.date ?? preview.config.startDate);
    } catch (failure) {
      setError(errorText(failure));
      if (failure instanceof UIError && failure.code === 'SCHEDULE_PREVIEW_CHANGED') {
        setPreview(undefined);
        try {
          const plan = await client.call<CheckedRotationPreview>(path + '/preview', 'POST', preview.config);
          setPreview({ config: preview.config, plan });
        } catch (failure) { setError(errorText(failure)); }
      }
    }
    finally { working(false); }
  }
  return <>
    {available.size === 0 && <Notice>Hãy tạo mẫu ca trước khi lập lịch ca cố định.</Notice>}
    <form onSubmit={showPreview} onChange={invalidate}>
      <fieldset className="fixed-schedule-fields" disabled={busy}>
        <div className="rotation-fields"><Fields fields={[
          ...assignmentSlots.map(slot => ({ name: 'shift' + slot, label: 'Mẫu ca ' + slot, required: false,
            value: slots.find(row => row.slot === slot)?.shiftId, options, emptyOption: 'Không phân ca ' + slot })),
          { name: 'startDate', label: 'Ngày bắt đầu', type: 'date', value: current?.startDate ?? startDate },
          { name: 'endDate', label: 'Ngày kết thúc (tùy chọn)', type: 'date', value: current?.endDate ?? '', required: false },
        ]} /></div>
        <fieldset className="rotation-weekdays">
          <legend>Ngày đi làm hằng tuần</legend>
          {weekdays.map(([day, label]) => <label className="check-field" key={day}>
            <input type="checkbox" name="workdays" value={day} defaultChecked={Boolean(current && !current.weekdaysOff.includes(day))} />{label}
          </label>)}
        </fieldset>
        <Fields fields={[{ name: 'enabled', label: 'Tự tạo ca theo lịch này', type: 'checkbox', value: current?.enabled ?? true }]} />
        <div className="modal-actions">
          <button className="button" type="submit" disabled={!available.size}>Xem trước</button>
          <button className="button primary" type="button" disabled={!preview || applied} onClick={() => void save()}>Xác nhận lịch</button>
        </div>
      </fieldset>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {preview && <div className="rotation-preview">
      <p role="status">{applied ? preview.config.enabled ? 'Đã lưu lịch ca cố định. ' : 'Đã tắt lịch ca cố định. ' : ''}
        Đến {dd(preview.plan.through)} · {preview.plan.saved} ca tạo hoặc cập nhật · {preview.plan.removed} ca tự động gỡ</p>
      <Table mobileCards headers={['Ngày', 'Ca làm việc', 'Ghi chú']} rows={preview.plan.days.map(day => ({
        key: day.date, cells: [dd(day.date), <ScheduleChanges day={day} />, <ScheduleDaySummary day={day} />],
      }))} empty="Chưa có ca trong phạm vi 30 ngày tới." />
    </div>}
  </>;
}

function LoadSchedule({ employeeId, ...props }: ScheduleProps & { employeeId: string }) {
  const [initial, setInitial] = useState<ShiftRotation | null>();
  const [error, setError] = useState('');
  const { client, today } = props;
  useEffect(() => {
    let active = true;
    void client.call<ShiftRotation | null>('/admin/rotations/' + employeeId).then(value => {
      if (active) setInitial(value);
    }).catch(failure => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [client, employeeId]);
  if (error) return <Notice>{error}</Notice>;
  if (initial === undefined) return <Loading />;
  if (initial && initial.config.mode !== 'fixed' && scheduleActiveOn(initial.config, today)) {
    return <Notice>Nhân viên đang dùng lịch lặp A/B. Hãy tắt lịch đó trong mục Lịch lặp A/B trước khi chuyển sang lịch ca cố định.</Notice>;
  }
  return <ScheduleForm employeeId={employeeId} initial={initial} {...props} />;
}

export function FixedSchedule({ staff, setBusy, ...props }: ScheduleProps & { staff: User[] }) {
  const [employeeId, setEmployeeId] = useState('');
  const [busy, setWorking] = useState(false);
  return <div className="fixed-schedule">
    <p className="modal-note">Chọn tối đa ba ca cho mỗi ngày đi làm. Lịch tự bổ sung đến 30 ngày tới và bỏ qua ngày nghỉ đã duyệt.</p>
    <label className="field">Nhân viên<select data-modal-focus disabled={busy} value={employeeId} onChange={event => setEmployeeId(event.target.value)}>
      <option value="">Chọn nhân viên</option>
      {staff.filter(user => user.enabled).map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
    </select></label>
    {employeeId && <LoadSchedule key={employeeId} employeeId={employeeId} {...props}
      setBusy={value => { setWorking(value); setBusy(value); }} />}
  </div>;
}
