import { googleAccess, verifyFirebase } from './crypto';
import { AppError, denied, conflict } from './http';
import type { Env } from './models';
import type { User } from '../../../packages/types';
import type { Reader } from './store';

type FirebaseAccount = { localId: string; email?: string; disabled?: boolean; validSince?: string; passwordUpdatedAt?: number };
async function identity<T>(env: Env, operation: string, data: object, signal = AbortSignal.timeout(8000)): Promise<T> {
  const endpoint = 'https://identitytoolkit.googleapis.com/v1/';
  const route = 'projects/' + env.FIREBASE_PROJECT_ID + '/accounts' + (operation ? ':' + operation : '');
  const unavailable = new AppError(503, 'IDENTITY', 'Dịch vụ tài khoản tạm thời không phản hồi. Vui lòng thử lại.');
  const access = await googleAccess(env, signal);
  let res: Response;
  let result: unknown;
  try {
    res = await fetch(endpoint + route, {
      method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal,
    });
    result = await res.json();
  } catch { throw unavailable; }
  if (!res.ok) {
    const error = result as { error?: { message?: string } } | null;
    if (['EMAIL_EXISTS', 'LOCAL_ID_EXISTS'].includes(error?.error?.message ?? '')) throw conflict('Tài khoản đã tồn tại.');
    if (res.status === 400 && error?.error?.message?.includes('PASSWORD')) throw new AppError(400, 'PASSWORD', 'Mật khẩu không đáp ứng chính sách Firebase.');
    throw unavailable;
  }
  if (!result || typeof result !== 'object') throw unavailable;
  return result as T;
}
export async function lookupAccount(env: Env, uid: string) {
  return (await identity<{ users?: FirebaseAccount[] }>(env, 'lookup', { localId: [uid] })).users?.[0] ?? null;
}
export async function createAccount(env: Env, user: User, loginEmail: string, password: string) {
  await identity(env, '', { localId: user.id,
    email: loginEmail, password, displayName: user.name, disabled: false });
}
export async function changeAccount(env: Env, uid: string, disabled: boolean, validAfter?: number) {
  await identity(env, 'update', { localId: uid, disableUser: disabled, validSince: validAfter?.toString() });
}
export async function resetAccountPassword(env: Env, uid: string, password: string, validAfter: number) {
  await identity(env, 'update', { localId: uid, password, validSince: String(validAfter) }, AbortSignal.timeout(15_000));
}
export interface Actor { user: User; authTime: number }
export function checkActor(user: User | null, actor: Actor, admin = false): User {
  if (!user?.enabled || user.provisioning || user.deletionRequestedAt || user.deletedAt) {
    throw denied('Tài khoản đang bị vô hiệu hóa hoặc chưa được cấp quyền.');
  }
  if ((user.validAfter ?? 0) > actor.authTime) throw new AppError(401, 'SIGN_IN', 'Vui lòng đăng nhập lại.');
  if (admin && user.role !== 'admin') throw denied('Thao tác này cần quyền quản trị.');
  if (!admin && user.role !== actor.user.role) throw denied('Quyền tài khoản đã thay đổi.');
  return user;
}
export async function authenticate(env: Env, db: Reader, token: string): Promise<Actor> {
  const { uid, authTime } = await verifyFirebase(token, env.FIREBASE_PROJECT_ID);
  const user = await db.get<User>('users/' + uid);
  if (!user) throw denied('Tài khoản chưa được cấp quyền WorkSync.');
  const actor = { user, authTime };
  checkActor(user, actor);
  const account = await lookupAccount(env, uid);
  if (!account || account.disabled) throw denied('Tài khoản đang bị vô hiệu hóa.');
  if (Number(account.validSince ?? 0) > authTime) throw new AppError(401, 'SIGN_IN', 'Phiên đăng nhập đã hết hiệu lực.');
  return actor;
}

