import { afterEach, expect, it, vi } from 'vitest';
import { exportJWK, exportPKCS8, generateKeyPair, SignJWT } from 'jose';
import { verifyFirebase } from '../../apps/api/src/crypto';
import { authenticate, lookupAccount } from '../../apps/api/src/identity';
import type { Env } from '../../apps/api/src/models';
import type { Reader } from '../../apps/api/src/store';
import type { User } from '../../packages/types';

const project = 'worksync-identity-test';
const accountId = 'employee';

afterEach(() => vi.unstubAllGlobals());

it('phân biệt Firebase không phản hồi, token sai, phiên bị thu hồi và tài khoản bị khóa', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256' };
  const issuedAt = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ auth_time: issuedAt, firebase: { sign_in_provider: 'password' } })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setSubject(accountId)
    .setAudience(project).setIssuer('https://securetoken.google.com/' + project)
    .setIssuedAt(issuedAt).setExpirationTime(issuedAt + 120).sign(privateKey);
  const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('Unreachable'));
  vi.stubGlobal('fetch', fetchMock);
  await expect(verifyFirebase(token, project)).rejects.toMatchObject({ status: 503, code: 'IDENTITY' });
  await expect(verifyFirebase('malformed', project)).rejects.toMatchObject({ status: 401, code: 'SIGN_IN' });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  const env = {
    GOOGLE_SERVICE_EMAIL: 'firebase-test@example.test', GOOGLE_PRIVATE_KEY: await exportPKCS8(privateKey), FIREBASE_PROJECT_ID: project,
  } as Env;
  const reader = { get: vi.fn().mockResolvedValue({ id: accountId, enabled: true, role: 'employee' } satisfies Partial<User>) } as unknown as Reader;
  fetchMock.mockResolvedValueOnce(Response.json({ keys: [jwk] }))
    .mockResolvedValueOnce(Response.json({ access_token: 'test-access', expires_in: 3600 }))
    .mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'))
    .mockResolvedValueOnce(Response.json({ users: [{ localId: accountId, validSince: String(issuedAt + 1) }] }))
    .mockResolvedValueOnce(Response.json({ users: [{ localId: accountId, disabled: true }] }))
    .mockResolvedValueOnce(Response.json({ users: [{ localId: accountId, validSince: String(issuedAt) }] }));

  await expect(authenticate(env, reader, token)).rejects.toMatchObject({ status: 503, code: 'IDENTITY' });
  const oauthSignal = fetchMock.mock.calls[2]?.[1]?.signal;
  expect(oauthSignal).toBeInstanceOf(AbortSignal);
  expect(fetchMock.mock.calls[3]?.[1]?.signal).toBe(oauthSignal);
  await expect(authenticate(env, reader, token)).rejects.toMatchObject({ status: 401, code: 'SIGN_IN' });
  await expect(authenticate(env, reader, token)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  await expect(authenticate(env, reader, token)).resolves.toMatchObject({ authTime: issuedAt, user: { id: accountId } });
  fetchMock.mockResolvedValueOnce(new Response('dịch vụ đang bảo trì'));
  await expect(lookupAccount(env, accountId)).rejects.toMatchObject({ status: 503, code: 'IDENTITY' });
});
