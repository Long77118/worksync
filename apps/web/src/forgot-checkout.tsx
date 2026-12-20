import { Clock3 } from 'lucide-react';
import { checkInOpens, openFirstShift } from '../../../packages/shared/attendance';
import type { EmployeeHome } from '../../../packages/types';
import { reasonField } from './adjustment-form';
import { type Client, UIError } from './client';
import { asText, dd, hm, localTime, type ModalContent } from './ui';

export function checkoutNotice(home: EmployeeHome, now: string) {
  const first = openFirstShift(home.assignments, home.records, now);
  if (!first || now < first.shift.endsAt) return;
  const pending = home.pendingCheckout?.id === first.shift.id ? home.pendingCheckout : undefined;
  const opens = new Date(checkInOpens(first.next)).toISOString();
  return { ...first, pending, opens };
}

export function ForgotCheckout({ notice, client, open, canPunch, online, blocked, busy, confirming, punch, now }: {
  notice: NonNullable<ReturnType<typeof checkoutNotice>>;
  client: Client; open(content: ModalContent): void; canPunch: boolean; online: boolean; blocked: boolean;
  busy: boolean; confirming: boolean; punch(): void; now: string;
}) {
  const { shift, row, pending, opens, next } = notice;
  function report() {
    open({
      title: 'Bổ sung giờ ra ca đầu', submit: 'Gửi yêu cầu', success: 'Đã gửi giờ ra để quản trị viên duyệt.',
      note: shift.name + ' · ' + dd(shift.date) + ' · Đã vào lúc ' + hm(row.checkIn)
        + '. Nhập lúc bạn thực sự ngừng làm việc. Giờ công chỉ được tính sau khi duyệt.',
      fields: [
        { name: 'checkOut', type: 'datetime-local', label: 'Giờ ra thực tế (giờ Việt Nam)' },
        { ...reasonField, placeholder: 'Ví dụ, tôi quên chấm ra khi nghỉ trưa.' },
      ],
      run: async form => {
        const checkOut = localTime(asText(form, 'checkOut'));
        if (checkOut <= row.checkIn) throw new UIError('Giờ ra phải sau giờ vào ca.');
        await client.call('/employee/adjustments', 'POST', {
          assignmentId: shift.id, checkIn: row.checkIn, checkOut, reason: asText(form, 'reason'), forgotCheckout: true,
        });
      },
    });
  }
  return <section className="shift-reminder checkout-notice" data-level="watch" aria-label="Giờ ra ca đầu">
    <div className="reminder-heading"><Clock3 size={19} aria-hidden="true" /><strong role="status">
      {pending ? 'Ca đầu đang chờ duyệt' : 'Bạn chưa chấm ra ca đầu'}
    </strong></div>
    <p><b>{shift.name}</b> · Đã vào {hm(row.checkIn)}{pending?.forgotCheckout && pending.checkOut && <> · Đề xuất ra {hm(pending.checkOut)}</>}</p>
    <p>{next.pendingEntryAt && now < next.startsAt ? 'Bạn có thể chấm vào ca giữa ngay. Giờ ra ca đầu vẫn cần được duyệt.'
      : pending ? canPunch && pending.forgotCheckout ? 'Nếu đã nghỉ, bạn không cần chấm ra thêm. Chấm ra ngay sẽ ghi giờ hiện tại.' : 'Giờ công ca này sẽ được cập nhật sau khi duyệt.'
      : canPunch ? 'Bạn vẫn đang làm hay đã nghỉ giữa ca?' : 'Hãy bổ sung giờ ra thực tế để quản trị viên duyệt.'}
      {now < opens && <> Nếu chưa có giờ ra, ca sau mở chấm vào lúc <b>{hm(opens)}</b>.</>}</p>
    {(!pending || canPunch) && <div className="reminder-line">
      {canPunch && <button className="reminder-action" type="button" disabled={blocked || busy} onClick={punch}>
        {busy ? 'Đang xác minh…' : confirming ? 'Mở passkey' : 'Chấm ra ngay'}
      </button>}
      {!pending && <button className="reminder-action report-checkout" type="button" disabled={!online || busy}
        onClick={report}>Tôi quên chấm ra</button>}
    </div>}
  </section>;
}
