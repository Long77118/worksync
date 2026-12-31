export type Role = 'admin' | 'employee';
export type DeviceState = 'pending' | 'active' | 'revoked' | 'rejected';
export type Decision = 'pending' | 'approved' | 'rejected';
export type Action = 'in' | 'out';
export interface PasswordResetResult {
  status: 'confirmed' | 'audit_pending' | 'checking' | 'reconciled' | 'previous_confirmed' | 'retry';
}

export interface User {
  id: string; name: string; email?: string; phone?: string; role: Role; enabled: boolean; team: string; jobTitle?: string;
  createdAt: string; activeDeviceId?: string; pendingDeviceId?: string; validAfter?: number;
  provisioning?: boolean; deletionRequestedAt?: string; deletedAt?: string;
}
export interface DeviceView {
  id: string; userId: string; label: string; state: DeviceState; createdAt: string;
  credentialType: 'singleDevice' | 'multiDevice'; backedUp: boolean; collision: boolean;
}
export interface Network {
  id: string; name: string; cidr: string; enabled: boolean; updatedAt: string;
}
export interface NetworkPageData {
  networks: Network[]; sourceIp: string | null; networkHistory: Audit[]; actors: Pick<User, 'id' | 'name'>[];
}
export interface NetworkIpPreview {
  network: Network; cidr: string;
}
export interface FlexWindow { action: Action; from: string; to: string; byPunch?: true }
export interface Shift {
  id: string; name: string; start: string; end: string; graceMinutes: number;
  flex?: FlexWindow;
}
export interface AttendancePolicy {
  earlyCheckInMinutes: number;
  lateCheckOutMinutes: number;
  breakMinutes: number;
  allowPendingCheckout: boolean;
  allowOverlongBreak: boolean;
}

export interface Assignment {
  // Runtime context for attendance decisions, never part of a shift template.
  policy?: AttendancePolicy;
  pendingEntryAt?: string;
  id: string; userId: string; shiftId: string; date: string; name: string;
  slot?: number; // Assignments stored before slot support are slot 1.
  startsAt: string; endsAt: string; graceMinutes: number;
  rotationId?: string;
  flex?: FlexWindow;
}
export type RotationPhase = 'A' | 'B';
interface SchedulePeriod {
  startDate: string; endDate: string | null; enabled: boolean;
  weekdaysOff: number[]; daysOff: string[];
}
export interface RotationConfig extends SchedulePeriod {
  mode?: undefined; first: RotationPhase;
  cadence?: 'workday' | 'week';
  a: [string, string]; b: [string, string];
}
export interface FixedScheduleSlot { shiftId: string; slot: number }
export type FixedScheduleConfig = SchedulePeriod & { mode: 'fixed' } & (
  | { slots: FixedScheduleSlot[] }
  | FixedScheduleSlot
);
export type ScheduleConfig = RotationConfig | FixedScheduleConfig;
export interface ShiftRotation {
  revision: string; userId: string; config: ScheduleConfig; shifts: Record<string, Shift>; nextRunOn?: string;
}
export interface RotationPreview {
  through: string;
  days: { date: string; phase: RotationPhase | null; shifts: Assignment[]; changes: RotationChange[]; issue?: string; note?: string }[];
  saved: number; removed: number;
}
export interface RotationChange {
  action: 'add' | 'update' | 'remove' | 'keep' | 'skip';
  shift: Assignment;
  previous?: Assignment;
  reason?: string;
}
export interface CheckedRotationPreview extends RotationPreview { confirmation: string }
export interface Attendance {
  policy?: AttendancePolicy;
  id: string; userId: string; date: string; assignmentId: string; shiftName: string;
  startsAt: string; endsAt: string; graceMinutes: number; checkIn: string; checkOut: string | null;
  workedMinutes: number; lateMinutes: number; earlyMinutes: number; overtimeMinutes: number;
  adjusted?: boolean;
  missingOut?: boolean;
  flex?: FlexWindow;
}
export interface DeviceRequest {
  id: string; deviceId: string; userId: string; reason: string; createdAt: string; status: Decision;
  decidedAt?: string; decisionReason?: string;
}
export interface AttendanceRequest {
  forgotCheckout?: true;
  id: string; userId: string; date: string; checkIn: string; checkOut: string | null;
  reason: string; createdAt: string; status: Decision; decidedAt?: string; decisionReason?: string;
  baseVersion?: string;
}
export interface LeaveRequest {
  id: string; userId: string; date: string; reason: string; status: Decision; createdAt: string;
  decidedAt?: string; decisionReason?: string;
}
export interface Audit {
  id: string; actor: string; action: string; target: string; at: string; detail: string;
}
export interface Settings {
  workplaceName: string;
  address: string;
  flexibleBreakEnabled?: boolean;
  attendancePolicy?: AttendancePolicy;
}
export interface Session {
  user: User; now: string; device: DeviceView | null; deviceAccess: boolean;
  hasApprovedDevice: boolean; hasPendingDevice: boolean;
  networkAllowed: boolean; networkName: string | null; workplaceName: string;
  sourceIp: string | null;
  deviceIssue?: 'fingerprint_changed' | 'device_required' | 'binding_missing' | 'binding_invalid';
}
export interface EmployeeHome {
  pendingCheckout?: { id: string; checkOut: string | null; forgotCheckout?: true };
  assignments: Assignment[]; records: Attendance[]; action: Action | null;
  currentAssignment: Assignment | null;
}
export interface Dashboard {
  staff: User[]; attendance: Attendance[]; assignments: Assignment[];
  devices: DeviceView[]; deviceRequests: DeviceRequest[]; attendanceRequests: AttendanceRequest[]; leaveRequests: LeaveRequest[];
  audits: Audit[]; networks: Network[]; shifts: Shift[]; settings: Settings;
}
export interface AdminSnapshot extends Dashboard {
  sourceIp: string | null;
  networkHistory?: Audit[];
  generatedAt?: string;
}
export interface MonthlyTimesheet {
  month: string;
  generatedAt: string;
  staff: Pick<User, 'id' | 'name' | 'team' | 'jobTitle' | 'createdAt' | 'deletedAt'>[];
  assignments: Assignment[];
  records: Attendance[];
  pendingAdjustments: Pick<AttendanceRequest, 'id' | 'userId' | 'date'>[];
  approvedLeave: Pick<LeaveRequest, 'userId' | 'date'>[];
}
