import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const collect = vi.hoisted(() => vi.fn<() => Promise<{ visitorId: string }>>());
vi.mock('@fingerprintjs/fingerprintjs', () => ({ load: async () => ({ get: collect }) }));
vi.mock('@firebase/app', () => ({ initializeApp: () => ({}) }));
vi.mock('@firebase/auth', () => ({
  browserLocalPersistence: {},
  browserSessionPersistence: {},
  initializeAuth: () => ({ currentUser: { uid: 'employee', getIdToken: async () => 'id-token' } }),
}));

const request = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.resetModules();
  collect.mockReset();
  request.mockReset().mockImplementation(async () => Response.json({ deviceAccess: true }));
  vi.stubEnv('VITE_API_ORIGIN', 'https://api.example.test');
  vi.stubEnv('VITE_FIREBASE_API_KEY', 'test-key');
  vi.stubEnv('VITE_FIREBASE_AUTH_DOMAIN', 'auth.example.test');
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'test-project');
  vi.stubEnv('VITE_FIREBASE_APP_ID', 'test-app');
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'ws:device:employee' ? JSON.stringify({ deviceId: 'dev', proof: 'old-binding' }) : null,
  });
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each(['error', 'timeout'])('gửi mã liên kết khi FingerprintJS gặp %s', async failure => {
  if (failure === 'error') collect.mockRejectedValue(new Error('browser blocked FingerprintJS'));
  else collect.mockImplementation(() => new Promise(() => {}));
  const { firebaseClient } = await import('../../apps/web/src/production');
  expect(await firebaseClient().call('/session')).toEqual({ deviceAccess: true });
  await firebaseClient().call('/employee/home');
  expect(collect).toHaveBeenCalledOnce();
  expect(request.mock.calls[0][0]).toBe('https://api.example.test/v1/session');
  const headers = new Headers(request.mock.calls[0][1]?.headers);
  expect(headers.get('X-Device-ID')).toBe('dev');
  expect(headers.get('X-Device-Proof')).toBe('old-binding');
  expect(headers.has('X-Device-Fingerprint')).toBe(false);
});

it.each(['active', 'pending', 'rejected'])('chỉ chuyển liên kết khi máy chủ xác nhận thiết bị mới, trạng thái %s', async state => {
  const active = 'ws:device:employee';
  const pending = 'ws:device-pending:employee';
  const values = new Map([
    [active, JSON.stringify({ deviceId: 'old', proof: 'original' })],
    [pending, JSON.stringify({ deviceId: 'new', proof: 'candidate' })],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k),
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  collect.mockResolvedValue({ visitorId: 'browser' });
  request.mockImplementation(async (_, init) => {
    const deviceId = new Headers(init?.headers).get('X-Device-ID');
    const allowed = deviceId === (state === 'active' ? 'new' : 'old');
    return Response.json({ user: { id: 'employee' }, deviceAccess: allowed, hasPendingDevice: state === 'pending',
      device: { id: deviceId, state: allowed ? 'active' : 'revoked' } });
  });
  const client = (await import('../../apps/web/src/production')).firebaseClient();
  expect(await client.call('/session')).toMatchObject({ deviceAccess: true });
  expect(values.get(active)).toContain(state === 'active' ? 'candidate' : 'original');
  if (state === 'active') expect(values.has(pending)).toBe(false);
  await client.call('/employee/home');
  expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).get('X-Device-ID')).toBe(state === 'active' ? 'new' : 'old');
});

it('giữ liên kết chờ khi trình duyệt chặn ghi và thử lại khi mở phiên kế tiếp', async () => {
  const pending = 'ws:device-pending:employee';
  const active = 'ws:device:employee';
  const binding = JSON.stringify({ deviceId: 'new', proof: 'candidate' });
  const values = new Map([[pending, binding]]);
  let writable = false;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k),
    setItem: (k: string, v: string) => {
      if (!writable) throw new Error('quota');
      values.set(k, v);
    },
    removeItem: (k: string) => values.delete(k),
  });
  collect.mockResolvedValue({ visitorId: 'browser' });
  request.mockImplementation(async () => Response.json({
    user: { id: 'employee' }, deviceAccess: true, device: { id: 'new', state: 'active' },
  }));
  const client = (await import('../../apps/web/src/production')).firebaseClient();
  await expect(client.call('/session')).rejects.toThrow('cho phép lưu');
  expect(values.get(pending)).toBe(binding);
  expect(values.has(active)).toBe(false);
  writable = true;
  await client.call('/session');
  expect(values.get(active)).toBe(binding);
  expect(values.has(pending)).toBe(false);
});

it('không chuyển mã chờ nếu máy chủ chưa duyệt và không gửi mã chờ cho yêu cầu chấm công', async () => {
  const candidate = JSON.stringify({ deviceId: 'new', proof: 'candidate' });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => k === 'ws:device-pending:employee' ? candidate : null,
    setItem: vi.fn(),
  });
  collect.mockResolvedValue({ visitorId: 'browser' });
  request.mockImplementation(async () => Response.json({
    user: { id: 'employee' }, deviceAccess: false, device: { id: 'new', state: 'pending' },
  }));
  const client = (await import('../../apps/web/src/production')).firebaseClient();
  await client.call('/session');
  await client.call('/employee/punch/options', 'POST', { action: 'in' });
  expect(localStorage.setItem).not.toHaveBeenCalled();
  expect(new Headers(request.mock.calls[0][1]?.headers).get('X-Device-ID')).toBe('new');
  expect(new Headers(request.mock.calls[1][1]?.headers).has('X-Device-Proof')).toBe(false);
});
