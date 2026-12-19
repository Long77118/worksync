import { Bell, Coffee } from 'lucide-react';
import { assignmentKey, flexibleBreakMinutes, MINUTE } from '../../../packages/shared/attendance';
import { breakState, localHour } from '../../../packages/shared/reminders';
import type { NotificationSettings } from '../../../packages/shared/notifications';
import type { EmployeeHome } from '../../../packages/types';
import type { attendanceView } from './attendance-view';

type View = ReturnType<typeof attendanceView>;
interface Props {
  settings?: NotificationSettings;
  home: EmployeeHome;
  view: View;
  now: string;
  blocked: boolean;
  busy: boolean;
  confirming: boolean;
  punch(): void;
}

function countdown(ms: number) {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}

export function ShiftReminder({ settings, home, view, now, blocked, busy, confirming, punch }: Props) {
  if (!settings?.config?.enabled || settings.preferences.reminders === false) return null;
  const epoch = Date.parse(now);
  const { current, action, next } = view;
  const fun = settings.preferences.tone === 'fun';
  const button = (label: string) => !blocked && action && <button type="button" className="reminder-action" disabled={busy} onClick={punch}>
    {busy ? 'Đang xác minh…' : confirming ? 'Mở passkey' : label}
  </button>;

  const middle = view.shifts.find(item => item.shift.flex?.action === 'in' && !item.row);
  if (middle) {
    const first = home.records.find(r => r.assignmentId === assignmentKey(middle.shift.userId, middle.shift.date));
    const pause = breakState(middle.shift, first, middle.row, epoch);
    if (pause && pause.deadline >= pause.opens && pause.deadline < pause.closes) {
      const left = pause.remaining;
      const level = left <= 0 ? 'late' : left <= 10 * MINUTE ? 'soon' : left <= 30 * MINUTE ? 'watch' : 'rest';
      const elapsed = Math.floor((epoch - pause.start) / MINUTE);
      const ready = current === middle && action === 'in';
      return <section className="shift-reminder" data-level={level} aria-label="Nghỉ giữa ca">
        <div className="reminder-heading"><Coffee size={20} aria-hidden="true" />
          <strong role="status">{left <= 0 ? 'Đã hết giờ nghỉ' : left <= 10 * MINUTE ? 'Sắp hết giờ nghỉ' : fun ? 'Nghỉ một chút nha!' : 'Đang nghỉ giữa ca'}</strong>
          <time role="timer" aria-label="Thời gian nghỉ còn lại">{countdown(left)}</time>
        </div>
        <progress aria-label="Số phút đã nghỉ" value={Math.min(flexibleBreakMinutes, elapsed)} max={flexibleBreakMinutes}/>
        <div className="reminder-line">
          <p>Đã nghỉ {elapsed}/{flexibleBreakMinutes} phút<br />Quay lại lúc <b>{localHour(pause.deadline)}</b>
            {epoch < pause.opens && <> · Mở chấm vào lúc {localHour(pause.opens)}</>}</p>
          {ready && button('Vào ca giữa')}
        </div>
      </section>;
    }
  }

  const leaving = action === 'out';
  const item = action ? current : next;
  if (!item || item.shift.flex?.action === (leaving ? 'out' : 'in')) return null;
  const at = leaving ? item.shift.endsAt : item.shift.startsAt;
  const delta = Date.parse(at) - epoch;
  const offsets = settings.config.offsets;
  if (delta > (leaving ? offsets.endBefore : offsets.startBefore) * MINUTE) return null;
  const late = -delta >= (leaving ? offsets.endFirst : offsets.startFirst) * MINUTE;
  const heading = delta > 0 ? (leaving ? 'Sắp tan ca' : 'Sắp vào ca')
    : leaving ? 'Bạn chưa chấm ra' : 'Bạn chưa chấm vào';
  return <section className="shift-reminder" data-level={late ? 'late' : delta > 0 ? 'rest' : 'soon'} aria-label="Nhắc chấm công">
    <div className="reminder-heading"><Bell size={19} aria-hidden="true" /><strong role="status">{heading} · {localHour(at)}</strong></div>
    <div className="reminder-line">
      <p>{item.shift.name}{delta > 0 ? ' · Còn ' + Math.ceil(delta / MINUTE) + ' phút'
        : ' · ' + (fun ? 'Nhớ điểm danh nha!' : 'Vui lòng xác nhận giờ công.')}</p>
      {(!leaving || delta <= 0) && button(leaving ? 'Chấm ra ngay' : 'Chấm vào ngay')}
    </div>
  </section>;
}
