import { initializeApp } from '@firebase/app';
import {
  browserLocalPersistence, browserSessionPersistence, EmailAuthProvider, initializeAuth,
  onAuthStateChanged, reauthenticateWithCredential, sendPasswordResetEmail, signInWithEmailAndPassword, signOut, updatePassword,
} from '@firebase/auth';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { Attendance, DeviceView } from '../../../packages/types';
import { employeeAuthEmail, isEmployeeAuthEmail, normalizePhone } from '../../../packages/shared/accounts';
import { type Call, type Client, UIError } from './client';
import { disconnectBrowserPush } from './notification-client';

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

function readBinding(uid: string): Binding | undefined {
  try {
    const raw = localStorage.getItem('ws:device:' + uid);
    return raw ? JSON.parse(raw) as Binding : undefined;
  } catch { return undefined; }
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
  const call: Call = async <T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', data?: object) => {
    if (!navigator.onLine) throw new UIError('Mất kết nối Internet. Không thể xác thực chấm công.', 'OFFLINE');
    const user = signed();
    const stored = readBinding(user.uid);
    const headers = new Headers({ Authorization: 'Bearer ' + await user.getIdToken() });
    if (data) headers.set('Content-Type', 'application/json');
    if (stored) {
      headers.set('X-Device-ID', stored.deviceId);
      headers.set('X-Device-Proof', stored.proof);
      headers.set('X-Device-Fingerprint', await fingerprint());
    }
    const response = await fetch(origin + '/v1' + path, {
      method, headers, body: data ? JSON.stringify(data) : undefined, cache: 'no-store',
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(25_000),
    }).catch(() => { throw new UIError('Không kết nối được với máy chủ WorkSync.', 'NETWORK'); });
    if (!response.ok) {
      const value = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
      throw new UIError(value?.error?.message ?? 'Máy chủ không thể hoàn tất yêu cầu.', value?.error?.code);
    }
    return response.json() as Promise<T>;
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
    prepareEnrollment: async (label, reason) => {
      if (!window.PublicKeyCredential || !window.isSecureContext) throw new UIError('Cần trình duyệt hỗ trợ passkey qua kết nối an toàn.');
      const user = signed();
      try {
        localStorage.setItem('ws:storage-check', '1');
        localStorage.removeItem('ws:storage-check');
      } catch { throw new UIError('Hãy cho phép lưu dữ liệu trang web để liên kết trình duyệt này.'); }
      const { startRegistration } = await import('@simplewebauthn/browser');
      const { challengeId, options } = await call<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }>(
        '/device/register/options', 'POST', { label, reason, fingerprint: await fingerprint() });
      return async () => {
        const response = await startRegistration({ optionsJSON: options });
        const result = await call<{ device: DeviceView; proof: string }>('/device/register/finish', 'POST', { challengeId, response });
        localStorage.setItem('ws:device:' + user.uid, JSON.stringify({ deviceId: result.device.id, proof: result.proof }));
        return result.device;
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

