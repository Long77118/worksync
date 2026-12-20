import type { Assignment, Attendance, AttendancePolicy } from '../types';

export const defaultAttendancePolicy: Readonly<AttendancePolicy> = {
  earlyCheckInMinutes: 60,
  lateCheckOutMinutes: 240,
  breakMinutes: 120,
  allowPendingCheckout: false,
  allowOverlongBreak: true,
};

// Manual corrections may span the full supported window, independently of live punch limits.
export const adjustmentWindow = { beforeMinutes: 240, afterMinutes: 480 } as const;

export const policyBounds = {
  earlyCheckInMinutes: { min: 0, max: adjustmentWindow.beforeMinutes },
  lateCheckOutMinutes: { min: 0, max: adjustmentWindow.afterMinutes },
  breakMinutes: { min: 15, max: 480 },
} as const;

export const policyOf = (source?: { policy?: AttendancePolicy }) => source?.policy ?? defaultAttendancePolicy;
export const samePolicy = (a: AttendancePolicy, b: AttendancePolicy) =>
  (Object.keys(defaultAttendancePolicy) as (keyof AttendancePolicy)[]).every(key => a[key] === b[key]);

// A punch pins the rules for that employee's work date. Legacy punches pin the original defaults.
export function applyDailyPolicies(shifts: Assignment[], records: Attendance[], current = defaultAttendancePolicy) {
  const key = (row: Assignment | Attendance) => row.userId + '~' + row.date;
  const daily = new Map<string, AttendancePolicy>();
  for (const row of records) daily.set(key(row), policyOf(row));
  return shifts.map(shift => {
    const policy = daily.get(key(shift)) ?? current;
    return samePolicy(policy, defaultAttendancePolicy) ? shift : { ...shift, policy };
  });
}

export function breakWarning(first?: Attendance) {
  return 'Nghỉ giữa ca quá ' + policyOf(first).breakMinutes + ' phút';
}
