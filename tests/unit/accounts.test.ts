import { describe, expect, it } from 'vitest';
import { employeeAuthEmail, isEmployeeAuthEmail, normalizePhone } from '../../packages/shared/accounts';
import { employeeForm } from '../../packages/validation';

describe('Tài khoản nhân viên qua số điện thoại', () => {
  it.each(['0912345678', '0912 345 678', '84912345678', '+84 (912) 345-678'])('chuẩn hóa %s sang cùng số', input => {
    expect(normalizePhone(input)).toBe('+84912345678');
  });
  it('nhận mã quốc gia và từ chối số sai định dạng', () => {
    expect(normalizePhone('+1 202 555 0101')).toBe('+12025550101');
    expect(normalizePhone('1234567')).toBeNull();
    expect(normalizePhone('+84 0912345678')).toBeNull();
    expect(normalizePhone('nhanvien@example.test')).toBeNull();
  });
  it('dùng một định danh Firebase cho mọi cách viết cùng số', async () => {
    const local = normalizePhone('0912345678')!;
    const international = normalizePhone('+84 912 345 678')!;
    const login = await employeeAuthEmail(local);
    expect(await employeeAuthEmail(international)).toBe(login);
    expect(await employeeAuthEmail('+84912345679')).not.toBe(login);
    expect(isEmployeeAuthEmail(login)).toBe(true);
    expect(isEmployeeAuthEmail('admin@example.test')).toBe(false);
  });
  it('chấp nhận 7 ký tự, từ chối 6 ký tự và tài khoản mới đăng ký bằng email', () => {
    const employee = { name: 'Nhân viên mẫu', team: 'Vận hành', phone: '0912345678' };
    expect(employeeForm.parse({ ...employee, password: 'abcdefg' })).toMatchObject({ phone: '+84912345678' });
    expect(employeeForm.safeParse({ ...employee, password: 'abcdef' }).success).toBe(false);
    expect(employeeForm.safeParse({ name: employee.name, team: employee.team, email: 'sample@example.test', password: 'abcdefg' }).success).toBe(false);
  });
});
