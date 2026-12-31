import { z } from 'zod';
import { employeePasswordMin, normalizePhone, passwordMax } from '../shared/accounts';
import { policyBounds } from '../shared/attendance-policy';
import type { AttendancePolicy, Shift } from '../types';
export const id = z.string().regex(/^[A-Za-z0-9_~-]{1,210}$/);
export const date = z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value => {
  const instant = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+instant) && instant.toISOString().slice(0, 10) === value;
});
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const text = (max = 100) => z.string().trim().min(1).max(max);
export const reason = z.string().trim().min(5).max(400);
export const fingerprint = z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/);
export const deviceSecret = z.string().regex(/^[a-f0-9]{64}$/);
export const action = z.enum(['in', 'out']);
const phone = z.string().max(40).transform(normalizePhone).pipe(z.string());
const employeePassword = z.string().min(employeePasswordMin).max(passwordMax);
const employeeProfile = { name: text(), team: text(), jobTitle: z.string().trim().max(100).optional() };
export const employeeForm = z.object({ ...employeeProfile, phone, password: employeePassword }).strict();
export const employeeUpdate = z.object({ ...employeeProfile, enabled: z.boolean() }).strict();
export const employeePasswordReset = z.object({ password: employeePassword, operationId: z.uuid() }).strict();
export const enrollOptions = z.object({ label: text(60), reason, fingerprint, recoveryProof: deviceSecret.optional() }).strict();
const encoded = z.string().regex(/^[A-Za-z0-9_-]+$/).max(24576);
const baseCredential = {
  id: encoded.max(1400), rawId: encoded.max(1400), type: z.literal('public-key'),
  clientExtensionResults: z.object({}).strip(),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
};
export const enrollFinish = z.object({
  challengeId: id, recoveryProof: deviceSecret.optional(), response: z.object({
    ...baseCredential,
    authenticatorAttachment: z.literal('platform').optional(),
    response: z.object({
      clientDataJSON: encoded, attestationObject: encoded,
      transports: z.array(z.enum(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'])).max(8).optional(),
    }),
  }),
}).strict();
export const assertionFinish = z.object({
  challengeId: id, response: z.object({
    ...baseCredential,
    response: z.object({ clientDataJSON: encoded, authenticatorData: encoded, signature: encoded, userHandle: encoded.optional() }),
  }),
}).strict();
export const shiftForm = z.object({
  name: text(), start: time, end: time, graceMinutes: z.number().int().min(0).max(120),
  flex: z.union([
    z.object({ action, from: time, to: time }).strict(),
    z.object({ action }).strict(),
  ]).optional(),
}).strict().refine(row => {
  if (!row.flex) return row.start !== row.end;
  if (!('from' in row.flex)) return row.start < row.end;
  const { action, from, to } = row.flex;
  return from < to && (action === 'out'
    ? row.start < from && from <= row.end && row.end <= to
    : from <= row.start && row.start <= to && to < row.end);
}, 'Ca linh hoạt phải cùng ngày. Nếu nhập khung giờ, khung phải chứa giờ theo lịch và chừa thời gian làm việc.')
  .transform((row): Omit<Shift, 'id'> => {
    const { flex, ...shift } = row;
    if (!flex) return shift;
    return { ...shift, flex: 'from' in flex ? flex : { ...flex, from: row.start, to: row.end, byPunch: true } };
  });
export const assignmentForm = z.object({
  userId: id, date, shiftId: id, slot: z.number().int().min(1).max(3).default(1), createOnly: z.boolean().optional(),
}).strict();
export const rescheduleForm = z.object({ date, expected: z.string().min(1).max(1024) }).strict();
const schedulePeriod = {
  startDate: date, endDate: date.nullable(), enabled: z.boolean(),
  weekdaysOff: z.array(z.number().int().min(0).max(6)).max(7).transform(values => [...new Set(values)]),
  daysOff: z.array(date).max(1000).transform(values => [...new Set(values)].sort()),
};
const validSchedulePeriod = (config: { startDate: string; endDate: string | null; weekdaysOff: number[] }) =>
  (!config.endDate || config.endDate >= config.startDate) && config.weekdaysOff.length < 7;
export const rotationConfig = z.object({
  ...schedulePeriod, first: z.enum(['A', 'B']), cadence: z.enum(['workday', 'week']).optional(),
  a: z.tuple([id, id]), b: z.tuple([id, id]),
}).strict().refine(validSchedulePeriod);
const fixedSlot = z.object({ shiftId: id, slot: z.number().int().min(1).max(3) }).strict();
const fixedPeriod = { ...schedulePeriod, mode: z.literal('fixed') };
export const scheduleConfig = z.union([
  rotationConfig,
  z.object({ ...fixedPeriod, slots: z.array(fixedSlot).min(1).max(3) }).strict()
    .refine(config => validSchedulePeriod(config) && new Set(config.slots.map(row => row.slot)).size === config.slots.length),
  z.object({ ...fixedPeriod, ...fixedSlot.shape }).strict().refine(validSchedulePeriod),
]);
export const rotationSaveForm = z.object({
  config: scheduleConfig, expectedRevision: z.uuid().nullable(), confirmation: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const cidrInput = z.string().trim().max(80);
const networkVersion = z.iso.datetime();
export const networkForm = z.object({
  name: text(), cidr: cidrInput, enabled: z.boolean(), expectedCidr: cidrInput.min(1).optional(),
  expectedUpdatedAt: networkVersion.optional(),
})
  .strict().refine(row => !row.expectedCidr || !row.cidr);
export const networkIpUpdate = z.object({ add: z.boolean().optional(), expectedCidr: cidrInput.min(1), expectedUpdatedAt: networkVersion }).strict();
const attendanceTimes = z.object({
  checkIn: z.iso.datetime({ precision: 3 }), checkOut: z.iso.datetime({ precision: 3 }).nullable(),
}).strict();
export const adjustmentForm = attendanceTimes.extend({ assignmentId: id, reason }).strict();
export const employeeAdjustmentForm = z.union([adjustmentForm, adjustmentForm.extend({
  forgotCheckout: z.literal(true), checkOut: z.iso.datetime({ precision: 3 }),
})]);
export const adminAdjustmentForm = adjustmentForm.extend({ expected: attendanceTimes.nullable() }).strict();
export const attendanceDeleteForm = z.object({ reason, expected: attendanceTimes }).strict();
export const decisionForm = z.object({ approve: z.boolean(), reason }).strict();
export const leaveForm = z.object({ date, reason }).strict();
export const leaveDecisionForm = decisionForm.extend({ expectedCreatedAt: z.iso.datetime({ precision: 3 }) }).strict();
const minutes = ({ min, max }: { min: number; max: number }) => z.int().min(min).max(max);
export const attendancePolicyForm = z.object({
  earlyCheckInMinutes: minutes(policyBounds.earlyCheckInMinutes),
  lateCheckOutMinutes: minutes(policyBounds.lateCheckOutMinutes),
  breakMinutes: minutes(policyBounds.breakMinutes),
  allowPendingCheckout: z.boolean(),
  allowOverlongBreak: z.boolean(),
}).strict() satisfies z.ZodType<AttendancePolicy>;

export const settingsForm = z.union([
  z.object({ attendancePolicy: attendancePolicyForm, expectedPolicy: attendancePolicyForm }).strict(),
  z.object({ workplaceName: text(), address: z.string().trim().max(240) }).strict(),
  z.object({ flexibleBreakEnabled: z.boolean() }).strict(),
]);
export const dateRange = z.object({ from: date, to: date }).refine(q => q.from <= q.to && Date.parse(q.to) - Date.parse(q.from) <= 100 * 86400000);

