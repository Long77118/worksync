import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, CircleCheck, LogIn, LogOut, PartyPopper, X } from 'lucide-react';
import type { EmployeeHome } from '../../../packages/types';
import { pendingReminder, type Inbox } from '../../../packages/shared/inbox';
import { errorText, type Client } from './client';
import { playChime, taskBadge, vibrate } from './notification-effects';
import { dd, hm, Loading, Notice } from './ui';
import './inbox.css';

const icons = { in: LogIn, out: LogOut, receipt: CircleCheck, completed: PartyPopper, test: Bell };
const endpoint = '/employee/notifications/';

export function EmployeeInbox({ client, home, now, openHome }: {
  client: Client; home: EmployeeHome | null; now: string; openHome(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const version = useRef(0);
  const [feed, setFeed] = useState<Inbox>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const data = await client.call<Inbox>(endpoint + 'inbox');
      if (request === version.current) { setFeed(data); setError(''); }
    } catch (e) {
      if (request === version.current) { setFeed(undefined); setError(errorText(e)); }
    }
  }, [client]);

  useEffect(() => {
    void refresh();
    return () => { version.current++; };
  }, [refresh, now]);

  useEffect(() => {
    let timer: number | undefined;
    function message(event: MessageEvent) {
      if (event.data?.type === 'worksync:cue') {
        const played = document.hasFocus() && Date.now() < event.data.until && playChime();
        if (played && event.data.vibration) vibrate();
        event.ports[0]?.postMessage(played);
      } else if (event.data?.type === 'worksync:push') {
        // The push service may deliver before the Worker commits its receipt.
        window.clearTimeout(timer);
        timer = window.setTimeout(refresh, 1200);
      }
    }
    navigator.serviceWorker?.addEventListener('message', message);
    window.addEventListener('worksync:inbox', refresh);
    return () => {
      navigator.serviceWorker?.removeEventListener('message', message);
      window.removeEventListener('worksync:inbox', refresh);
      window.clearTimeout(timer);
    };
  }, [refresh]);

  const unread = feed?.items.filter(item => !item.read).length ?? 0;
  const task = feed && home && pendingReminder(feed.items, home, feed.now > now ? feed.now : now);
  useEffect(() => {
    if (feed && home) void taskBadge(Boolean(task));
  }, [feed, home, task]);

  async function read(id?: string) {
    if (!feed || busy) return;
    setBusy(true);
    try {
      await client.call(endpoint + 'read', 'PUT', id ? { id } : { through: feed.now });
      await refresh();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  return <>
    <button className="icon-button inbox-bell" aria-haspopup="dialog" title="Thông báo"
      aria-label={unread ? 'Thông báo, ' + unread + ' chưa đọc' : 'Thông báo cá nhân'}
      onClick={() => { dialog.current?.showModal(); void refresh(); }}>
      <Bell size={19} aria-hidden="true" />
      {unread > 0 && <span>{unread > 99 ? '99+' : unread}</span>}
    </button>
    <dialog ref={dialog} className="employee-inbox" aria-label="Thông báo cá nhân"
      onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
      <div className="inbox-content">
        <div className="inbox-head">
          <div><h2>Thông báo</h2><small>30 ngày gần đây{feed && ' · ' + unread + ' chưa đọc'}</small></div>
          <button className="icon-button" aria-label="Đóng thông báo" onClick={() => dialog.current?.close()}><X size={20} /></button>
        </div>
        {task && <button className="inbox-task" onClick={() => { dialog.current?.close(); openHome(); }}>
          <Bell size={17} /> Bạn còn lượt chấm {task.kind === 'in' ? 'vào' : 'ra'} ca <b>Về trang chủ →</b>
        </button>}
        {unread > 0 && <button className="link-button inbox-read" disabled={busy} onClick={() => void read()}>
          <CheckCheck size={17} /> Đọc tất cả
        </button>}
        {error && <div><Notice>{error}</Notice><button className="link-button" onClick={() => void refresh()}>Thử lại</button></div>}
        {!feed && !error && <Loading />}
        {feed?.items.length === 0 && <p className="inbox-empty">Chưa có thông báo. Lời nhắc và xác nhận chấm công sẽ xuất hiện ở đây.</p>}
        <ul className="inbox-list">
          {feed?.items.map(item => {
            const Icon = icons[item.kind];
            return <li key={item.id} data-unread={!item.read}>
              <span className="inbox-symbol"><Icon size={18} aria-hidden="true" /></span>
              <div><strong>{item.title}</strong><p>{item.message}</p>
                <time dateTime={item.at}>{hm(item.at)} · {dd(item.at)}</time>
                {!item.read && <button disabled={busy} className="link-button" onClick={() => void read(item.id)}>Đánh dấu đã đọc</button>}
              </div>
            </li>;
          })}
        </ul>
      </div>
    </dialog>
  </>;
}
