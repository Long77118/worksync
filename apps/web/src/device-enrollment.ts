import type { RegistrationResponseJSON } from '@simplewebauthn/browser';
import type { DeviceView } from '../../../packages/types';
import { UIError } from './client';

interface Enrollment {
  challengeId: string;
  recoveryProof: string;
  response: RegistrationResponseJSON;
}
interface EnrollmentResult { device: DeviceView; proof: string }
export const pendingBindingKey = (uid: string) => 'ws:device-pending:' + uid;
const enrollmentKey = (uid: string) => 'ws:device-enrollment:' + uid;
const retention = 24 * 60 * 60_000;
const invalidEnrollment = new Set([
  'ENROLLMENT_EXPIRED', 'ENROLLMENT_MISMATCH', 'ENROLLMENT_USED', 'ENROLLMENT_INACTIVE',
  'ENROLLMENT_PASSKEY_EXISTS', 'ENROLLMENT_PASSKEY_INVALID', 'INPUT',
]);

export function getEnrollment(storage: Storage, uid: string) {
  try {
    const key = enrollmentKey(uid);
    const raw = storage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as (Enrollment & { expiresAt: number }) | null;
    if (value && value.expiresAt > Date.now() && value.challengeId && value.recoveryProof && value.response) return value;
    storage.removeItem(key);
  } catch { /* The browser may block local storage. */ }
  return null;
}

export function saveEnrollment(storage: Storage, uid: string, attempt: Enrollment) {
  if (getEnrollment(storage, uid)) throw new UIError('Hãy khôi phục lượt đăng ký đang lưu trên trình duyệt này.');
  try {
    storage.setItem(enrollmentKey(uid), JSON.stringify({ ...attempt, expiresAt: Date.now() + retention }));
  } catch {
    throw new UIError('Hãy cho phép lưu dữ liệu trang web để liên kết trình duyệt này.');
  }
}

export async function finishEnrollment(
  storage: Storage, uid: string, attempt: Enrollment,
  call: (path: string, method: 'POST', data: Enrollment) => Promise<EnrollmentResult>,
) {
  const { challengeId, recoveryProof, response } = attempt;
  const current = () => {
    const saved = getEnrollment(storage, uid);
    return saved?.challengeId === challengeId && saved.recoveryProof === recoveryProof;
  };
  const changed = new UIError('Lượt đăng ký đã thay đổi. Hãy kiểm tra lại trạng thái thiết bị.');
  if (!current()) throw changed;
  let result: EnrollmentResult;
  try {
    result = await call('/device/register/finish', 'POST', { challengeId, recoveryProof, response });
  } catch (error) {
    if (error instanceof UIError && invalidEnrollment.has(error.code) && current()) {
      try { storage.removeItem(enrollmentKey(uid)); } catch { /* Keep the original registration error. */ }
    }
    throw error;
  }
  const bindingKey = pendingBindingKey(uid);
  const binding = JSON.stringify({ deviceId: result.device.id, proof: result.proof });
  try {
    if (current()) {
      storage.setItem(bindingKey, binding);
      storage.removeItem(enrollmentKey(uid));
    } else if (storage.getItem(bindingKey) !== binding) throw changed;
  } catch (error) {
    if (error === changed) throw changed;
    throw new UIError('Không thể lưu liên kết. Hãy cho phép lưu dữ liệu trang web rồi khôi phục đăng ký.');
  }
  return result.device;
}
