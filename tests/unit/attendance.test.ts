import { describe, expect, it } from 'vitest';
import { assignmentFor, calculate, chooseAction, instant, recordStatus, requestedTimesFit, workDate, workDates } from '../../packages/shared/attendance';
import { matchNetwork, normalizeCidr, sourceIp } from '../../apps/api/src/network';
import type { Env } from '../../apps/api/src/models';
import { workbook } from '../../apps/web/src/excel';
import { strFromU8, unzipSync } from 'fflate';

const day = '2026-11-27';
const shift = { id: 'night', name: 'Ca đêm', start: '22:00', end: '06:00', graceMinutes: 5 };
describe('Quy tắc ca làm', () => {
  it('xác định ngày Việt Nam ở nửa đêm', () => {
    expect(workDate('2026-11-27T16:59:59Z')).toBe(day);
    expect(workDate('2026-11-27T17:00:00Z')).toBe('2026-11-28');
  });
  it('tính ca qua đêm, trễ và tăng ca', () => {
    const s = assignmentFor(shift, 'u1', day);
    const checkIn = instant(day, '22:09');
    const checkOut = instant('2026-11-28', '07:15');
    const row = calculate(s, checkIn, checkOut);
    expect(s.endsAt).toBe('2026-11-27T23:00:00.000Z');
    expect([row.lateMinutes, row.workedMinutes, row.overtimeMinutes]).toEqual([9, 546, 75]);
    expect(chooseAction([s], [calculate(s, checkIn, null)], checkOut).action).toBe('out');
    expect(chooseAction([s], [row], checkOut).action).toBeNull();
  });
  it('nhận diện ca thiếu giờ vào hoặc ra và giờ về sớm', () => {
    const s = assignmentFor(shift, 'u1', day);
    const checkIn = instant(day, '22:04');
    const now = instant('2026-11-28', '11:00');
    const record = calculate(s, checkIn, null);
    expect(record.lateMinutes).toBe(0);
    expect(recordStatus(undefined, s, now)).toBe('missing-in');
    expect(recordStatus(record, s, now)).toBe('missing-out');
    expect(calculate(s, checkIn, instant('2026-11-28', '05:43')).earlyMinutes).toBe(17);
    expect(requestedTimesFit(s, checkIn, instant('2026-11-28', '06:00'), now)).toBe(true);
    expect(requestedTimesFit(s, checkIn, instant('2026-11-28', '12:00'), now)).toBe(false);
  });
  it('tìm ca dài còn cửa sổ checkout sau hai lần qua nửa đêm', () => {
    const s = assignmentFor({ ...shift, start: '23:45', end: '23:30' }, 'u1', day);
    const now = instant('2026-11-29', '01:00');
    expect(workDates(now)).toContain(day);
    expect(chooseAction([s], [calculate(s, s.startsAt, null)], now).action).toBe('out');
  });
});
describe('Chính sách mạng', () => {
  it('chuẩn hóa và so khớp IPv4, IPv6, CIDR và mạng tắt', () => {
    const base = { id: 'n', name: 'Văn phòng', enabled: true, updatedAt: '' };
    const v4 = { ...base, cidr: normalizeCidr('203.0.113.24/24') };
    const v6 = { ...base, cidr: normalizeCidr('2001:db8:51::22/48') };
    expect(v4.cidr).toBe('203.0.113.0/24');
    expect(matchNetwork('203.0.113.250', [v4])).toEqual(v4);
    expect(matchNetwork('2001:db8:51:2::1', [v6])).toEqual(v6);
    expect(matchNetwork('203.0.114.5', [v4, v6])).toBeNull();
    expect(matchNetwork('203.0.113.9', [{ ...v4, enabled: false }])).toBeNull();
  });
  it('yêu cầu địa chỉ hoặc prefix hợp lệ và Cloudflare đáng tin', () => {
    expect(() => normalizeCidr('1.2.3.4/0')).toThrow();
    expect(() => normalizeCidr('2001:db8::1/129')).toThrow();
    const request = new Request('https://api.example.test/v1/session', { headers: { 'CF-Connecting-IP': '203.0.113.24' } });
    expect(sourceIp(request, { APP_ENV: 'production', API_ORIGIN: 'https://api.example.test' } as Env)).toBeNull();
    const staging = { APP_ENV: 'staging', API_ORIGIN: 'https://api.example.test', DEV_SOURCE_IP: '127.0.0.1' } as Env;
    expect(sourceIp(request, staging)).toBeNull();
    Object.defineProperty(request, 'cf', { value: { colo: 'test' } });
    expect(sourceIp(request, staging)).toBe('203.0.113.24');
    expect(sourceIp(request, { APP_ENV: 'development', DEV_SOURCE_IP: '127.0.0.1' } as Env)).toBe('127.0.0.1');
  });
});
it('đóng gói Excel với ô văn bản và giờ tính theo số', () => {
  const files = unzipSync(workbook([['27/11/2026', '=Linh & Bình', 'Ca đêm', '22:00', '06:00', 480, 0, 0, 0, 'Đã ra ca']]));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  expect(sheet).toContain('=Linh &amp; Bình</t>');
  expect(sheet).toContain('<c r="F2"><v>480</v></c>');
  expect(sheet).not.toContain('<f>');
});

