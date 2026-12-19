import type { Assignment, Attendance, User } from '../../../packages/types';
import {
  builtInTemplates, completedWorkDate, defaultNotificationConfig, defaultNotificationPreferences,
  type NotificationConfig, type NotificationLog, type NotificationPreferences, type NotificationTemplate,
} from '../../../packages/shared/notifications';
import { notificationConfigForm, notificationPreferencesForm, notificationTemplateForm } from '../../../packages/validation/notifications';
import { UIError } from './client';

import type { InboxItem } from '../../../packages/shared/inbox';

interface State {
  inbox?: Record<string, InboxItem[]>;
  config: NotificationConfig;
  templates: NotificationTemplate[];
  logs: NotificationLog[];
  preferences: Record<string, NotificationPreferences>;
}
const storage = 'ws:demo-notifications:v1';
function restore(): State {
  try {
    const previous = sessionStorage.getItem(storage);
    if (previous) return JSON.parse(previous) as State;
  } catch { /* Start a new demo session. */ }
  return { config: defaultNotificationConfig, templates: [...builtInTemplates], logs: [], preferences: {} };
}
export function demoNotifications() {
  const state = restore();
  function save() {
    try { sessionStorage.setItem(storage, JSON.stringify(state)); } catch { /* Keep the current demo usable. */ }
  }
  return (path: string, method: string, input: Record<string, unknown>, user: User, now: string, records: Attendance[], assignments: Assignment[]) => {
    const prefs = state.preferences[user.id] ?? defaultNotificationPreferences;
    state.inbox ??= {};
    const items = state.inbox[user.id] ??= [];
    function add(id: string, kind: InboxItem['kind'], title: string, message: string, at = now) {
      if (items.some(row => row.id === id)) return;
      items.unshift({ id, at, title, message, kind, read: false });
      save();
    }
    if (path === '/employee/notifications/inbox') {
      for (const r of records.filter(r => r.userId === user.id)) {
        if (r.checkIn) add(r.id + '-in', 'receipt', 'Đã chấm vào ca', 'WorkSync đã ghi nhận giờ vào của bạn.', r.checkIn);
        if (r.checkOut) add(r.id + '-out', 'receipt', 'Đã chấm ra ca', 'WorkSync đã ghi nhận giờ ra của bạn.', r.checkOut);
      }
      return { items: structuredClone(items.filter(i => Date.parse(i.at) >= Date.parse(now) - 30 * 86400000 && i.at <= now)
        .sort((a, b) => b.at.localeCompare(a.at))), now };
    }
    if (path === '/employee/notifications/read' && method === 'PUT') {
      for (const item of items) {
        if (input.id === item.id || (typeof input.through === 'string' && item.at <= input.through)) item.read = true;
      }
      save();
      return { ok: true };
    }
    if (path === '/notifications/settings') return { preferences: prefs, publicKey: null, config: state.config };
    if (path === '/notifications/preferences') {
      const parsed = notificationPreferencesForm.safeParse(input);
      if (!parsed.success) throw new UIError('Cài đặt thông báo không hợp lệ.');
      state.preferences[user.id] = parsed.data;
      save();
      return parsed.data;
    }
    if (path === '/notifications/test') {
      const content = input.content as NotificationTemplate | undefined;
      if (user.role !== 'admin' && content) throw new UIError('Chỉ quản trị viên được gửi mẫu thử tùy chỉnh.');
      if (user.role === 'employee') add(crypto.randomUUID(), 'test', 'Thông báo thử WorkSync', 'Bạn đã nhận được thông báo trên thiết bị này.');
      state.logs.unshift({ id: crypto.randomUUID(), userId: user.id, title: content?.title ?? 'Thông báo thử WorkSync',
        at: now, outcome: 'accepted', detail: 'Demo', kind: 'test', attempt: 1 });
      state.logs = state.logs.slice(0, 100);
      save();
      return { ok: true };
    }
    if (path === '/employee/notifications/completed') {
      const day = completedWorkDate(assignments.filter(a => a.userId === user.id), records.filter(r => r.userId === user.id), now);
      const template = state.config.enabled && prefs.inApp && day
        ? state.templates.find(t => t.group === 'completed' && t.tone === prefs.tone) : null;
      if (template && day) add('completed-' + day, 'completed', template.title, template.message);
      return template ? { template, date: day } : null;
    }
    if (user.role !== 'admin') throw new UIError('Cần quyền quản trị.');
    if (path === '/admin/notifications') return structuredClone(state);
    if (path === '/admin/notifications/config') {
      const parsed = notificationConfigForm.safeParse(input);
      if (!parsed.success) throw new UIError('Kiểm tra thời điểm gửi theo hướng dẫn.');
      state.config = parsed.data;
      save();
      return parsed.data;
    }
    if (path.startsWith('/admin/notifications/templates')) {
      const target = path.split('/')[4];
      if (target && !state.templates.some(t => t.id === target)) throw new UIError('Không tìm thấy mẫu thông báo.');
      if (method === 'DELETE') {
        state.templates = state.templates.filter(t => t.id !== target);
        save();
        return { ok: true };
      }
      const parsed = notificationTemplateForm.safeParse(input);
      if (!parsed.success) throw new UIError('Nhập đủ nội dung mẫu.');
      if (!target && state.templates.length >= 250) throw new UIError('Kho mẫu đã đạt giới hạn 250 nội dung.');
      const template = { id: target ?? crypto.randomUUID(), ...parsed.data };
      state.templates = [...state.templates.filter(t => t.id !== template.id), template];
      save();
      return template;
    }
    throw new UIError('Không tìm thấy chức năng thông báo.');
  };
}
