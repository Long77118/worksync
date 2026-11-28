import { useEffect, useRef, useState } from 'react';
import { Bell, Eye, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  notificationGroups, reminderRules, type NotificationConfig, type NotificationGroup, type NotificationLog,
  type NotificationPreferences, type NotificationSettings, type NotificationTemplate,
} from '../../../packages/shared/notifications';
import type { Client } from './client';
import { errorText } from './client';
import { browserRegistration, disableBrowserPush, enableBrowserPush, pushSupported, sendBrowserTest } from './notification-client';
import { asText, Badge, dd, hm, Loading, Notice, PageTitle, Table, type Field, type ModalContent } from './ui';

type Notify = (message: string, error?: boolean) => void;
const toneOptions = [{ value: 'fun', label: 'Vui nhộn' }, { value: 'serious', label: 'Nghiêm túc' }];
const groupOptions = Object.entries(notificationGroups).map(([value, label]) => ({ value, label }));

export function NotificationControls({ client, notify, administrator = false, preview, onTest }: {
  client: Client; notify: Notify; administrator?: boolean; preview?: NotificationTemplate; onTest?(): void;
}) {
  const [settings, setSettings] = useState<NotificationSettings>();
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const [permission, setPermission] = useState('Chưa kiểm tra');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void client.call<NotificationSettings>('/notifications/settings').then(value => {
      if (alive) setSettings(value);
    }).catch(error => { if (alive) setError(errorText(error)); });
    if (!client.demo) void browserRegistration().then(async value => {
      const subscribed = await value?.pushManager.getSubscription();
      if (alive) {
        setRegistration(value);
        setPermission(!pushSupported() ? 'Trình duyệt chưa hỗ trợ' : Notification.permission === 'granted'
          ? subscribed ? 'Đã cấp quyền và đăng ký' : 'Đã cấp quyền, chưa đăng ký'
          : Notification.permission === 'denied' ? 'Đã chặn trong cài đặt' : 'Chưa cấp quyền');
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [client]);
  async function update(preferences: NotificationPreferences) {
    const saved = await client.call<NotificationPreferences>('/notifications/preferences', 'PUT', preferences);
    setSettings(previous => previous && { ...previous, preferences: saved });
  }
  async function checkPermission() {
    if (client.demo) { setPermission('Bản demo'); return; }
    if (!pushSupported()) { setPermission('Trình duyệt chưa hỗ trợ'); return; }
    const current = await browserRegistration();
    setRegistration(current);
    const subscribed = await current?.pushManager.getSubscription();
    setPermission(Notification.permission === 'granted' ? subscribed ? 'Đã cấp quyền và đăng ký' : 'Đã cấp quyền, chưa đăng ký'
      : Notification.permission === 'denied' ? 'Đã chặn trong cài đặt' : 'Chưa cấp quyền');
  }
  async function perform(run: () => Promise<void>, onError?: () => void) {
    setBusy(true); setError('');
    try { await run(); } catch (error) { setError(errorText(error)); onError?.(); } finally { setBusy(false); }
  }
  return <section className="card employee-card notification-controls">
    <div className="card-head"><div><h2>{administrator ? 'Thử trên thiết bị này' : 'Thông báo'}</h2>
      <p>{administrator ? 'Gửi mẫu đang xem trước hoặc thông báo thử mặc định.' : 'Nhắc theo lịch ca đã phân.'}</p></div><Bell size={20} aria-hidden="true" /></div>
    {error && <Notice>{error}</Notice>}
    {!settings && !error && <Loading />}
    {settings && <>
      {!administrator && <div className="notification-options">
        <label className="check-field"><input type="checkbox" disabled={busy} checked={settings.preferences.enabled}
          onChange={event => {
            const enabled = event.target.checked;
            void perform(async () => {
              if (enabled && !client.demo) await enableBrowserPush(client.call, registration, settings.publicKey);
              await update({ ...settings.preferences, enabled });
              if (!enabled && !client.demo) await disableBrowserPush(client.call);
              await checkPermission();
            });
          }} /> Nhắc chấm công bằng push</label>
        <label className="check-field"><input type="checkbox" disabled={busy} checked={settings.preferences.inApp}
          onChange={event => {
            const inApp = event.target.checked;
            void perform(() => update({ ...settings.preferences, inApp }));
          }} /> Lời chúc hoàn thành trong app</label>
        <label className="field">Phong cách thông báo<select disabled={busy} value={settings.preferences.tone}
          onChange={event => {
            const tone = event.target.value === 'serious' ? 'serious' : 'fun';
            void perform(() => update({ ...settings.preferences, tone }));
          }}>{toneOptions.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
      </div>}
      <div className="notification-device">
      <h3>Quyền trên thiết bị này</h3>
      <p role="status">Quyền trên thiết bị · {permission}</p>
      {!settings.publicKey && !client.demo && <Notice>Dịch vụ nhắc chấm công chưa được cấu hình.</Notice>}
      <div className="notification-actions">
        <button className="button" disabled={busy} onClick={() => void perform(checkPermission)}>Kiểm tra quyền</button>
        <button className="button" disabled={busy || (!administrator && !settings.preferences.enabled) || (!settings.publicKey && !client.demo)}
          onClick={() => void perform(async () => {
            if (!client.demo) await enableBrowserPush(client.call, registration, settings.publicKey);
            await checkPermission();
          })}>{administrator ? 'Bật quyền trên thiết bị' : 'Đăng ký lại thiết bị'}</button>
        <button className="button" disabled={busy || (!settings.publicKey && !client.demo)} onClick={() => void perform(async () => {
          if (client.demo) {
            await client.call('/notifications/test', 'POST', { content: preview });
            notify(preview ? preview.title + ' · ' + preview.message : 'Đã gửi thông báo thử trong demo.');
          } else {
            await sendBrowserTest(client.call, preview);
            notify('Dịch vụ push đã nhận thông báo thử.');
          }
          onTest?.();
        }, onTest)}>Gửi thông báo thử</button>
      </div>
      <details className="notification-guides">
        <summary>Cách bật trên Android và iPhone</summary>
        <p><b>Android.</b> Mở WorkSync trong trình duyệt hỗ trợ, bật nhắc chấm công và chọn Cho phép. Nếu đã chặn, mở quyền của trang trong trình duyệt để bật lại.</p>
        <p><b>iPhone/iPad.</b> Trên iOS hoặc iPadOS 16.4 trở lên, mở WorkSync trong Safari, chọn Chia sẻ → Thêm vào Màn hình chính. Mở WorkSync từ biểu tượng vừa thêm rồi bật nhắc chấm công và chọn Cho phép.</p>
      </details>
      </div>
    </>}
  </section>;
}

export function CompletedWorkNotification({ client, now }: { client: Client; now: string }) {
  const [completed, setCompleted] = useState<{ template: NotificationTemplate; date: string } | null>(null);
  useEffect(() => {
    let alive = true;
    void client.call<{ template: NotificationTemplate; date: string } | null>('/employee/notifications/completed').then(result => {
      if (alive) setCompleted(result);
    }).catch(() => { if (alive) setCompleted(null); });
    return () => { alive = false; };
  }, [client, now]);
  return completed && <section className="card employee-card" aria-label="Thông báo hoàn thành ngày làm việc">
    <div className="card-head"><div><span>Ngày công {dd(completed.date)}</span><h2>{completed.template.title}</h2>
      <p>{completed.template.message}</p></div><Bell size={20} aria-hidden="true" /></div>
  </section>;
}

interface AdminNotificationData { config: NotificationConfig; templates: NotificationTemplate[]; logs: NotificationLog[] }
export function AdminNotifications({ client, open, notify, person }: {
  client: Client; open(content: ModalContent): void; notify: Notify; person(uid: string): string;
}) {
  const [data, setData] = useState<AdminNotificationData>();
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [group, setGroup] = useState<NotificationGroup>('before-in');
  const [tone, setTone] = useState('fun');
  const [previewId, setPreviewId] = useState('');
  const previewPanel = useRef<HTMLElement>(null);
  const reload = () => setVersion(value => value + 1);
  useEffect(() => {
    let alive = true;
    void client.call<AdminNotificationData>('/admin/notifications').then(value => {
      if (alive) { setData(value); setError(''); }
    }).catch(error => { if (alive) setError(errorText(error)); });
    return () => { alive = false; };
  }, [client, version]);
  const preview = data?.templates.find(t => t.id === previewId);
  useEffect(() => { if (previewId) previewPanel.current?.focus(); }, [previewId]);
  function editConfig(config: NotificationConfig) {
    open({
      title: 'Lịch nhắc chấm công',
      note: 'Nhập số phút từ 1 đến 120. Lần nhắc thứ hai phải muộn hơn lần thứ nhất.',
      fields: [{ name: 'enabled', label: 'Bật hệ thống nhắc nhở', type: 'checkbox', value: config.enabled },
        ...reminderRules.map(rule => ({ name: rule.id, label: rule.label + ' (phút)', type: 'number', value: config.offsets[rule.id] }))],
      run: async form => {
        await client.call('/admin/notifications/config', 'PUT', {
          enabled: form.has('enabled'), offsets: Object.fromEntries(reminderRules.map(r => [r.id, Number(asText(form, r.id))])),
        });
        reload();
      },
    });
  }
  function editTemplate(template?: NotificationTemplate) {
    const fields: Field[] = [
      { name: 'group', label: 'Nhóm', options: groupOptions, value: template?.group ?? group },
      { name: 'tone', label: 'Phong cách', options: toneOptions, value: template?.tone ?? tone },
      { name: 'title', label: 'Tiêu đề', value: template?.title, maxLength: 65 },
      { name: 'message', label: 'Nội dung', type: 'textarea', value: template?.message, maxLength: 200 },
    ];
    open({
      title: template ? 'Sửa mẫu thông báo' : 'Thêm mẫu thông báo', fields,
      run: async form => {
        await client.call('/admin/notifications/templates' + (template ? '/' + template.id : ''), template ? 'PUT' : 'POST',
          Object.fromEntries(fields.map(field => [field.name, asText(form, field.name)])));
        reload();
      },
    });
  }
  function deleteTemplate(template: NotificationTemplate) {
    open({
      title: 'Xóa mẫu thông báo', note: template.title, fields: [], danger: true, submit: 'Xóa mẫu',
      run: async () => {
        await client.call('/admin/notifications/templates/' + template.id, 'DELETE');
        if (previewId === template.id) setPreviewId('');
        reload();
      },
    });
  }
  return <>
    <PageTitle title="Thông báo" subtitle="Lịch nhắc chấm công, kho nội dung và kết quả gửi." />
    {error && <Notice>{error} <button className="link-button" onClick={reload}>Thử lại</button></Notice>}
    {!data && !error && <Loading />}
    {data && <>
      <section className="card employee-card">
        <div className="card-head"><div><h2>Lịch nhắc chấm công</h2>
          <Badge tone={data.config.enabled ? 'green' : 'gray'}>{data.config.enabled ? 'Đang bật' : 'Đã tắt'}</Badge></div>
          <button className="button" onClick={() => editConfig(data.config)}>Chỉnh lịch nhắc</button></div>
        <dl className="details">{reminderRules.map(rule => <div className="notification-offset" key={rule.id}>
          <dt>{rule.label}</dt><dd>{data.config.offsets[rule.id]} phút</dd>
        </div>)}</dl>
      </section>
      <div className="notification-library">
      <section className="card employee-card">
        <div className="card-head"><h2>Kho nội dung</h2><button className="button" onClick={() => editTemplate()}><Plus size={16} /> Thêm mẫu</button></div>
        <div className="notification-actions notification-filters">
          <select aria-label="Nhóm thông báo" value={group} onChange={e => { setGroup(e.target.value as NotificationGroup); setPreviewId(''); }}>
            {groupOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
          <select aria-label="Phong cách mẫu" value={tone} onChange={e => { setTone(e.target.value); setPreviewId(''); }}>
            {toneOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        </div>
        <div className="notification-template-list"><Table headers={['Tiêu đề', 'Thao tác']} empty="Chưa có mẫu trong nhóm này." rows={data.templates.filter(t => t.group === group && t.tone === tone).map(t => ({
          key: t.id, cells: [t.title, <div className="inline-actions">
            <button className="icon-button" title="Xem trước" aria-label={'Xem trước ' + t.title} aria-pressed={previewId === t.id}
              onClick={() => { setPreviewId(t.id); if (previewId === t.id) previewPanel.current?.focus(); }}><Eye size={16} /></button>
            <button className="icon-button" title="Sửa mẫu" aria-label={'Sửa mẫu ' + t.title} onClick={() => editTemplate(t)}><Pencil size={16} /></button>
            <button className="icon-button" title="Xóa mẫu" aria-label={'Xóa mẫu ' + t.title} onClick={() => deleteTemplate(t)}><Trash2 size={16} /></button>
          </div>],
        }))} /></div>
      </section>
      <div className="notification-preview-column">
        {preview && <section className="notification-preview" aria-label="Xem trước thông báo" ref={previewPanel} tabIndex={-1}>
          <Bell size={19} aria-hidden="true" /><div><h3>{preview.title}</h3><p>{preview.message}</p></div>
        </section>}
        <NotificationControls client={client} notify={notify} administrator preview={preview} onTest={reload} />
      </div>
      </div>
      <section className="card employee-card">
        <div className="card-head"><h2>Lịch sử gửi</h2><button className="button" onClick={reload}>Làm mới lịch sử</button></div>
        <Table mobileCards headers={['Thời gian', 'Tài khoản', 'Tiêu đề', 'Kết quả', 'Chi tiết']} empty="Chưa có lượt gửi nào." rows={data.logs.map(log => ({
          key: log.id, cells: [dd(log.at) + ' ' + hm(log.at), person(log.userId), log.title,
            <Badge tone={log.outcome === 'accepted' ? 'green' : log.outcome === 'retry' ? 'amber' : 'rose'}>
              {log.outcome === 'accepted' ? 'Dịch vụ đã nhận' : log.outcome === 'retry' ? 'Chờ gửi lại' : 'Thất bại'}</Badge>,
            <details className="audit-detail"><summary>{log.kind === 'test' ? 'Thông báo thử' : 'Lần gửi ' + log.attempt}</summary><code className="wrap-code">{log.detail}</code></details>],
        }))} />
      </section>
    </>}
  </>;
}
