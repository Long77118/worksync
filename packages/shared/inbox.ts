import type { EmployeeHome } from '../types';
import { chooseAction } from './attendance';

export interface InboxItem {
  id: string;
  at: string;
  title: string;
  message: string;
  kind: 'in' | 'out' | 'receipt' | 'completed' | 'test';
  assignmentId?: string;
  read: boolean;
}

export interface Inbox {
  items: InboxItem[];
  now: string;
}

// Several reminders can point to a single punch. Reading one never completes that punch.
export function pendingReminder(items: InboxItem[], home: EmployeeHome, now: string) {
  const { action, currentAssignment } = chooseAction(home.assignments, home.records, now);
  if (!action || !currentAssignment) return;
  return items.find(item => item.kind === action && item.assignmentId === currentAssignment.id);
}
