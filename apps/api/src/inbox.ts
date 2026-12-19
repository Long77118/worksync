import type { Inbox, InboxItem } from '../../../packages/shared/inbox';
import type { Reader, Transaction } from './store';
import { conflict } from './http';

const retention = 30 * 86400000;
const prefix = (uid: string) => uid.length + '_' + uid + '_';
const throughPath = (uid: string) => 'notificationReadThrough/' + uid;
type Stored = InboxItem & { userId: string };
type Cursor = { id: string; at: string };

export function addInbox(tx: Transaction, uid: string, at: string, item: Omit<InboxItem, 'id' | 'at' | 'read'>) {
  const id = prefix(uid) + Date.parse(at) + '_' + crypto.randomUUID();
  const row: Stored = { ...item, id, userId: uid, at, read: false };
  tx.set('notificationInbox/' + id, row, true);
}

export async function inbox(db: Reader, uid: string, now: string): Promise<Inbox> {
  const start = prefix(uid);
  const [rows, cursor] = await Promise.all([
    db.query<Stored>('notificationInbox', { documentIdRange: {
      from: start + (Date.parse(now) - retention), to: start + Date.parse(now) + '~',
    } }),
    db.get<Cursor>(throughPath(uid)),
  ]);
  const items = rows.filter(row => row.userId === uid && row.id.startsWith(start))
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    .map(({ id, title, message, at, kind, assignmentId, read }) => ({
      id: id.slice(start.length), title, message, at, kind, assignmentId, read: read || Boolean(cursor && at <= cursor.at),
    }));
  return { items, now };
}

export async function readInbox(tx: Transaction, uid: string, input: { id: string } | { through: string }, now: string) {
  if ('through' in input) {
    const previous = await tx.get<Cursor>(throughPath(uid));
    const at = input.through > now ? now : input.through;
    if (!previous || at > previous.at) tx.set(throughPath(uid), { id: uid, at });
    return;
  }
  const path = 'notificationInbox/' + prefix(uid) + input.id;
  const row = await tx.get<Stored>(path);
  if (!row || row.userId !== uid || Date.parse(row.at) < Date.parse(now) - retention) throw conflict('Thông báo đã hết hạn.');
  if (!row.read) tx.set(path, { ...row, read: true });
}
