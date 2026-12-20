import type { AttendancePolicy, Settings } from '../../../packages/types';
import { defaultAttendancePolicy, policyBounds } from '../../../packages/shared/attendance-policy';
import { attendancePolicyForm } from '../../../packages/validation';
import { actionButton, EditSection } from './admin-controls';
import { UIError, type Client } from './client';
import { type Field, type ModalContent } from './ui';

const minuteLabels = {
  earlyCheckInMinutes: 'Chấm vào sớm',
  lateCheckOutMinutes: 'Chấm ra muộn',
  breakMinutes: 'Nghỉ giữa ca tối đa',
};
const minuteKeys = Object.keys(minuteLabels) as (keyof typeof minuteLabels)[];
const switches = {
  allowPendingCheckout: 'Cho vào ca giữa sớm khi yêu cầu quên chấm ra đang chờ duyệt',
  allowOverlongBreak: 'Cho vào ca giữa khi nghỉ quá hạn và đánh dấu để đối soát',
};
const switchKeys = Object.keys(switches) as (keyof typeof switches)[];

function policyFields(policy: AttendancePolicy): Field[] {
  return [
    ...minuteKeys.map(name => {
      const { min, max } = policyBounds[name];
      return { name, type: 'number', value: policy[name], min, max,
        label: minuteLabels[name] + ' (' + min + '–' + max + ' phút)' };
    }),
    ...switchKeys.map(name => ({ name, type: 'checkbox', label: switches[name], value: policy[name] })),
  ];
}

export function AttendancePolicySettings({ settings, client, open }: {
  settings: Settings; client: Client; open(content: ModalContent): void;
}) {
  const current = settings.attendancePolicy ?? defaultAttendancePolicy;
  function edit(policy: AttendancePolicy) {
    open({
      title: 'Chính sách chấm công', submit: 'Lưu chính sách', success: 'Đã lưu chính sách chấm công.',
      note: 'Áp dụng từ ngày công chưa có lượt chấm của từng nhân viên. Khung giờ linh hoạt đã ấn định vẫn được giữ. Nếu khóa lượt vào quá hạn, nhân viên cần gửi điều chỉnh.',
      fields: policyFields(policy),
      run: async form => {
        const parsed = attendancePolicyForm.safeParse(Object.fromEntries([
          ...minuteKeys.map(name => [name, Number(form.get(name))]),
          ...switchKeys.map(name => [name, form.has(name)]),
        ]));
        if (!parsed.success) throw new UIError('Hãy nhập số phút nguyên trong giới hạn từng mục.');
        await client.call('/admin/settings', 'PUT', { attendancePolicy: parsed.data, expectedPolicy: current });
      },
    });
  }
  return <EditSection title="Chính sách chấm công"
    subtitle="Ngày đã có lượt chấm giữ nguyên chính sách của nhân viên đó."
    action={actionButton('Chỉnh chính sách', () => edit(current))}>
    <dl className="details">
      <dt>Ca thông thường</dt><dd>Vào sớm {current.earlyCheckInMinutes} phút · Ra muộn {current.lateCheckOutMinutes} phút</dd>
      <dt>Nghỉ giữa ca</dt><dd>{current.breakMinutes} phút từ giờ ra thực tế</dd>
      <dt>Quá giờ nghỉ</dt><dd>{current.allowOverlongBreak ? 'Cho chấm vào và cảnh báo' : 'Khóa chấm vào, cần điều chỉnh'}</dd>
      <dt>Chờ duyệt giờ ra</dt><dd>{current.allowPendingCheckout
        ? 'Cho vào ca giữa sớm nếu cả hai ca theo giờ chấm thực tế' : 'Giữ giờ mở ca theo lịch'}</dd>
    </dl>
    <button type="button" className="link-button" onClick={() => edit(defaultAttendancePolicy)}>Xem và khôi phục mặc định</button>
  </EditSection>;
}
