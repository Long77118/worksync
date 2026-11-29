import type { LeaveRequest, User } from '../../../packages/types';
import { assignmentKey, workDate } from '../../../packages/shared/attendance';
import { approved, type Proof } from './device';
import { conflict, iso, must } from './http';
import type { Actor } from './identity';
import { audit, currentActor } from './records';
import { applyApprovedLeave } from './rotations';
import { eq, type Database, type Reader } from './store';
import { leavePath } from './approved-leave';

export const leaveCollection = 'leaveRequests';
const requestPath = (id: string) => leaveCollection + '/' + id;

export const employeeLeave = async (db: Reader, actor: Actor, binding: Proof | null) => {
  await approved(db, actor.user, binding);
  const rows = await db.query<LeaveRequest>(leaveCollection, { filters: [eq('userId', actor.user.id)] });
  return rows.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
};

export function requestLeave(db: Database, actor: Actor, binding: Proof | null, input: Pick<LeaveRequest, 'date' | 'reason'>) {
  return db.transaction(async tx => {
    const employee = await currentActor(tx, actor);
    const now = iso();
    await approved(tx, employee, binding, now);
    if (input.date < workDate(now)) throw conflict('Hãy chọn ngày nghỉ từ hôm nay trở đi.');
    const id = assignmentKey(employee.id, input.date);
    const prior = await tx.get<LeaveRequest>(requestPath(id));
    if (prior && prior.status !== 'rejected') throw conflict('Bạn đã có đơn nghỉ cho ngày này.');
    const row: LeaveRequest = { ...input, id, userId: employee.id, status: 'pending', createdAt: now };
    tx.set(requestPath(id), row, !prior);
    audit(tx, employee.id, 'leave.requested', id, '', now);
    return row;
  });
}

export function reviewLeave(db: Database, actor: Actor, id: string, input: { approve: boolean; reason: string; expectedCreatedAt: string }) {
  return db.transaction(async tx => {
    await currentActor(tx, actor, true);
    const request = must(await tx.get<LeaveRequest>(requestPath(id)), 'Không tìm thấy đơn nghỉ.');
    if (request.status !== 'pending') throw conflict('Đơn nghỉ này đã được xử lý.');
    if (request.createdAt !== input.expectedCreatedAt) throw conflict('Đơn nghỉ đã thay đổi. Hãy tải lại và kiểm tra trước khi duyệt.');
    const now = iso();
    if (input.approve) {
      if (request.date < workDate(now)) throw conflict('Ngày xin nghỉ đã qua.');
      const employee = await tx.get<User>('users/' + request.userId);
      if (employee?.role !== 'employee' || !employee.enabled || employee.deletedAt || employee.deletionRequestedAt) {
        throw conflict('Tài khoản nhân viên hiện không hoạt động.');
      }
      await applyApprovedLeave(tx, request.userId, request.date, now);
      tx.set(leavePath(request.userId, request.date), { userId: request.userId, date: request.date, status: 'approved' });
    }
    const row: LeaveRequest = { ...request, status: input.approve ? 'approved' : 'rejected', decidedAt: now, decisionReason: input.reason };
    tx.set(requestPath(id), row);
    audit(tx, actor.user.id, 'leave.' + row.status, id, '', now);
    return row;
  });
}
