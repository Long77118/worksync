import type { Device, Challenge } from './models';
import type { Database } from './store';
import { lt } from './store';
import { iso } from './http';

export async function cleanup(db: Database, maxBatches?: number) {
  const now = iso();
  for (let batch = 0; batch < (maxBatches ?? 8); batch++) {
    const challenges = await db.query<Challenge>('authChallenges', { filters: [lt('expiresAt', now)], limit: 150 });
    if (!challenges.length) break;
    await db.transaction(async tx => {
      const current = await tx.getMany<Challenge>(challenges.map(row => 'authChallenges/' + row.id));
      for (const row of current) {
        if (row && row.expiresAt < now) tx.delete('authChallenges/' + row.id);
      }
    });
  }
  for (let batch = 0; batch < (maxBatches ?? 6); batch++) {
    const devices = await db.query<Device>('devices', { filters: [lt('fingerprintUntil', now)], limit: 100 });
    if (!devices.length) break;
    await db.transaction(async tx => {
      const current = await tx.getMany<Device>(devices.map(device => 'devices/' + device.id));
      for (const latest of current) {
        if (latest?.fingerprintUntil && latest.fingerprintUntil < now) tx.set('devices/' + latest.id, {
          ...latest, fingerprintHash: undefined, fingerprintUntil: undefined,
        });
      }
    });
  }
}

