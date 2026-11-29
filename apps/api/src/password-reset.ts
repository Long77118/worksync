import type { Audit, PasswordResetResult, User } from '../../../packages/types';
import { AppError, conflict, iso, must } from './http';
import { lookupAccount, resetAccountPassword, type Actor } from './identity';
import type { Env } from './models';
import { audit, currentActor } from './records';
import type { Database } from './store';

interface ResetOperation { id: string; actorId: string; cutoff: number; startedAt: number; leaseUntil: number }
type ResetUser = User & { accountOp?: string; passwordReset?: ResetOperation };
const leaseMs = 30_000;
const receiptId = (uid: string, id: string) => 'password-reset~' + uid + '~' + id;
const receiptPath = (uid: string, id: string) => 'auditLogs/' + receiptId(uid, id);
const sameClaim = (left: ResetOperation | undefined, right: ResetOperation) =>
  left?.id === right.id && left.leaseUntil === right.leaseUntil;
const cutoffFor = (now: number, validAfter: number) => Math.max(validAfter + 1, Math.floor(now / 1000) + 1);

export async function resetEmployeePassword(
  env: Env, db: Database, actor: Actor, uid: string, password: string, operationId: string,
): Promise<PasswordResetResult> {
  const path = 'users/' + uid;
  const claim = await db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const [record, receipt] = await Promise.all([
      tx.get<ResetUser>(path), tx.get<Audit>(receiptPath(uid, operationId)),
    ]);
    const user = must(record, 'Không tìm thấy nhân viên.');
    if (receipt) return { status: 'confirmed' } as const;
    if (user.role !== 'employee' || !user.phone || user.provisioning || user.deletionRequestedAt || user.deletedAt) {
      throw conflict('Không thể đặt lại mật khẩu cho tài khoản này.');
    }
    if (user.accountOp) throw conflict('Cần hoàn tất thay đổi trạng thái đang chờ trước.');
    const now = Date.now();
    const prior = user.passwordReset;
    if (prior && prior.leaseUntil > now) return { status: 'checking' } as const;
    const operation: ResetOperation = prior ? { ...prior, leaseUntil: now + leaseMs } : {
      id: operationId, actorId: actor.user.id, cutoff: cutoffFor(now, user.validAfter ?? 0), startedAt: now, leaseUntil: now + leaseMs,
    };
    tx.set(path, { ...user, passwordReset: operation });
    if (!prior) audit(tx, actor.user.id, 'employee.password_reset_started', uid);
    return { operation, recovering: Boolean(prior) };
  });
  if (claim.status) return { status: claim.status };
  let operation = claim.operation;

  const finalize = async (confirmed: boolean) => db.transaction(async tx => {
    const user = must(await tx.get<ResetUser>(path));
    const id = receiptId(uid, operation.id);
    const receipt = await tx.get<Audit>(receiptPath(uid, operation.id));
    if (receipt) return true;
    if (!sameClaim(user.passwordReset, operation)) return false;
    tx.set(path, { ...user, passwordReset: undefined,
      validAfter: confirmed ? Math.max(user.validAfter ?? 0, operation.cutoff) : user.validAfter });
    const at = iso();
    if (confirmed) {
      const row: Audit = { id, actor: operation.actorId, target: uid, action: 'employee.password_reset', detail: '', at };
      tx.set(receiptPath(uid, operation.id), row, true);
    } else audit(tx, operation.actorId, 'employee.password_reset_unconfirmed', uid, '', at);
    return true;
  });

  if (claim.recovering) {
    const account = await lookupAccount(env, uid).catch(() => null);
    if (!account) return { status: 'checking' };
    if (Number(account.validSince) >= operation.cutoff && Number(account.passwordUpdatedAt) >= operation.startedAt - 5_000) {
      if (!await finalize(true).catch(() => false)) return { status: 'audit_pending' };
      return { status: operation.id === operationId ? 'reconciled' : 'previous_confirmed' };
    }
    if (operation.id !== operationId) {
      return { status: await finalize(false).catch(() => false) ? 'retry' : 'checking' };
    }
    const renewed = await db.transaction(async tx => {
      const user = must(await tx.get<ResetUser>(path));
      if (!sameClaim(user.passwordReset, operation) || user.accountOp || user.deletionRequestedAt || user.deletedAt) return null;
      const now = Date.now();
      const next = { ...operation, cutoff: cutoffFor(now, Math.max(user.validAfter ?? 0, Number(account.validSince) || 0)),
        startedAt: now, leaseUntil: now + leaseMs };
      tx.set(path, { ...user, passwordReset: next });
      return next;
    });
    if (!renewed) return { status: 'checking' };
    operation = renewed;
  }

  if (operation.leaseUntil - Date.now() <= 15_000) return { status: 'checking' };
  try {
    await resetAccountPassword(env, uid, password, operation.cutoff);
  } catch (error) {
    if (error instanceof AppError && error.code === 'PASSWORD') {
      await finalize(false).catch(() => false);
      throw error;
    }
    return { status: 'checking' };
  }
  return { status: await finalize(true).catch(() => false) ? 'confirmed' : 'audit_pending' };
}
