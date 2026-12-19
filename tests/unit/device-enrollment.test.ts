import { describe, expect, it, vi } from 'vitest';
import { UIError } from '../../apps/web/src/client';
import { finishEnrollment, getEnrollment, saveEnrollment } from '../../apps/web/src/device-enrollment';

class BrowserStorage implements Storage {
  private items = new Map<string, string>();
  get length() { return this.items.size; }
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) { this.items.set(key, value); }
  removeItem(key: string) { this.items.delete(key); }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  clear() { this.items.clear(); }
}

const attempt = {
  challengeId: 'challenge', recoveryProof: '1'.repeat(64),
  response: { id: 'YQ', rawId: 'YQ', type: 'public-key' as const, clientExtensionResults: {},
    response: { clientDataJSON: 'Yg', attestationObject: 'Yw' } },
};
type FinishCall = Parameters<typeof finishEnrollment>[3];
const result = {
  device: {
    id: 'device', userId: 'emp', label: 'Điện thoại', state: 'pending' as const, createdAt: '2026-11-30T00:00:00Z',
    credentialType: 'singleDevice' as const, backedUp: false, collision: false,
  },
  proof: '2'.repeat(64),
};

describe('Khôi phục đăng ký trên trình duyệt', () => {
  it('giữ passkey đã xác minh khi mất mạng và tiếp tục đúng lượt sau khi tải lại', async () => {
    const storage = new BrowserStorage();
    const call = vi.fn<FinishCall>().mockRejectedValueOnce(new UIError('Mất mạng', 'NETWORK')).mockResolvedValueOnce(result);
    saveEnrollment(storage, 'emp', attempt);
    await expect(finishEnrollment(storage, 'emp', attempt, call)).rejects.toMatchObject({ code: 'NETWORK' });
    expect(storage.getItem('ws:device:emp')).toBeNull();
    expect(getEnrollment(storage, 'other')).toBeNull();
    expect(() => saveEnrollment(storage, 'emp', { ...attempt, challengeId: 'new' })).toThrow();

    const restored = getEnrollment(storage, 'emp');
    expect(restored).toMatchObject(attempt);
    if (!restored) throw new Error('Enrollment was lost');
    await expect(finishEnrollment(storage, 'emp', restored, call)).resolves.toEqual(result.device);
    expect(call.mock.calls).toEqual(Array.from({ length: 2 }, () => ['/device/register/finish', 'POST', attempt]));
    expect(storage.getItem('ws:device-pending:emp')).toBe(JSON.stringify({ deviceId: result.device.id, proof: result.proof }));
    expect(getEnrollment(storage, 'emp')).toBeNull();
  });

  it('giữ liên kết đang dùng trong khi chờ duyệt', async () => {
    const storage = new BrowserStorage();
    storage.setItem('ws:device:emp', 'approved');
    saveEnrollment(storage, 'emp', attempt);
    await finishEnrollment(storage, 'emp', attempt, async () => result);
    expect(storage.getItem('ws:device:emp')).toBe('approved');
    expect(storage.getItem('ws:device-pending:emp')).toContain(result.proof);
  });

  it('xóa lượt hết hạn và cho phép đăng ký lại', async () => {
    const storage = new BrowserStorage();
    const call = vi.fn<FinishCall>().mockRejectedValueOnce(new UIError('Đăng ký hết hạn', 'ENROLLMENT_EXPIRED'));
    saveEnrollment(storage, 'emp', attempt);
    await expect(finishEnrollment(storage, 'emp', attempt, call)).rejects.toMatchObject({ code: 'ENROLLMENT_EXPIRED' });
    expect(getEnrollment(storage, 'emp')).toBeNull();
    expect(() => saveEnrollment(storage, 'emp', { ...attempt, challengeId: 'new' })).not.toThrow();
  });

  it('phản hồi cũ không ghi đè liên kết khi lượt đã được thay thế trong tab khác', async () => {
    const storage = new BrowserStorage();
    const replace = { ...attempt, challengeId: 'new' };
    const call = vi.fn<FinishCall>().mockImplementation(async () => {
      storage.clear();
      saveEnrollment(storage, 'emp', replace);
      return result;
    });
    saveEnrollment(storage, 'emp', attempt);
    await expect(finishEnrollment(storage, 'emp', attempt, call)).rejects.toThrow('đã thay đổi');
    expect(storage.getItem('ws:device:emp')).toBeNull();
    expect(getEnrollment(storage, 'emp')).toMatchObject(replace);
  });
});
