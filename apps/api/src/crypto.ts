import { SignJWT, createRemoteJWKSet, errors, importPKCS8, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Env } from './models';
import { AppError } from './http';
const encoder = new TextEncoder();
const remote = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
  { timeoutDuration: 5000 },
);
const firebaseKey: JWTVerifyGetKey = async (header, token) => {
  try {
    return await remote(header, token);
  } catch (error) {
    if (error instanceof errors.JWKSNoMatchingKey) throw error;
    throw new AppError(503, 'IDENTITY', 'Dịch vụ xác minh phiên đăng nhập tạm thời không phản hồi. Vui lòng thử lại.');
  }
};
const accessCache = new Map<string, { token: string; until: number }>();
const hex = (value: ArrayBuffer | Uint8Array) => Array.from(value instanceof Uint8Array ? value : new Uint8Array(value), x => x.toString(16).padStart(2, '0')).join('');
export const secret = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async (value: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
export async function hmac(env: Env, context: string, value: string) {
  if (!env.DEVICE_HMAC_KEY || env.DEVICE_HMAC_KEY.length < 32) throw new AppError(503, 'CONFIG', 'Hệ thống chưa được cấu hình.');
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.DEVICE_HMAC_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(context + ':' + value)));
}
export function equalHash(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export async function verifyFirebase(token: string, project: string) {
  try {
    const { payload } = await jwtVerify(token, firebaseKey, {
      algorithms: ['RS256'], issuer: 'https://securetoken.google.com/' + project, audience: project,
      requiredClaims: ['sub', 'exp', 'iat', 'auth_time'],
    });
    const now = Math.floor(Date.now() / 1000);
    if (!payload.sub || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.sub)
      || typeof payload.iat !== 'number' || payload.iat > now
      || typeof payload.auth_time !== 'number' || payload.auth_time > payload.iat) throw new Error();
    const firebase = payload.firebase as { tenant?: string; sign_in_provider?: string } | undefined;
    if (!firebase || firebase.tenant || firebase.sign_in_provider !== 'password') throw new Error();
    return { uid: payload.sub, authTime: payload.auth_time };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(401, 'SIGN_IN', 'Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.');
  }
}
export async function googleAccess(env: Env, signal = AbortSignal.timeout(5000)) {
  if (!env.GOOGLE_SERVICE_EMAIL || !env.GOOGLE_PRIVATE_KEY) throw new AppError(503, 'CONFIG', 'Hệ thống chưa được cấu hình.');
  const cacheKey = env.GOOGLE_SERVICE_EMAIL;
  const cached = accessCache.get(cacheKey);
  if (cached && cached.until > Date.now()) return cached.token;
  const pem = env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n');
  const key = await importPKCS8(pem, 'RS256');
  const endpoint = 'https://oauth2.googleapis.com/token';
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/cloud-platform' })
    .setIssuer(env.GOOGLE_SERVICE_EMAIL).setAudience(endpoint).setIssuedAt().setExpirationTime('55m')
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' }).sign(key);
  const unavailable = new AppError(503, 'GOOGLE_AUTH', 'Dịch vụ xác thực Google tạm thời không phản hồi. Vui lòng thử lại.');
  let data: { access_token?: string; expires_in?: number } | null;
  try {
    const res = await fetch(endpoint, { method: 'POST', body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion,
    }), signal });
    data = res.ok ? await res.json() as typeof data : null;
  } catch { throw unavailable; }
  if (!data?.access_token || typeof data.expires_in !== 'number') throw unavailable;
  accessCache.set(cacheKey, { token: data.access_token, until: Date.now() + (data.expires_in - 90) * 1000 });
  return data.access_token;
}
export const base64 = (input: Uint8Array) => btoa(String.fromCharCode(...input));
export const from64 = (input: string) => Uint8Array.from(atob(input), x => x.charCodeAt(0));
