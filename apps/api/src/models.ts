import type { Attendance, DeviceView, Network } from '../../../packages/types';
import type { D1Binding } from './d1-store';

export interface RateLimit { limit(options: { key: string }): Promise<{ success: boolean }> }
export interface Env {
  APP_ENV: 'development' | 'staging' | 'production'; WEB_ORIGIN: string; API_ORIGIN: string;
  RP_ID: string; FIREBASE_PROJECT_ID: string; GOOGLE_SERVICE_EMAIL: string; GOOGLE_PRIVATE_KEY: string;
  DEVICE_HMAC_KEY: string; DEV_SOURCE_IP?: string; API_LIMIT: RateLimit; USER_LIMIT: RateLimit; SENSITIVE_LIMIT: RateLimit;
  WEB_PUSH_PUBLIC_KEY?: string; WEB_PUSH_PRIVATE_KEY?: string; WEB_PUSH_SUBJECT?: string;
  WORKSYNC_DATA_MODE?: 'firestore' | 'maintenance' | 'd1';
  WORKSYNC_D1?: D1Binding;
}
export interface Device extends DeviceView {
  secretHash: string; fingerprintHash?: string; fingerprintUntil?: string;
  credentialKey: string; retiredAt?: string;
}
export interface Credential {
  id: string; userId: string; deviceId: string; credentialId: string; publicKey: string; counter: number;
}
export interface Challenge {
  id: string; userId: string; kind: 'register' | 'refresh_fingerprint' | 'in' | 'out'; value: string;
  expiresAt: string; usedAt?: string; deviceId?: string; assignmentId?: string;
  label?: string; reason?: string; fingerprintHash?: string; result?: Attendance;
  assertionHash?: string;
  recoveryProofHash?: string; previousFingerprintHash?: string;
}
export interface NetworkPolicy { networks: Network[] }



