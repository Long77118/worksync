import type { Assignment, Attendance } from '../types';
import { assignmentKey, checkInCloses, checkInOpens, breakDeadline, MINUTE, ZONE } from './attendance';
import type { NotificationTone, ReminderRule } from './notifications';

const clock = new Intl.DateTimeFormat('vi-VN', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const localHour = (at: string | number) => clock.format(new Date(at));

export function breakState(shift: Assignment, before: Attendance | undefined | null, row: Attendance | undefined | null, epoch: number) {
  if (shift.flex?.action !== 'in' || shift.id !== assignmentKey(shift.userId, shift.date, 2) || row?.checkIn
    || !before?.checkOut || before.flex?.action !== 'out' || before.assignmentId !== assignmentKey(shift.userId, shift.date)
    || before.userId !== shift.userId || before.date !== shift.date) return;
  const start = Date.parse(before.checkOut);
  const opens = checkInOpens(shift, before);
  const closes = checkInCloses(shift);
  if (epoch < start || epoch >= closes) return;
  const deadline = breakDeadline(before);
  if (deadline === undefined) return;
  return { start, deadline, opens, closes, remaining: deadline - epoch };
}

export const breakRules = [
  { id: 'break15', minutes: 15 }, { id: 'break5', minutes: 5 }, { id: 'breakEnd', minutes: 0 },
] as const;
export type BreakRule = typeof breakRules[number];

export function breakTitle(deadline: number, epoch: number, start: number) {
  const minutes = Math.ceil((deadline - epoch) / MINUTE);
  return minutes > 0 ? 'Còn ' + minutes + ' phút nghỉ · ' + localHour(deadline) : 'Đã hết ' + (deadline - start) / MINUTE + ' phút nghỉ';
}

export function breakMessage(rule: BreakRule, deadline: number, tone: NotificationTone, epoch: number, start: number) {
  const fun = tone === 'fun';
  const title = breakTitle(deadline, epoch, start);
  const message = rule.minutes === 15 ? (fun ? 'Nghỉ thêm chút nữa, rồi nhớ chấm vào ca giữa nha!' : 'Hãy chuẩn bị trở lại ca giữa.')
    : rule.minutes ? (fun ? 'Sắp đến giờ rồi, bạn nhớ chấm vào nhé!' : 'Vui lòng chấm vào khi quay lại làm việc.')
      : fun ? 'Trở lại rồi thì mình chấm vào ca giữa nhé!' : 'Vui lòng chấm vào ca giữa khi trở lại.';
  return { title, message };
}

export function shiftTitle(rule: ReminderRule, shift: Assignment, offset: number) {
  const at = localHour(shift[rule.field]);
  switch (rule.group) {
    case 'before-in': return 'Sắp vào ca · ' + at;
    case 'before-out': return 'Sắp tan ca · ' + at;
    case 'missed-in': return 'Chưa chấm vào · Ca ' + at + ' (+' + offset + ' phút)';
    case 'missed-out': return 'Chưa chấm ra · Tan ca ' + at + ' (+' + offset + ' phút)';
  }
}
