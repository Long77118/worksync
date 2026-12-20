import { useEffect, useRef } from 'react';
import { playChime, vibrate } from './notification-effects';
import { Bell, Coffee } from 'lucide-react';
import { policyOf } from '../../../packages/shared/attendance-policy';
import { assignmentKey, MINUTE } from '../../../packages/shared/attendance';
import { breakRules, breakState, localHour } from '../../../packages/shared/reminders';
import type { NotificationSettings } from '../../../packages/shared/notifications';
import type { EmployeeHome } from '../../../packages/types';
import type { attendanceView } from './attendance-view';

type View = ReturnType<typeof attendanceView>;
interface Props {
  hideFixed?: boolean;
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

// Use the existing server clock. A new mount or returning from a suspended tab must stay quiet.
function LocalCue({ settings, epoch, times }: { settings: NotificationSettings; epoch: number; times: number[] }) {
  const last = useRef(epoch);
  useEffect(() => {
    const before = last.current;
    last.current = epoch;
    const prefs = settings.preferences;
    if (prefs.enabled || epoch - before > 3000 || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    if (!times.some(time => before < time && time <= epoch)) return;
    if (prefs.chime) playChime();
    if (prefs.vibration) vibrate();
  }, [settings, epoch, times]);
  return null;
}

export function ShiftReminder({ hideFixed, settings, home, view, now, blocked, busy, confirming, punch }: Props) {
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
      const { breakMinutes } = policyOf(first);
      const left = pause.remaining;
      const level = left <= 0 ? 'late' : left <= 10 * MINUTE ? 'soon' : left <= 30 * MINUTE ? 'watch' : 'rest';
      const elapsed = Math.floor((epoch - pause.start) / MINUTE);
      const ready = current === middle && action === 'in';
      return <section className="shift-reminder" data-level={level} aria-label="Nghỉ giữa ca">
        <div className="reminder-heading"><Coffee size={20} aria-hidden="true" />
          <strong role="status">{left <= 0 ? 'Đã hết giờ nghỉ' : left <= 10 * MINUTE ? 'Sắp hết giờ nghỉ' : fun ? 'Nghỉ một chút nha!' : 'Đang nghỉ giữa ca'}</strong>
          <time role="timer" aria-label="Thời gian nghỉ còn lại">{countdown(left)}</time>
        </div>
        <LocalCue settings={settings} epoch={epoch} times={breakRules.map(rule => pause.deadline - rule.minutes * MINUTE)} />
        <progress aria-label="Số phút đã nghỉ" value={Math.min(breakMinutes, elapsed)} max={breakMinutes}/>
        <div className="reminder-line">
          <p>Đã nghỉ {elapsed}/{breakMinutes} phút<br />Quay lại lúc <b>{localHour(pause.deadline)}</b>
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
  const times = (leaving ? [-offsets.endBefore, offsets.endFirst, offsets.endSecond]
    : [-offsets.startBefore, offsets.startFirst, offsets.startSecond]).map(offset => Date.parse(at) + offset * MINUTE);
  const cue = <LocalCue settings={settings} epoch={epoch} times={times} />;
  if (hideFixed || epoch < times[0]) return <>{cue}</>;
  const late = -delta >= (leaving ? offsets.endFirst : offsets.startFirst) * MINUTE;
  const heading = delta > 0 ? (leaving ? 'Sắp tan ca' : 'Sắp vào ca')
    : leaving ? 'Bạn chưa chấm ra' : 'Bạn chưa chấm vào';
  return <>{cue}<section className="shift-reminder" data-level={late ? 'late' : delta > 0 ? 'rest' : 'soon'} aria-label="Nhắc chấm công">
    <div className="reminder-heading"><Bell size={19} aria-hidden="true" /><strong role="status">{heading} · {localHour(at)}</strong></div>
    <div className="reminder-line">
      <p>{item.shift.name}{delta > 0 ? ' · Còn ' + Math.ceil(delta / MINUTE) + ' phút'
        : ' · ' + (fun ? 'Nhớ điểm danh nha!' : 'Vui lòng xác nhận giờ công.')}</p>
      {(!leaving || delta <= 0) && button(leaving ? 'Chấm ra ngay' : 'Chấm vào ngay')}
    </div>
  </section></>;
}
