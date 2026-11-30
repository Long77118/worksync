import {
  generateRegistrationOptions, generateAuthenticationOptions, verifyRegistrationResponse, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type { z } from 'zod';
import type { Action, DeviceRequest, DeviceView, Session, User, Settings } from '../../../packages/types';
import { calculate, missedCheckouts } from '../../../packages/shared/attendance';
import type { assertionFinish, enrollOptions, enrollFinish } from '../../../packages/validation';
import { fingerprint, deviceSecret, id } from '../../../packages/validation';
import { type Actor } from './identity';
import type { Challenge, Credential, Device, Env } from './models';
import { base64, digest, equalHash, from64, hmac, secret } from './crypto';
import { AppError, conflict, denied, iso, must } from './http';
import { audit, currentActor, defaultSettings, requireSeparateWorkedTime, settingsPath, workState } from './records';
import { matchNetwork, networkPolicy, requireWorkNetwork } from './network';
import type { Database, Reader, Transaction } from './store';
import { eq } from './store';
import { notificationSubscriptionPath } from './notification-push';

const devicePath = (deviceId: string) => 'devices/' + deviceId;
const credentialPath = (key: string) => 'webauthnCredentials/' + key;
const challengePath = (key: string) => 'authChallenges/' + key;
export const deviceRequestPath = (key: string) => 'deviceRequests/' + key;
const fingerprintUntil = (now: string) => new Date(Date.parse(now) + 90 * 86400000).toISOString();
export const deviceView = ({ id, userId, label, state, createdAt, credentialType, backedUp, collision }: Device): DeviceView =>
  ({ id, userId, label, state, createdAt, credentialType, backedUp, collision });

export interface Proof { deviceId: string; secretHash: string; fingerprintHash: string }
export async function proof(env: Env, headers: Headers): Promise<Proof | null> {
  const did = id.safeParse(headers.get('X-Device-ID'));
  const token = deviceSecret.safeParse(headers.get('X-Device-Proof'));
  const fp = fingerprint.safeParse(headers.get('X-Device-Fingerprint'));
  if (!did.success || !token.success || !fp.success) return null;
  return { deviceId: did.data, secretHash: await hmac(env, 'device', token.data), fingerprintHash: await hmac(env, 'fingerprint', fp.data) };
}
function matchesBinding(device: Device | null, user: User, proof: Proof): device is Device {
  return Boolean(device && device.id === proof.deviceId && device.userId === user.id && equalHash(device.secretHash, proof.secretHash));
}
export function browserState(device: Device | null, user: User, proof: Proof | null, now: string) {
  if (!proof || !matchesBinding(device, user, proof)) return 'device_required';
  if (device.fingerprintHash && (device.fingerprintUntil ?? '') > now && !equalHash(device.fingerprintHash, proof.fingerprintHash)) return 'fingerprint_changed';
  return null;
}
async function linkedDevice(db: Reader, user: User, binding: Proof | null) {
  const device = user.activeDeviceId ? await db.get<Device>(devicePath(user.activeDeviceId)) : null;
  if (!binding || !matchesBinding(device, user, binding) || device.state !== 'active') {
    throw new AppError(403, 'DEVICE_REQUIRED', 'Thiết bị hiện tại cần được quản trị viên duyệt.');
  }
  return device;
}
export async function approved(db: Reader, user: User, binding: Proof | null, now = iso()) {
  const device = await linkedDevice(db, user, binding);
  if (browserState(device, user, binding, now)) throw new AppError(403, 'DEVICE_REQUIRED', 'Thiết bị hiện tại cần được quản trị viên duyệt.');
  return device;
}
export async function session(db: Reader, user: User, binding: Proof | null, source: string | null, policy = networkPolicy(db)): Promise<Session> {
  const now = iso();
  const [device, work, networks] = await Promise.all([
    binding ? db.get<Device>(devicePath(binding.deviceId)) : Promise.resolve(null),
    db.get<Settings>(settingsPath), policy,
  ]);
  const issue = browserState(device, user, binding, now);
  const known = binding && matchesBinding(device, user, binding) ? device : null;
  const linkedToActive = known?.state === 'active' && known.id === user.activeDeviceId;
  const access = user.role === 'admin' || Boolean(linkedToActive && !issue);
  const bindingIssue = user.activeDeviceId || user.pendingDeviceId
    ? binding ? 'binding_invalid' : 'binding_missing'
    : 'device_required';
  const network = matchNetwork(source, networks);
  return {
    user: { id: user.id, email: user.email, phone: user.phone, name: user.name, team: user.team, role: user.role, enabled: true, createdAt: user.createdAt },
    now, device: known ? deviceView(known) : null, deviceAccess: access,
    hasApprovedDevice: Boolean(user.activeDeviceId), hasPendingDevice: Boolean(user.pendingDeviceId),
    networkAllowed: Boolean(network), networkName: network?.name ?? null,
    sourceIp: access ? source : null,
    workplaceName: work?.workplaceName ?? defaultSettings.workplaceName,
    deviceIssue: access ? undefined : linkedToActive && issue === 'fingerprint_changed' ? issue : known ? 'device_required' : bindingIssue,
  };
}
const expires = () => new Date(Date.now() + 120_000).toISOString();
const enrollmentRecoveryMs = 24 * 60 * 60_000;
function usable(challenge: Challenge | null, uid: string, kind?: Challenge['kind']) {
  if (!challenge || challenge.userId !== uid || (kind && challenge.kind !== kind) || challenge.expiresAt <= iso()) {
    if (kind === 'register') throw new AppError(409, 'ENROLLMENT_EXPIRED', 'Lượt đăng ký đã hết hạn. Hãy đăng ký lại.');
    throw conflict('Phiên xác minh đã hết hạn. Vui lòng bắt đầu lại.');
  }
  return challenge;
}
export async function registrationOptions(env: Env, db: Database, actor: Actor, input: z.infer<typeof enrollOptions>) {
  const options = await generateRegistrationOptions({
    rpName: 'WorkSync', rpID: env.RP_ID, userName: actor.user.phone ?? actor.user.email ?? actor.user.id, userDisplayName: actor.user.name,
    userID: new TextEncoder().encode(actor.user.id), timeout: 110_000, attestationType: 'none',
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    supportedAlgorithmIDs: [-7, -257],
  });
  const challengeId = crypto.randomUUID();
  const record: Challenge = {
    id: challengeId, userId: actor.user.id, kind: 'register', value: options.challenge, expiresAt: expires(),
    label: input.label, reason: input.reason, fingerprintHash: await hmac(env, 'fingerprint', input.fingerprint),
    recoveryProofHash: input.recoveryProof && await hmac(env, 'enrollment', challengeId + ':' + input.recoveryProof),
  };
  await db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    if (user.role !== 'employee') throw denied('Đăng ký thiết bị dành cho nhân viên.');
    tx.set(challengePath(challengeId), record, true);
    audit(tx, user.id, 'device.registration_started', challengeId);
  });
  return { challengeId, options };
}
export async function retire(tx: Transaction, device: Device, state: 'revoked' | 'rejected', now: string) {
  tx.delete(credentialPath(device.credentialKey));
  tx.delete(notificationSubscriptionPath(device.userId, device.id));
  tx.set(devicePath(device.id), { ...device, state, retiredAt: now, secretHash: '', fingerprintHash: undefined, fingerprintUntil: undefined });
}
export async function register(env: Env, db: Database, actor: Actor, input: z.infer<typeof enrollFinish>) {
  const challenge = usable(await db.get<Challenge>(challengePath(input.challengeId)), actor.user.id, 'register');
  const recoveryProofHash = input.recoveryProof && await hmac(env, 'enrollment', challenge.id + ':' + input.recoveryProof);
  function checkRecovery(live: Challenge) {
    if (live.recoveryProofHash === undefined && recoveryProofHash === undefined) return;
    if (!live.recoveryProofHash || !recoveryProofHash || !equalHash(live.recoveryProofHash, recoveryProofHash)) {
      throw new AppError(409, 'ENROLLMENT_MISMATCH', 'Không xác minh được lượt đăng ký đã lưu trên trình duyệt này.');
    }
  }
  checkRecovery(challenge);
  const assertionHash = recoveryProofHash && await digest(JSON.stringify(input.response));
  const deviceProof = input.recoveryProof ? await hmac(env, 'enrollment-binding', challenge.id + ':' + input.recoveryProof) : secret();
  const secretHash = await hmac(env, 'device', deviceProof);
  async function previousResult(tx: Transaction, user: User, live: Challenge) {
    if (!assertionHash || !live.assertionHash || !equalHash(live.assertionHash, assertionHash)) {
      throw new AppError(409, 'ENROLLMENT_USED', 'Lượt xác minh này đã được sử dụng. Hãy kiểm tra trạng thái thiết bị.');
    }
    const device = live.deviceId ? await tx.get<Device>(devicePath(live.deviceId)) : null;
    if (!device || device.userId !== user.id || !equalHash(device.secretHash, secretHash)
      || !((device.state === 'active' && user.activeDeviceId === device.id)
        || (device.state === 'pending' && user.pendingDeviceId === device.id))) {
      throw new AppError(409, 'ENROLLMENT_INACTIVE', 'Lượt đăng ký này đã được thay thế hoặc từ chối. Hãy kiểm tra với quản trị viên.');
    }
    return deviceView(device);
  }
  if (challenge.usedAt) {
    const device = await db.transaction(async tx => {
      const user = await currentActor(tx, actor);
      if (user.role !== 'employee') throw denied('Đăng ký thiết bị dành cho nhân viên.');
      const live = usable(await tx.get<Challenge>(challengePath(challenge.id)), user.id, 'register');
      checkRecovery(live);
      return previousResult(tx, user, live);
    });
    return { device, proof: deviceProof };
  }
  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response: input.response, expectedChallenge: challenge.value, expectedOrigin: env.WEB_ORIGIN,
      expectedRPID: env.RP_ID, requireUserVerification: true,
    });
  } catch {
    throw new AppError(403, 'ENROLLMENT_PASSKEY_INVALID', 'Không thể xác minh passkey trên thiết bị này.');
  }
  if (!verified.verified || !verified.registrationInfo) {
    throw new AppError(403, 'ENROLLMENT_PASSKEY_INVALID', 'Không thể xác minh passkey trên thiết bị này.');
  }
  const info = verified.registrationInfo;
  const deviceId = crypto.randomUUID();
  const credentialKey = await digest(info.credential.id);
  const data = await db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    if (user.role !== 'employee') throw denied('Đăng ký thiết bị dành cho nhân viên.');
    const live = usable(await tx.get<Challenge>(challengePath(challenge.id)), user.id, 'register');
    checkRecovery(live);
    if (live.usedAt) return previousResult(tx, user, live);
    if (live.value !== challenge.value) throw conflict('Phiên xác minh này đã thay đổi. Hãy bắt đầu lại.');
    if (await tx.get<Credential>(credentialPath(credentialKey))) {
      throw new AppError(409, 'ENROLLMENT_PASSKEY_EXISTS', 'Passkey này đã được đăng ký. Hãy tạo passkey mới.');
    }
    const now = iso();
    const fp = must(live.fingerprintHash);
    const matches = await tx.query<Device>('devices', { filters: [eq('fingerprintHash', fp)] });
    const collisions = matches.filter(x => x.userId !== user.id && (x.fingerprintUntil ?? '') > now);
    const previous = user.pendingDeviceId ? await tx.get<Device>(devicePath(user.pendingDeviceId)) : null;
    const oldRequest = previous ? await tx.get<DeviceRequest>(deviceRequestPath(previous.id)) : null;
    if (previous?.state === 'pending') {
      await retire(tx, previous, 'rejected', now);
      if (oldRequest?.status === 'pending') tx.set(deviceRequestPath(previous.id), {
        ...oldRequest, status: 'rejected', decidedAt: now, decisionReason: 'Đã gửi lại yêu cầu đăng ký.',
      });
      audit(tx, user.id, 'device.request_superseded', previous.id);
    }
    const device: Device = {
      id: deviceId, userId: user.id, label: must(live.label), state: 'pending', createdAt: now,
      secretHash, fingerprintHash: fp, fingerprintUntil: fingerprintUntil(now), credentialKey,
      credentialType: info.credentialDeviceType, backedUp: info.credentialBackedUp,
      collision: collisions.length > 0,
    };
    const cred: Credential = { id: credentialKey, userId: user.id, deviceId, credentialId: info.credential.id,
      publicKey: base64(info.credential.publicKey), counter: info.credential.counter };
    const request: DeviceRequest = { id: deviceId, deviceId, userId: user.id, reason: must(live.reason), createdAt: now, status: 'pending' };
    tx.set(challengePath(live.id), {
      ...live, usedAt: now, fingerprintHash: undefined, label: undefined, reason: undefined,
      ...(recoveryProofHash ? { assertionHash, deviceId, expiresAt: new Date(Date.parse(now) + enrollmentRecoveryMs).toISOString() } : {}),
    });
    tx.set(devicePath(deviceId), device, true);
    tx.set(credentialPath(credentialKey), cred, true);
    tx.set(deviceRequestPath(deviceId), request, true);
    tx.set('users/' + user.id, { ...user, pendingDeviceId: deviceId });
    audit(tx, user.id, device.collision ? 'device.collision_review' : 'device.requested', deviceId);
    return deviceView(device);
  });
  return { device: data, proof: deviceProof };
}

