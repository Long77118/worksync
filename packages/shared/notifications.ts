import type { Assignment, Attendance } from '../types';
import { workDate } from './attendance';

export const notificationGroups = {
  'before-in': 'Chuẩn bị vào ca',
  'missed-in': 'Quên chấm vào',
  'before-out': 'Chuẩn bị tan ca',
  'missed-out': 'Quên chấm ra',
  completed: 'Hoàn thành ngày làm việc',
} as const;
export type NotificationGroup = keyof typeof notificationGroups;
export type NotificationTone = 'fun' | 'serious';
export interface NotificationTemplate {
  id: string;
  group: NotificationGroup;
  tone: NotificationTone;
  title: string;
  message: string;
}
export const reminderRules = [
  { id: 'startBefore', label: 'Trước giờ vào ca', field: 'startsAt', direction: -1, group: 'before-in' },
  { id: 'startFirst', label: 'Sau giờ vào ca (lần 1)', field: 'startsAt', direction: 1, group: 'missed-in' },
  { id: 'startSecond', label: 'Sau giờ vào ca (lần 2)', field: 'startsAt', direction: 1, group: 'missed-in' },
  { id: 'endBefore', label: 'Trước giờ tan ca', field: 'endsAt', direction: -1, group: 'before-out' },
  { id: 'endFirst', label: 'Sau giờ tan ca (lần 1)', field: 'endsAt', direction: 1, group: 'missed-out' },
  { id: 'endSecond', label: 'Sau giờ tan ca (lần 2)', field: 'endsAt', direction: 1, group: 'missed-out' },
] as const;
export type ReminderRule = typeof reminderRules[number];
export interface NotificationConfig {
  enabled: boolean;
  offsets: Record<ReminderRule['id'], number>;
}
export const defaultNotificationConfig: NotificationConfig = {
  enabled: true, offsets: { startBefore: 10, startFirst: 5, startSecond: 15, endBefore: 5, endFirst: 10, endSecond: 30 },
};
export interface NotificationPreferences { chime?: boolean; vibration?: boolean; reminders?: boolean; enabled: boolean; tone: NotificationTone; inApp: boolean }
export const defaultNotificationPreferences: NotificationPreferences = { enabled: false, tone: 'fun', inApp: true, reminders: true };
export interface NotificationSettings {
  config?: NotificationConfig;
  subscriptionDigest?: string | null;
  preferences: NotificationPreferences;
  publicKey: string | null;
}
export interface NotificationLog {
  id: string; at: string; userId: string; title: string; outcome: 'accepted' | 'failed' | 'retry';
  kind: 'reminder' | 'test'; attempt: number; detail: string;
}

