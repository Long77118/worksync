export const employeePasswordMin = 7;
export const passwordMax = 128;

const employeeEmailSuffix = '@employees.worksync.invalid';

export function normalizePhone(input: string): string | null {
  const value = input.trim().replace(/[\s().-]/g, '');
  if (/^0[1-9]\d{8,9}$/.test(value)) return '+84' + value.slice(1);
  if (/^84[1-9]\d{8,9}$/.test(value)) return '+' + value;
  if (value.startsWith('+84')) return /^\+84[1-9]\d{8,9}$/.test(value) ? value : null;
  return /^\+[1-9]\d{7,14}$/.test(value) ? value : null;
}

export async function employeeAuthEmail(phone: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(phone));
  const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  return hash + employeeEmailSuffix;
}

export const isEmployeeAuthEmail = (email: string) => email.toLowerCase().endsWith(employeeEmailSuffix);
