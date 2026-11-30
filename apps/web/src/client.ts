import type { Action, Attendance, DeviceView, Role } from '../../../packages/types';

export type Call = <T>(path: string, method?: 'GET' | 'POST' | 'PUT' | 'DELETE', data?: object) => Promise<T>;
export interface Client {
  demo: boolean;
  configured: boolean;
  watch(callback: (signedIn: boolean) => void): () => void;
  signIn(identifier: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  reset(email: string): Promise<void>;
  password(current: string, next: string): Promise<void>;
  call: Call;
  prepareEnrollment(label: string, reason: string): Promise<() => Promise<DeviceView>>;
  hasPendingEnrollment?(): boolean;
  resumeEnrollment?(): Promise<DeviceView | null>;
  prepareDeviceReverification?(): Promise<() => Promise<void>>;
  preparePunch(action: Action): Promise<() => Promise<Attendance>>;
  switchRole?(role: Role): void;
}

export class UIError extends Error {
  constructor(message: string, public readonly code = '') { super(message); }
}
export const errorText = (error: unknown) => {
  if (!(error instanceof Error)) return 'Không thể hoàn tất thao tác. Hãy thử lại.';
  if (error instanceof UIError) return error.message;
  if (error.name === 'NotAllowedError' || error.name === 'AbortError') return 'Bạn chưa hoàn tất xác minh passkey. Hãy thử lại.';
  if (error.name === 'InvalidStateError') return 'Passkey không khả dụng. Hãy dùng thiết bị đã đăng ký.';
  if (error.message.includes('auth/too-many-requests')) return 'Bạn đã thử quá nhiều lần. Vui lòng thử lại sau.';
  if (error.message.includes('auth/user-disabled')) return 'Tài khoản đã bị vô hiệu hóa.';
  if (error.message.includes('auth/weak-password') || error.message.includes('auth/password-does-not-meet-requirements')) return 'Mật khẩu không đáp ứng chính sách Firebase.';
  if (error.message.includes('auth/network-request-failed') || !navigator.onLine) return 'Mất kết nối Internet. Vui lòng thử lại khi có mạng.';
  if (error.message.includes('auth/')) return 'Thông tin đăng nhập chưa đúng, hoặc tài khoản cần được quản trị viên kiểm tra.';
  return 'Có lỗi khi xử lý thao tác này. Vui lòng thử lại.';
};
let loaded: Promise<Client> | undefined;
export function loadClient(): Promise<Client> {
  loaded ??= import.meta.env.MODE === 'demo'
    ? import('./demo').then(mod => mod.demoClient())
    : import('./production').then(mod => mod.firebaseClient());
  return loaded;
}