async function deviceCredential(db: Reader, user: User, device: Device) {
  const credential = must(await db.get<Credential>(credentialPath(device.credentialKey)));
  if (credential.userId !== user.id || credential.deviceId !== device.id) throw denied('Passkey không thuộc thiết bị đã được duyệt.');
  return credential;
}
type Assertion = z.infer<typeof assertionFinish>['response'];
async function verifyDevicePasskey(env: Env, device: Device, stored: Credential, challenge: string, response: Assertion, failureMessage: string) {
  if (response.id !== stored.credentialId) throw denied('Passkey không thuộc thiết bị đã được duyệt.');
  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: env.WEB_ORIGIN,
      expectedRPID: env.RP_ID, requireUserVerification: true,
      credential: { id: stored.credentialId, publicKey: from64(stored.publicKey), counter: stored.counter },
    });
  } catch {
    throw denied(failureMessage);
  }
  if (!verified.verified || verified.authenticationInfo.credentialDeviceType !== device.credentialType) {
    throw denied('Passkey không khớp thông tin đăng ký.');
  }
  return verified.authenticationInfo;
}
export async function fingerprintOptions(env: Env, db: Database, actor: Actor, binding: Proof | null) {
  return db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    if (user.role !== 'employee') throw denied('Xác minh thiết bị dành cho nhân viên.');
    const device = await linkedDevice(tx, user, binding);
    if (browserState(device, user, binding, iso()) !== 'fingerprint_changed') {
      throw conflict('Thiết bị đã được xác minh. Hãy kiểm tra lại trạng thái.');
    }
    const credential = await deviceCredential(tx, user, device);
    const options = await generateAuthenticationOptions({
      rpID: env.RP_ID, timeout: 110_000, userVerification: 'required',
      allowCredentials: [{ id: credential.credentialId }],
    });
    const challengeId = crypto.randomUUID();
    const record: Challenge = {
      id: challengeId, userId: user.id, kind: 'refresh_fingerprint', value: options.challenge,
      expiresAt: expires(), deviceId: device.id, fingerprintHash: must(binding).fingerprintHash,
      previousFingerprintHash: device.fingerprintHash,
    };
    tx.set(challengePath(challengeId), record, true);
    return { challengeId, options };
  });
}
export async function refreshFingerprint(env: Env, db: Database, actor: Actor, binding: Proof | null, input: z.infer<typeof assertionFinish>) {
  return db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    if (user.role !== 'employee') throw denied('Xác minh thiết bị dành cho nhân viên.');
    const device = await linkedDevice(tx, user, binding);
    const challenge = usable(await tx.get<Challenge>(challengePath(input.challengeId)), user.id, 'refresh_fingerprint');
    if (challenge.usedAt) throw conflict('Phiên xác minh này đã được sử dụng. Hãy kiểm tra lại trạng thái thiết bị.');
    const fp = must(binding).fingerprintHash;
    if (challenge.deviceId !== device.id || !challenge.fingerprintHash || !equalHash(challenge.fingerprintHash, fp)) {
      throw denied('Phiên xác minh không khớp trình duyệt. Hãy bắt đầu lại trên trình duyệt này.');
    }
    const now = iso();
    if (challenge.previousFingerprintHash !== device.fingerprintHash || browserState(device, user, binding, now) !== 'fingerprint_changed') {
      throw conflict('Tín hiệu thiết bị vừa thay đổi. Hãy kiểm tra lại trạng thái.');
    }
    const credential = await deviceCredential(tx, user, device);
    const verified = await verifyDevicePasskey(env, device, credential, challenge.value, input.response, 'Không thể xác minh passkey của thiết bị. Vui lòng thử lại.');
    const matches = await tx.query<Device>('devices', { filters: [eq('fingerprintHash', fp)] });
    const collision = device.collision || matches.some(other => other.userId !== user.id && (other.fingerprintUntil ?? '') > now);
    tx.set(credentialPath(credential.id), { ...credential, counter: verified.newCounter });
    tx.set(devicePath(device.id), {
      ...device, fingerprintHash: fp, fingerprintUntil: fingerprintUntil(now), backedUp: verified.credentialBackedUp, collision,
    });
    tx.set(challengePath(challenge.id), { ...challenge, usedAt: now, fingerprintHash: undefined, previousFingerprintHash: undefined });
    audit(tx, user.id, 'device.fingerprint_refreshed', device.id, '', now);
    if (collision && !device.collision) audit(tx, user.id, 'device.collision_review', device.id, '', now);
    return { ok: true };
  });
}

