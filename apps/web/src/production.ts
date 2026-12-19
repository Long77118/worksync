import { initializeApp } from '@firebase/app';
import {
  browserLocalPersistence, browserSessionPersistence, EmailAuthProvider, initializeAuth,
  onAuthStateChanged, reauthenticateWithCredential, sendPasswordResetEmail, signInWithEmailAndPassword, signOut, updatePassword,
} from '@firebase/auth';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { Attendance, Session } from '../../../packages/types';
import { employeeAuthEmail, isEmployeeAuthEmail, normalizePhone } from '../../../packages/shared/accounts';
import { type Call, type Client, UIError } from './client';
import { disconnectBrowserPush } from './notification-client';
import { finishEnrollment, getEnrollment, pendingBindingKey, saveEnrollment } from './device-enrollment';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY, authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID, appId: import.meta.env.VITE_FIREBASE_APP_ID,
};
const origin = (import.meta.env.VITE_API_ORIGIN ?? '').replace(/\/$/, '');
interface Binding { deviceId: string; proof: string }
let signal: Promise<string> | undefined;
function fingerprint() {
  signal ??= import('@fingerprintjs/fingerprintjs').then(async fp => {
    const result = await (await fp.load({ monitoring: false })).get();
    return result.visitorId;
  }).catch(() => {
    signal = undefined;
    throw new UIError('Trình duyệt hiện tại không thể xác minh tín hiệu thiết bị.');
  });
  return signal;
}

let retrySignalAt = 0;
async function optionalFingerprint() {
  if (Date.now() < retrySignalAt) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      fingerprint().catch(() => undefined),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 750); }),
    ]);
    if (!value) {
      retrySignalAt = Date.now() + 60_000;
      signal = undefined;
    }
    return value;
  } finally {
    clearTimeout(timer);
  }
}

function readBinding(key: string): Binding | undefined {
  try {
    const raw = localStorage.getItem(key);
    const value = raw ? JSON.parse(raw) as Binding | null : null;
    return value && typeof value.deviceId === 'string' && typeof value.proof === 'string' ? value : undefined;
  } catch { return undefined; }
}
function enrollmentStorage() {
  try { return window.localStorage; }
  catch { throw new UIError('Hãy cho phép lưu dữ liệu trang web để liên kết trình duyệt này.'); }
}

