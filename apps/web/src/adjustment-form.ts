import { workDate } from '../../../packages/shared/attendance';
import type { Attendance } from '../../../packages/types';
import { asText, hm, localTime, type Field } from './ui';

export const reasonField: Field = { name: 'reason', label: 'Lý do', type: 'textarea', minLength: 5, placeholder: 'Nhập lý do để lưu vào nhật ký' };

export function asDateTime(iso?: string | null) { return iso ? workDate(iso) + 'T' + hm(iso) : ''; }
export function adjustmentFields(options: { value: string; label: string }[], row?: Attendance): Field[] {
  return [{ name: 'assignmentId', label: 'Ca làm việc', options, value: options.length === 1 ? options[0].value : undefined },
    { name: 'checkIn', label: 'Giờ vào ca (giờ Việt Nam)', type: 'datetime-local', value: asDateTime(row?.checkIn) },
    { name: 'checkOut', label: 'Giờ ra ca (giờ Việt Nam)', type: 'datetime-local', value: asDateTime(row?.checkOut), required: false },
    reasonField];
}
export const adjustmentInput = (data: FormData) => ({
  assignmentId: asText(data, 'assignmentId'), checkIn: localTime(asText(data, 'checkIn')),
  checkOut: asText(data, 'checkOut') ? localTime(asText(data, 'checkOut')) : null, reason: asText(data, 'reason'),
});