export async function punchOptions(env: Env, db: Database, actor: Actor, binding: Proof | null, source: string | null, action: Action) {
  return db.transaction(async tx => {
    const now = iso();
    const user = await currentActor(tx, actor);
    const device = await approved(tx, user, binding, now);
    requireWorkNetwork(source, await networkPolicy(tx));
    const status = await workState(tx, user.id, now);
    if (status.action !== action || !status.currentAssignment) throw conflict('Ca làm hiện tại không hỗ trợ thao tác này.');
    const stored = await deviceCredential(tx, user, device);
    const options = await generateAuthenticationOptions({
      rpID: env.RP_ID, timeout: 110_000, userVerification: 'required',
      allowCredentials: [{ id: stored.credentialId }],
    });
    const challengeId = crypto.randomUUID();
    const record: Challenge = {
      id: challengeId, userId: user.id, kind: action, value: options.challenge,
      expiresAt: expires(), deviceId: device.id, assignmentId: status.currentAssignment.id,
    };
    tx.set(challengePath(challengeId), record, true);
    return { challengeId, options };
  });
}
export async function punch(env: Env, db: Database, actor: Actor, binding: Proof | null, source: string | null, input: z.infer<typeof assertionFinish>) {
  const assertionHash = await digest(JSON.stringify(input.response));
  return db.transaction(async tx => {
    const user = await currentActor(tx, actor);
    const now = iso();
    const device = await approved(tx, user, binding, now);
    const network = requireWorkNetwork(source, await networkPolicy(tx));
    const challenge = usable(await tx.get<Challenge>(challengePath(input.challengeId)), user.id);
    if ((challenge.kind !== 'in' && challenge.kind !== 'out') || challenge.deviceId !== device.id) throw denied('Phiên xác minh không khớp thiết bị.');
    if (challenge.usedAt) {
      if (challenge.assertionHash === assertionHash && challenge.result?.userId === user.id) {
        return { record: challenge.result, repeated: true };
      }
      throw conflict('Phiên xác minh này đã được sử dụng.');
    }
    const status = await workState(tx, user.id, now);
    const shift = status.currentAssignment;
    if (!shift || shift.id !== challenge.assignmentId || status.action !== challenge.kind) throw conflict('Bảng công vừa thay đổi hoặc ca làm đã kết thúc.');
    const stored = await deviceCredential(tx, user, device);
    const verified = await verifyDevicePasskey(env, device, stored, challenge.value, input.response, 'Không thể xác minh passkey để chấm công.');
    const previous = status.records.find(r => r.assignmentId === shift.id);
    const record = calculate(shift, challenge.kind === 'in' ? now : must(previous).checkIn, challenge.kind === 'out' ? now : null, previous?.adjusted);
    await requireSeparateWorkedTime(tx, record);
    const fp = must(binding).fingerprintHash;
    const updateSignal = !device.fingerprintHash || (device.fingerprintUntil ?? '') <= now;
    const matches = updateSignal ? await tx.query<Device>('devices', { filters: [eq('fingerprintHash', fp)] }) : [];
    const collision = device.collision || matches.some(x => x.userId !== user.id && (x.fingerprintUntil ?? '') > now);
    if (challenge.kind === 'in') {
      for (const missed of missedCheckouts(status.records, shift, now)) {
        tx.set('attendance/' + missed.id, { ...missed, missingOut: true });
        audit(tx, user.id, 'attendance.missing_out', missed.id, shift.id, now);
      }
    }
    tx.set('attendance/' + record.id, record, challenge.kind === 'in');
    tx.set(credentialPath(stored.id), { ...stored, counter: verified.newCounter });
    tx.set(devicePath(device.id), {
      ...device, backedUp: verified.credentialBackedUp, collision,
      fingerprintHash: fp, fingerprintUntil: fingerprintUntil(now),
    });
    tx.set(challengePath(challenge.id), { ...challenge, usedAt: now, assertionHash, result: record });
    audit(tx, user.id, 'attendance.' + challenge.kind, record.id, network.id, now);
    if (collision && !device.collision) audit(tx, user.id, 'device.collision_review', device.id);
    return { record, repeated: false };
  });
}