const fun: Record<NotificationGroup, [string, string][]> = {
  'before-in': [
    ['Alo, ca sắp tới!', 'Còn ít phút nữa là tới ca. Mở WorkSync khi bạn đã sẵn sàng nha.'],
    ['Cà phê điểm danh', 'Cà phê có mặt rồi. Tới lượt bạn chấm vào khi tới nơi.'],
    ['Ca mới đang tải', 'Chuẩn bị thôi, ca làm sắp chạy tới màn hình của bạn.'],
    ['Gõ cửa nhẹ một cái', 'Ca làm đứng ngoài cửa rồi. Nhớ chấm vào khi sẵn sàng.'],
    ['Bảng công chào buổi mới', 'Bảng công đã mở mắt. Bạn sắp tới giờ vào ca rồi đó.'],
    ['Tới khúc nhạc dạo', 'Ca mới sắp bắt đầu. Khi đến nơi, nhớ chấm vào nha.'],
    ['Chuông báo dịu dàng', 'Nhắc nhẹ nè, sắp tới giờ vào ca rồi.'],
    ['Hôm nay lên sóng', 'Bạn sắp tới giờ xuất hiện. Nhớ chấm vào ca khi tới nơi.'],
    ['Ca làm nhắn một tiếng', 'Tui sắp bắt đầu rồi nè. Bạn nhớ chấm vào nghen.'],
    ['Bấm nút mở màn', 'Tới nơi rồi thì chấm vào để mở màn ca này nha.'],
    ['Khởi động nhẹ', 'Sắp tới ca. Thả lỏng vai, chuẩn bị chấm vào thôi.'],
    ['Một chiếc nhắc nhỏ', 'Ca sắp bắt đầu, nhớ ghé qua bảng công khi tới nơi.'],
    ['Ra sân thôi', 'Ca sắp khai màn. Chấm vào khi bạn đã có mặt nha.'],
    ['Có lịch hẹn với ca', 'Sắp tới giờ hẹn rồi. Bảng công đợi bạn chấm vào.'],
    ['Nhạc hiệu ca làm', 'Téng teng! Sắp tới giờ vào ca của bạn.'],
    ['Trang mới chuẩn bị mở', 'Mở WorkSync chấm vào khi bạn bắt đầu ca nha.'],
    ['Bàn làm việc gọi nhẹ', 'Sắp vào ca rồi. Tới nơi nhớ báo một tiếng qua nút chấm vào.'],
    ['Mở màn cái rẹt', 'Sắp tới ca, chuẩn bị sẵn sàng rồi chấm vào nha.'],
    ['Một phút chỉnh áo', 'Ca sắp bắt đầu. Chấm vào khi bạn đã có mặt.'],
    ['Gửi bạn chiếc chuông', 'Chuông chỉ nhắc nhẹ là tới giờ chuẩn bị vào ca rồi.'],
  ],
  'missed-in': [
    ['Alo, người đâu rồi?', 'Bạn có mặt rồi thì chấm vào giúp bảng công nhận ra bạn nha.'],
    ['Bảng công chưa bắt sóng', 'Bảng công chưa thấy giờ vào. Đã tới nơi thì chấm vào nghen.'],
    ['Ủa, thiếu một dấu tích', 'Ca này còn thiếu giờ vào. Mở WorkSync để kiểm tra nha.'],
    ['Ca đã bắt đầu nè', 'Nếu bạn đã tới nơi, nhớ gửi bảng công một lượt chấm vào.'],
    ['Một ô còn trống', 'Ô giờ vào đang để dành cho bạn. Chấm vào khi có mặt nhé.'],
    ['Nhắc nhẹ xíu thôi', 'WorkSync chưa ghi giờ vào ca này. Bạn kiểm tra nghen.'],
    ['Bảng công đứng hình', 'Tui chưa thấy giờ vào. Nếu đã tới, bấm chấm vào giúp tui nha.'],
    ['Chờ bạn điểm danh', 'Ca đã bắt đầu. Có mặt rồi thì mở WorkSync chấm vào.'],
    ['Cà phê nhắc hộ', 'Một ngụm cà phê, một lượt chấm vào nếu bạn đã đến nơi.'],
    ['Chiếc nút còn chờ', 'Nút chấm vào vẫn đang đợi. Có mặt rồi thì ghé qua nha.'],
    ['Chưa nhận được tín hiệu', 'Nếu bạn đang ở nơi làm việc, nhớ chấm vào ca này nha.'],
    ['Giờ vào đi đâu ta?', 'Bảng công còn thiếu giờ vào. Bạn kiểm tra lại một chút nhé.'],
    ['Có mặt thì báo tui', 'WorkSync đang đợi lượt chấm vào của ca này.'],
    ['Một chiếc ping', 'Ca này chưa có lượt chấm vào. Tới nơi rồi nhớ bấm nha.'],
    ['Bảng công loay hoay', 'Muốn ghi giờ vào lắm mà còn chờ bạn bấm một cái.'],
    ['Bạn có tin nhắc', 'Giờ vào ca chưa được ghi. Mở WorkSync khi bạn đã có mặt.'],
    ['Đang tìm dấu chấm', 'Tìm tới ô giờ vào mà chưa thấy. Bạn kiểm tra nha.'],
    ['Màn mở đầu còn thiếu', 'Ca đã chạy rồi, bạn nhớ chấm vào nếu đã tới.'],
    ['Tới rồi thì hú', 'Hú bảng công bằng một lượt chấm vào nha.'],
    ['Đợi một cái bấm', 'Nếu đã tới chỗ làm, bạn bấm chấm vào cho đủ bảng công nhé.'],
  ],
  'before-out': [
    ['Sắp được nghỉ rồi', 'Tới giờ về nhớ chấm ra để bảng công đủ bộ nha.'],
    ['Sắp tới đoạn kết', 'Ca sắp hết. Khi kết thúc công việc, nhớ chấm ra nghen.'],
    ['Còn một nút nữa', 'Khi tan ca, bấm chấm ra để khép lại ca này nha.'],
    ['Dọn bàn từ từ', 'Sắp tan ca rồi. Nhớ chấm ra lúc bạn kết thúc công việc.'],
    ['Có mùi tan ca', 'Sắp tới giờ về, nhớ để lại một dấu chấm ra.'],
    ['Sắp hạ màn', 'Khi ca kết thúc, nhớ bấm chấm ra trước khi về.'],
    ['Cái túi chuẩn bị về', 'Bạn cũng sắp tan ca. Lúc về nhớ chấm ra nhé.'],
    ['Sắp đóng ngoặc', 'Ca này còn dấu chấm ra để đóng ngoặc thôi.'],
    ['Điệp khúc cuối ca', 'Sắp tới nhịp cuối rồi. Nhớ ghi giờ ra khi tan ca.'],
    ['Một chiếc cạ cuối ngày', 'WorkSync nhắc nhẹ, lúc tan ca bấm chấm ra nha.'],
    ['Tới khúc xếp ghế', 'Ca sắp hết. Chấm ra khi bạn hoàn thành công việc.'],
    ['Nhà đang vẫy tay', 'Sắp đến giờ tan ca. Nhớ chấm ra trước khi về nghen.'],
    ['Cuối ca có hẹn', 'Đừng quên cuộc hẹn với nút chấm ra khi tan ca.'],
    ['Mấy phút nữa thôi', 'Sắp kết thúc ca rồi. Lúc rời ca nhớ ghi giờ ra.'],
    ['Tắt máy, nhớ chấm', 'Sắp kết thúc công việc. Nhớ để WorkSync ghi giờ ra nha.'],
    ['Sắp hết tập này', 'Khi ca kết thúc, chấm ra để bảng công có đoạn kết.'],
    ['Bảng công ngó đồng hồ', 'Sắp tới giờ tan ca rồi. Khi về nhớ chấm ra.'],
    ['Nghỉ tay sắp tới', 'Tới giờ về mình chấm ra một cái rồi nghỉ nha.'],
    ['Nhạc cuối ca lên rồi', 'Tới giờ kết thúc công việc, đừng quên chấm ra.'],
    ['Nhắc nhẹ trước khi về', 'Tới lúc tan ca, chấm ra giúp bảng công đủ giờ nha.'],
  ],
  'missed-out': [
    ['Bảng công còn thức', 'Ca đã hết mà giờ ra còn trống. Bạn mở WorkSync kiểm tra nha.'],
    ['Chiếc dấu chấm cuối', 'Tới giờ tan ca rồi. Nếu đã kết thúc, nhớ chấm ra nghen.'],
    ['Ơ, giờ ra đâu rồi?', 'WorkSync chưa thấy giờ ra của ca này. Bạn kiểm tra nha.'],
    ['Bảng công chưa khép sổ', 'Kết thúc công việc rồi thì chấm ra cho đủ hai đầu ca nhé.'],
    ['Đợi thêm một cái bấm', 'Ca đã hết giờ. Nếu xong việc, nhớ bấm chấm ra.'],
    ['Ca còn mở cửa', 'Giờ ra chưa được ghi. Bạn ghé WorkSync kiểm tra nghen.'],
    ['Sổ công hơi lưu luyến', 'Bạn đã tan ca thì nhớ ghi giờ ra để sổ công khép lại.'],
    ['Một ô đang nháy mắt', 'Ô giờ ra còn trống. Nếu đã xong việc, mở WorkSync nha.'],
    ['Ping sau giờ tan ca', 'Bảng công chưa có giờ ra. Đã kết thúc rồi thì chấm ra nhé.'],
    ['Đoạn kết còn thiếu', 'Ca này chưa ghi giờ ra. Bạn xem lại trước khi nghỉ nha.'],
    ['Nút chấm ra hỏi thăm', 'Nếu bạn xong ca rồi thì ghé bấm tui một cái nha.'],
    ['Chưa hết phần kết', 'Bạn còn một lượt chấm ra cần kiểm tra trong WorkSync.'],
    ['Bảng công chờ chào tạm biệt', 'Lúc xong ca, nhớ chấm ra để bảng công biết nha.'],
    ['Cái ghế nghỉ rồi', 'Nếu bạn cũng xong việc, nhớ ghi giờ ra cho ca này.'],
    ['Nhắc một xíu cuối ca', 'WorkSync chưa thấy giờ ra. Bạn kiểm tra lại nghen.'],
    ['Một chiếc giờ ra', 'Ca này còn thiếu lượt chấm ra. Đã xong thì mở WorkSync nha.'],
    ['Đèn bảng công còn sáng', 'Nếu đã tan ca, bạn chấm ra để khép ca này nhé.'],
    ['Còn dấu vết bé xíu', 'Giờ ra chưa được ghi. Bạn kiểm tra lại ca này nha.'],
    ['Đừng bỏ quên đoạn cuối', 'Xong việc rồi thì dành một nhịp để chấm ra nghen.'],
    ['Hẹn gặp lại, nhớ chấm ra', 'Ca đã qua giờ kết thúc. Mở WorkSync để kiểm tra giờ ra.'],
  ],
  completed: [
    ['Nhiệm vụ hoàn thành!', 'Bảng công đã đủ các ca. Nghỉ ngơi thôi!'],
    ['Chốt sổ gọn gàng', 'Các lượt trong ngày đã đầy đủ. Hẹn gặp ở ca sau nha.'],
    ['Hạ màn đẹp rồi', 'Tất cả các ca trong ngày đã ghi xong. Chúc bạn nghỉ vui.'],
    ['Bảng công thả tim', 'Hôm nay đủ giờ vào và ra. Bạn có thể yên tâm nghỉ ngơi.'],
    ['Đủ bộ hai đầu ca', 'Các ca đã được ghi đầy đủ. Mình tan làm thôi.'],
    ['Tập hôm nay đã hết', 'Bảng công có cái kết trọn vẹn. Hẹn gặp lại nhé.'],
    ['Đã gấp sổ', 'Ghi xong các lượt trong ngày rồi. Thả lỏng vai nha.'],
    ['Xong xuôi cái rẹt', 'Các ca của bạn đã có đủ giờ vào và ra.'],
    ['Bảng công gật đầu', 'Đủ các lượt rồi. Chúc bạn có khoảng nghỉ dễ chịu.'],
    ['Dấu tích cuối cùng', 'Bạn đã hoàn tất chấm công cho ngày làm việc này.'],
    ['Một ngày tròn trịa', 'Giờ vào và ra đã đủ. Tới lúc nghỉ rồi nha.'],
    ['Rút dây sạc công việc', 'Các ca hôm nay đã ghi đủ. Sạc lại năng lượng thôi.'],
    ['Màn hình báo xong', 'Mọi lượt chấm công đã hoàn tất. Hẹn gặp lại nghen.'],
    ['Cả ngày đã lưu', 'Bảng công đủ dữ liệu rồi. Bạn nghỉ ngơi nhé.'],
    ['Gửi bạn một cái vẫy tay', 'Các ca đã hoàn tất chấm công. Hẹn gặp ca sau.'],
    ['Nút chấm công nghỉ tay', 'Bạn đã ghi đủ công cho ngày làm việc này.'],
    ['Kết ngày gọn đẹp', 'Tất cả giờ vào và ra đã được ghi. Chúc bạn nghỉ vui.'],
    ['Về thôi, bảng công đủ rồi', 'Ngày làm việc đã hoàn tất chấm công.'],
    ['Xong ca cuối', 'Bảng công trong ngày đã đủ. Giờ là thời gian của bạn.'],
    ['Khép ngày nhẹ nhàng', 'Các lượt chấm công đã đủ. Chúc bạn có một khoảng nghỉ thật ổn.'],
  ],
};
const serious: Record<NotificationGroup, [string, string][]> = {
  'before-in': [
    ['Nhắc giờ bắt đầu ca', 'Ca của bạn sắp bắt đầu. Vui lòng chấm vào khi có mặt.'],
    ['Sắp tới giờ vào ca', 'Mở WorkSync để ghi giờ vào khi bạn đến nơi làm việc.'],
    ['Chuẩn bị vào ca', 'Vui lòng kiểm tra lịch và thực hiện chấm vào khi bắt đầu.'],
  ],
  'missed-in': [
    ['Chưa ghi nhận giờ vào', 'Ca đã bắt đầu. Vui lòng chấm vào nếu bạn đã có mặt.'],
    ['Kiểm tra chấm vào', 'Hệ thống chưa nhận được lượt chấm vào cho ca này.'],
    ['Nhắc chấm công vào ca', 'Vui lòng mở WorkSync để kiểm tra giờ vào của ca hiện tại.'],
  ],
  'before-out': [
    ['Sắp kết thúc ca', 'Vui lòng chấm ra khi hoàn tất công việc.'],
    ['Nhắc giờ tan ca', 'Ca của bạn gần kết thúc. Nhớ ghi giờ ra trên WorkSync.'],
    ['Chuẩn bị tan ca', 'Vui lòng kiểm tra chấm công khi rời ca.'],
  ],
  'missed-out': [
    ['Chưa ghi nhận giờ ra', 'Nếu đã kết thúc công việc, vui lòng mở WorkSync để chấm ra.'],
    ['Kiểm tra chấm ra', 'Ca đã qua giờ kết thúc và chưa có lượt chấm ra.'],
    ['Nhắc chấm công ra ca', 'Vui lòng kiểm tra giờ ra của ca trên WorkSync.'],
  ],
  completed: [
    ['Đã hoàn tất chấm công', 'Các ca trong ngày đã có đầy đủ giờ vào và giờ ra.'],
    ['Hoàn thành ngày làm việc', 'Bảng công đã cập nhật tất cả các ca của bạn.'],
    ['Đã ghi đủ lượt trong ngày', 'Bạn có thể xem thông tin từng ca trong Lịch sử.'],
  ],
};
export const builtInTemplates: NotificationTemplate[] = (['fun', 'serious'] as const).flatMap(tone =>
  Object.entries(tone === 'fun' ? fun : serious).flatMap(([group, messages]) =>
    messages.map(([title, message], index) => ({
      id: 'builtin-' + tone + '-' + group + '-' + (index + 1), group: group as NotificationGroup, tone, title, message,
    }))));


export function completedWorkDate(assignments: Assignment[], records: Attendance[], now: string) {
  const byId = new Map(records.map(row => [row.assignmentId, row]));
  const groups = new Map<string, Assignment[]>();
  for (const shift of assignments) {
    const group = groups.get(shift.date) ?? [];
    group.push(shift);
    groups.set(shift.date, group);
  }
  const today = workDate(now);
  for (const day of [...groups.keys()].sort().reverse()) {
    const shifts = groups.get(day) ?? [];
    const closed = shifts.map(s => byId.get(s.id)?.checkOut);
    if (closed.every(at => at && at <= now) && closed.some(at => at && workDate(at) === today)) return day;
  }
  return null;
}