async function idToken(user: { getIdToken(): Promise<string> }) {
  const unavailable = new UIError('Dịch vụ đăng nhập tạm thời không phản hồi. Vui lòng thử lại.', 'IDENTITY');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([user.getIdToken(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(unavailable), 8000);
    })]);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
    if (code === 'auth/user-disabled' || code === 'auth/user-not-found') throw new UIError('Tài khoản đang bị vô hiệu hóa.', 'FORBIDDEN');
    if (code === 'auth/user-token-expired' || code === 'auth/invalid-user-token') throw new UIError('Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.', 'SIGN_IN');
    throw unavailable;
  } finally { clearTimeout(timer); }
}
export function firebaseClient(): Client {
  const configured = Boolean(origin && Object.values(config).every(Boolean) && (origin.startsWith('https://') || import.meta.env.DEV));
  const auth = configured ? initializeAuth(initializeApp(config), {
    persistence: [browserLocalPersistence, browserSessionPersistence],
  }) : null;
  const needed = () => {
    if (!auth) throw new UIError('Cần cấu hình Firebase và địa chỉ API để đăng nhập.');
    return auth;
  };
  const signed = () => {
    const user = needed().currentUser;
    if (!user) throw new UIError('Bạn cần đăng nhập lại.', 'SIGN_IN');
    return user;
  };
  const request = async <T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', data?: object, candidate?: Binding) => {
    if (!navigator.onLine) throw new UIError('Mất kết nối Internet. Không thể xác thực chấm công.', 'OFFLINE');
    const user = signed();
    const stored = candidate ?? readBinding('ws:device:' + user.uid);
    const [token, visitorId] = await Promise.all([idToken(user), stored ? optionalFingerprint() : undefined]);
    const headers = new Headers({ Authorization: 'Bearer ' + token });
    if (data) headers.set('Content-Type', 'application/json');
    if (stored) {
      headers.set('X-Device-ID', stored.deviceId);
      headers.set('X-Device-Proof', stored.proof);
      if (visitorId) headers.set('X-Device-Fingerprint', visitorId);
    }
    const response = await fetch(origin + '/v1' + path, {
      method, headers, body: data ? JSON.stringify(data) : undefined, cache: 'no-store',
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(25_000),
    }).catch(() => { throw new UIError('Không kết nối được với máy chủ WorkSync.', 'NETWORK'); });
    if (!response.ok) {
      const value = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
      throw new UIError(value?.error?.message ?? 'Máy chủ không thể hoàn tất yêu cầu.', value?.error?.code);
    }
    return response.json().catch(() => {
      throw new UIError('Kết nối với máy chủ WorkSync bị gián đoạn. Vui lòng thử lại.', 'NETWORK');
    }) as Promise<T>;
  };
  const call: Call = async <T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', data?: object) => {
    if (method !== 'GET' || !['/session', '/session?view=networks'].includes(path)) return request<T>(path, method, data);
    const { uid } = signed();
    const key = pendingBindingKey(uid);
    const pending = readBinding(key);
    if (!pending) return request<T>(path, method);
    const activeKey = 'ws:device:' + uid;
    const active = readBinding(activeKey);
    if (active) {
      const current = await request<T & Session>(path, method, undefined, active);
      if (current.deviceAccess) return current;
      if (signed().uid !== uid) throw new UIError('Tài khoản đã thay đổi.', 'SIGN_IN');
    }
    const next = await request<T & Session>(path, method, undefined, pending);
    if (next.deviceAccess && next.device?.id === pending.deviceId && next.device.state === 'active' && next.user.id === uid) {
      if (signed().uid !== uid || readBinding(key)?.proof !== pending.proof || readBinding(activeKey)?.proof !== active?.proof) {
        throw new UIError('Liên kết vừa thay đổi. Vui lòng tải lại.');
      }
      try {
        localStorage.setItem(activeKey, JSON.stringify(pending));
        localStorage.removeItem(key);
      } catch { throw new UIError('Hãy cho phép lưu dữ liệu trang web rồi kiểm tra lại thiết bị.'); }
    }
    return next;
  };
  return {
    demo: false, configured,
    watch: callback => {
      if (auth) return onAuthStateChanged(auth, user => callback(Boolean(user)));
      callback(false);
      return () => {};
    },
    signIn: async (identifier, password) => {
      const value = identifier.trim().toLowerCase();
      const phone = normalizePhone(value);
      if (!phone && (!value.includes('@') || isEmployeeAuthEmail(value))) throw new UIError('Hãy nhập số điện thoại hoặc email đã đăng ký.');
      signal = undefined;
      retrySignalAt = 0;
      await signInWithEmailAndPassword(needed(), phone ? await employeeAuthEmail(phone) : value, password);
    },
    signOut: async () => {
      await disconnectBrowserPush(call);
      signal = undefined;
      await signOut(needed());
    },
    reset: async email => {
      if (isEmployeeAuthEmail(email)) throw new UIError('Hãy liên hệ quản trị viên để đặt lại mật khẩu tài khoản số điện thoại.');
      await sendPasswordResetEmail(needed(), email);
    },
    password: async (current, next) => {
      const user = signed();
      if (!user.email) throw new UIError('Không thể xác minh lại tài khoản này.');
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
      await updatePassword(user, next);
      await user.getIdToken(true);
    },
    call,
    hasPendingEnrollment: () => {
      const user = auth?.currentUser;
      try { return Boolean(user && getEnrollment(enrollmentStorage(), user.uid)); }
      catch { return false; }
    },
    resumeEnrollment: async () => {
      const { uid } = signed();
      const storage = enrollmentStorage();
      const attempt = getEnrollment(storage, uid);
      return attempt ? finishEnrollment(storage, uid, attempt, call) : null;
    },
    prepareEnrollment: async (label, reason) => {
      if (!window.PublicKeyCredential || !window.isSecureContext) throw new UIError('Cần trình duyệt hỗ trợ passkey qua kết nối an toàn.');
      const user = signed();
      const storage = enrollmentStorage();
      if (getEnrollment(storage, user.uid)) throw new UIError('Đóng hộp thoại rồi chọn Khôi phục đăng ký để tiếp tục lượt đăng ký đã lưu.');
      try {
        storage.setItem('ws:storage-check', '1');
        storage.removeItem('ws:storage-check');
      } catch { throw new UIError('Hãy cho phép lưu dữ liệu trang web để liên kết trình duyệt này.'); }
      const { startRegistration } = await import('@simplewebauthn/browser');
      const recoveryProof = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      const { challengeId, options } = await call<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }>(
        '/device/register/options', 'POST', { label, reason, fingerprint: await fingerprint(), recoveryProof });
      return async () => {
        if (getEnrollment(storage, user.uid)) throw new UIError('Đóng hộp thoại rồi chọn Khôi phục đăng ký để tiếp tục lượt đăng ký đã lưu.');
        const response = await startRegistration({ optionsJSON: options });
        if (signed().uid !== user.uid) throw new UIError('Tài khoản đã thay đổi. Hãy mở lại trang Thiết bị của tôi.', 'SIGN_IN');
        const attempt = { challengeId, recoveryProof, response };
        saveEnrollment(storage, user.uid, attempt);
        try {
          return await finishEnrollment(storage, user.uid, attempt, call);
        } catch (error) {
          if (getEnrollment(storage, user.uid)?.challengeId === challengeId) {
            throw new UIError('Đã lưu lượt xác minh. Đóng hộp thoại rồi chọn Khôi phục đăng ký để kiểm tra kết quả.');
          }
          throw error;
        }
      };
    },
    prepareDeviceReverification: async () => {
      const { startAuthentication } = await import('@simplewebauthn/browser');
      const { challengeId, options } = await call<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }>(
        '/device/reverify/options', 'POST');
      return async () => {
        const response = await startAuthentication({ optionsJSON: options });
        await call('/device/reverify/finish', 'POST', { challengeId, response });
      };
    },
    preparePunch: async action => {
      const { startAuthentication } = await import('@simplewebauthn/browser');
      const { challengeId, options } = await call<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }>('/employee/punch/options', 'POST', { action });
      return async () => {
        const response = await startAuthentication({ optionsJSON: options });
        const result = await call<{ record: Attendance }>('/employee/punch/finish', 'POST', { challengeId, response });
        return result.record;
      };
    },
  };
}

