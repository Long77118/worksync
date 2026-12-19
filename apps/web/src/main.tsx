import { lazy, StrictMode, Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeftRight, ArrowRight, Bell, CalendarClock, CheckCheck, ChevronDown, ClipboardCheck, ClipboardList, Clock3, History, House,
  LayoutDashboard, LogOut, Menu, Moon, RefreshCw, Settings, ShieldCheck, Smartphone, Sun, UserRound, UsersRound, Wifi, X, type LucideIcon,
} from 'lucide-react';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/500.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import './style.css';
import { errorText, loadClient, type Client, UIError } from './client';
import { Avatar, Brand, Loading, Modal, Notice, queryDays, rangeFor, Toast, type ModalContent } from './ui';
import type { AdminSnapshot, EmployeeHome, NetworkPageData, Session } from '../../../packages/types';

import { EmployeeInbox } from './inbox';

const loadAdminPage = () => import('./admin');
const loadNetworks = () => import('./networks');
function PageLoadError() {
  return <Notice>Không thể tải màn hình này. <button className="link-button" onClick={() => location.reload()}>Tải lại WorkSync</button></Notice>;
}
function lazyPage<Props>(load: () => Promise<(props: Props) => ReactNode>) {
  return lazy<(props: Props) => ReactNode>(async () => ({ default: await load().catch(() => PageLoadError) }));
}
const AdminPage = lazyPage(async () => (await loadAdminPage()).AdminPage);
const Networks = lazyPage(async () => (await loadNetworks()).Networks);
const EmployeePage = lazyPage(async () => (await import('./employee')).EmployeePage);
const adminTitle: Record<string, string> = {
  overview: 'Tổng quan', employees: 'Nhân viên', attendance: 'Chấm công', devices: 'Thiết bị', networks: 'Mạng làm việc',
  shifts: 'Ca làm việc', timesheet: 'Bảng công', approvals: 'Yêu cầu phê duyệt', notifications: 'Thông báo', audit: 'Nhật ký bảo mật', settings: 'Cài đặt',
};
const employeeTitle: Record<string, string> = { home: 'Chấm công', history: 'Lịch sử', leave: 'Xin nghỉ', myDevice: 'Thiết bị', profile: 'Hồ sơ' };

type Nav = { title: string; links: [string, LucideIcon][] };
const adminNav: Nav[] = [
  { title: '', links: [['overview', LayoutDashboard]] },
  { title: 'VẬN HÀNH', links: [['employees', UsersRound], ['attendance', Clock3], ['shifts', CalendarClock], ['timesheet', ClipboardList], ['approvals', ClipboardCheck]] },
  { title: 'QUẢN TRỊ', links: [['devices', Smartphone], ['networks', Wifi], ['notifications', Bell], ['audit', ShieldCheck], ['settings', Settings]] },
];
const employeeNav: [string, LucideIcon][] = [['home', House], ['history', History], ['myDevice', Smartphone], ['profile', UserRound]];
const demoMode = import.meta.env.MODE === 'demo';
const storedTheme = () => { try { return localStorage.getItem('ws:theme') || 'system'; } catch { return 'system'; } };

function Login({ client, notice }: { client: Client; notice?: string }) {
  const [mode, setMode] = useState<'signin' | 'recovery' | 'email' | 'phone'>('signin');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError(''); setMessage('');
    const data = new FormData(e.currentTarget);
    const identifier = String(data.get('identifier') ?? '').trim();
    try {
      if (mode === 'email') {
        await client.reset(identifier);
        setMessage('Nếu tài khoản tồn tại, bạn sẽ nhận được email đặt lại mật khẩu.');
      } else await client.signIn(identifier, String(data.get('password') ?? ''));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  if (client.demo) return <main className="center"><Brand /><Notice>Bản demo sử dụng dữ liệu minh họa.</Notice>
    <button className="button primary" onClick={() => client.switchRole?.('admin')}>Mở bản demo <ArrowRight size={17} /></button></main>;
  const go = (next: typeof mode) => { setMode(next); setError(''); setMessage(''); };
  return <main className="login-layout">
    <div className="login-visual" aria-hidden="true"><div><span><ShieldCheck size={42} /></span><p className="login-visual-title">Ca làm của bạn, giờ công rõ ràng.</p></div></div>
    <div className="login-main"><div className="login-form card">
      <Brand /><h1>{mode === 'signin' ? 'Đăng nhập WorkSync' : 'Đặt lại mật khẩu'}</h1>
      {notice && <Notice>{notice}</Notice>}
      {(mode === 'signin' || mode === 'email') && <>
      {!client.configured && <Notice>Ứng dụng chưa được kết nối với Firebase và API WorkSync.</Notice>}
      <form key={mode} onSubmit={submit}>
        <label className="field">{mode === 'signin' ? 'Số điện thoại hoặc email' : 'Email công việc'}
          <input name="identifier" type={mode === 'signin' ? 'text' : 'email'} autoComplete="username" autoCapitalize="none" spellCheck={false}
            required placeholder={mode === 'signin' ? '0912345678 hoặc ten@congty.vn' : 'ten@congty.vn'} /></label>
        {mode === 'signin' && <label className="field">Mật khẩu<input name="password" type="password" autoComplete="current-password" required /></label>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {message && <p className="form-message" role="status">{message}</p>}
        <button className="button primary" disabled={busy || !client.configured}>{busy ? 'Đang xử lý…' : mode === 'signin' ? 'Đăng nhập' : 'Gửi liên kết'} <ArrowRight size={17} /></button>
      </form></>}
      {mode === 'recovery' && <><p>Bạn đăng nhập bằng tài khoản nào?</p><div className="recovery-options">
        <button className="button" onClick={() => go('phone')}>Tài khoản số điện thoại</button>
        <button className="button" onClick={() => go('email')}>Tài khoản email</button>
      </div></>}
      {mode === 'phone' && <Notice>Liên hệ quản trị viên nơi làm việc và cung cấp số điện thoại đã đăng ký để được hỗ trợ đặt lại mật khẩu.</Notice>}
      {mode === 'signin' ? <button className="link-button" onClick={() => go('recovery')}>Quên mật khẩu?</button>
        : <button className="link-button" onClick={() => go('signin')}>Quay về đăng nhập</button>}
    </div></div>
  </main>;
}
function App() {
  const [client, setClient] = useState<Client>();
  const [bootError, setBootError] = useState('');
  const [signed, setSigned] = useState<boolean>();
  const [session, setSession] = useState<Session>();
  const [data, setData] = useState<AdminSnapshot>();
  const [networkData, setNetworkData] = useState<NetworkPageData>();
  const initialNetworkData = useRef(false);
  const [home, setHome] = useState<EmployeeHome | null>(null);
  const [range, setRange] = useState<{ from: string; to: string }>();
  const [page, setPage] = useState(() => location.hash.slice(1));
  const [theme, setTheme] = useState(storedTheme);
  const [online, setOnline] = useState(navigator.onLine);
  const [sessionVersion, setSessionVersion] = useState(0);
  const [networkVersion, setNetworkVersion] = useState(0);
  const [error, setError] = useState('');
  const [reauth, setReauth] = useState(false);
  const [modal, setModal] = useState<ModalContent>();
  const [toast, setToast] = useState<{ message: string; error: boolean }>();
  const [drawer, setDrawer] = useState(false);
  const drawerDialog = useRef<HTMLDialogElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const [account, setAccount] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [pageLoading, setPageLoading] = useState(false);
  const loading = sessionLoading || pageLoading;
  const isNetworkPage = session?.user.role === 'admin' && page === 'networks';
  const dataRange = isNetworkPage ? undefined : range;
  const reloadSession = useCallback(() => setSessionVersion(v => v + 1), []);
  const refresh = useCallback(() => {
    if (isNetworkPage) setNetworkVersion(v => v + 1);
    else reloadSession();
  }, [isNetworkPage, reloadSession]);
  const handleLoadError = useCallback((e: unknown) => {
    if (e instanceof UIError && e.code === 'DEVICE_REQUIRED') { reloadSession(); return; }
    if (e instanceof UIError && (e.code === 'FORBIDDEN' || e.code === 'SIGN_IN')) {
      setData(undefined); setNetworkData(undefined); setHome(null); setSession(undefined); setModal(undefined);
    }
    setReauth(e instanceof UIError && e.code === 'SIGN_IN');
    setError(errorText(e));
  }, [reloadSession]);
  const closeToast = useCallback(() => setToast(undefined), []);
  const notify = useCallback((message: string, error = false) => setToast({ message, error }), []);
  useEffect(() => {
    const dialog = drawerDialog.current;
    if (!dialog) return;
    if (drawer && !dialog.open) {
      dialog.showModal();
      (dialog.querySelector<HTMLElement>('[aria-current="page"]') ?? dialog.querySelector<HTMLElement>('.drawer-close'))?.focus();
    } else if (!drawer && dialog.open) {
      dialog.close();
      drawerTrigger.current?.focus();
    }
  }, [drawer]);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 881px)');
    const close = () => { if (desktop.matches) setDrawer(false); };
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, []);
  useEffect(() => {
    let alive = true;
    void loadClient().then(value => { if (alive) setClient(value); }).catch(() => { if (alive) setBootError('Không thể khởi tạo WorkSync.'); });
    return () => { alive = false; };
  }, []);
  useEffect(() => client?.watch(value => {
    initialNetworkData.current = false;
    setSigned(value); setSession(undefined); setHome(null); setData(undefined); setNetworkData(undefined); setRange(undefined);
    setError(''); setReauth(false); setAccount(false); setModal(undefined); reloadSession();
  }), [client, reloadSession]);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const isDark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isDark ? '#101426' : '#F8FAFC');
    };
    apply();
    try { localStorage.setItem('ws:theme', theme); } catch { /* Preference remains for this tab. */ }
    media.addEventListener('change', apply);
    return () => { media.removeEventListener('change', apply); };
  }, [theme]);
  useEffect(() => {
    const update = () => { setOnline(navigator.onLine); if (navigator.onLine) refresh(); };
    const hash = () => setPage(location.hash.slice(1));
    window.addEventListener('online', update); window.addEventListener('offline', update); window.addEventListener('hashchange', hash);
    return () => {
      window.removeEventListener('online', update); window.removeEventListener('offline', update); window.removeEventListener('hashchange', hash);
    };
  }, [refresh]);
  useEffect(() => {
    if (!signed || !client) { setSessionLoading(false); return; }
    let alive = true;
    setSessionLoading(true);
    const networks = location.hash === '#networks';
    if (networks) void loadNetworks().catch(() => {});
    void client.call<Session & { networkPage?: NetworkPageData }>(networks ? '/session?view=networks' : '/session').then(({ networkPage, ...current }) => {
      if (!alive) return;
      if (networkPage && location.hash === '#networks') {
        initialNetworkData.current = true;
        setNetworkData(networkPage);
      }
      setSession(current); setError(''); setReauth(false);
    }).catch(e => {
      if (alive) handleLoadError(e);
    }).finally(() => {
      if (alive) setSessionLoading(false);
    });
    return () => { alive = false; };
  }, [sessionVersion, client, signed, handleLoadError]);
  useEffect(() => {
    if (!session || !client) { setPageLoading(false); return; }
    const preloaded = initialNetworkData.current;
    initialNetworkData.current = false;
    if (isNetworkPage && preloaded) { setPageLoading(false); return; }
    let alive = true;
    setPageLoading(true);
    setError('');
    void (async () => {
      try {
        if (isNetworkPage) {
          void loadNetworks().catch(() => {});
          const result = await client.call<NetworkPageData>('/admin/networks');
          if (alive) setNetworkData(result);
        } else if (session.user.role === 'admin') {
          void loadAdminPage().catch(() => {});
          const result = await client.call<AdminSnapshot>('/admin/snapshot?' + queryDays(dataRange ?? rangeFor(session.now)));
          if (alive) setData(result);
        } else if (session.deviceAccess) {
          const result = await client.call<EmployeeHome>('/employee/home');
          if (alive) setHome(result);
        } else setHome(null);
      } catch (e) {
        if (alive) handleLoadError(e);
      } finally { if (alive) setPageLoading(false); }
    })();
    return () => { alive = false; };
  }, [client, session, isNetworkPage, dataRange, networkVersion, handleLoadError]);
  function navigate(next: string) {
    if (next !== page && ['overview', 'attendance', 'timesheet', 'shifts'].includes(next)) setRange(undefined);
    if (page !== next) { location.hash = next; setPage(next); window.scrollTo(0, 0); }
    setDrawer(false); setAccount(false);
  }
  if (bootError) return <main className="center"><Notice>{bootError}</Notice></main>;
  if (!client || signed === undefined) return <main className="center"><Brand /><Loading /></main>;
  if (!signed) return <Login client={client} />;
  if (!session && !error) return <main className="center"><Brand /><Loading /></main>;
  if (!session) return <main className="center"><Brand /><Notice>{error}</Notice><div className="inline-actions">
    {!reauth && <button className="button" disabled={loading} onClick={refresh}>Thử lại</button>}
    <button className="button primary" onClick={() => void client.signOut().catch(e => setError(errorText(e)))}>{reauth ? 'Đăng nhập lại' : 'Đăng xuất'}</button></div></main>;

  const admin = session.user.role === 'admin';
  const restricted = !admin && !session.deviceAccess;
  const adminPage = page === 'profile' || Object.hasOwn(adminTitle, page) ? (page || 'overview') : 'overview';
  const employeePage = restricted ? 'myDevice' : Object.hasOwn(employeeTitle, page) ? page : 'home';
  const active = admin ? adminPage : employeePage;
  const label = admin ? adminTitle[active] ?? 'Hồ sơ' : employeeTitle[active];
  const pending = data ? [...data.deviceRequests, ...data.attendanceRequests, ...data.leaveRequests].filter(x => x.status === 'pending').length : 0;
  const adminGroups = adminNav;
  const links = restricted ? employeeNav.filter(([key]) => key === 'myDevice') : employeeNav;
  const demoSwitch = () => { client.switchRole?.(admin ? 'employee' : 'admin'); navigate(admin ? 'home' : 'overview'); };
  const userMenu = <div className="account-menu">
    {!restricted && <button onClick={() => navigate('profile')}><UserRound size={17} /> Hồ sơ cá nhân</button>}
    {demoMode && <button onClick={demoSwitch}><ArrowLeftRight size={17} /> {admin ? 'Góc nhìn nhân viên' : 'Góc nhìn quản trị'}</button>}
    <button onClick={() => void client.signOut().catch(e => notify(errorText(e), true))}><LogOut size={17} /> Đăng xuất</button>
  </div>;
  const adminNavigation = (mobile = false) => <>
    <div className="sidebar-brand"><button onClick={() => navigate('overview')} aria-label="WorkSync, tổng quan"><Brand /></button>
      {mobile && <button className="icon-button drawer-close" onClick={() => setDrawer(false)} aria-label="Đóng menu"><X size={21} /></button>}</div>
    <div className="workspace"><span className="workspace-icon"><CheckCheck size={17} /></span><span><b>{session.workplaceName}</b></span></div>
    <nav className="sidebar-nav" aria-label="Điều hướng quản trị">{adminGroups.map(group => <div key={group.title}>{group.title && <div className="nav-group">{group.title}</div>}
      {group.links.map(([key, Icon]) => <button key={key} onClick={() => navigate(key)} aria-current={active === key ? 'page' : undefined}>
        <Icon size={18} strokeWidth={1.9} /><span>{adminTitle[key]}</span>{key === 'approvals' && pending > 0 && <span className="nav-count">{pending}</span>}
      </button>)}</div>)}</nav>
  </>;
  return <div className={'app ' + (admin ? 'app-admin' : 'app-employee')}>
      <a className="skip-main" href="#main" onClick={event => { event.preventDefault(); document.getElementById('main')?.focus(); }}>Đến nội dung chính</a>
      {admin && <><aside className="sidebar">{adminNavigation()}</aside>
        <dialog className="mobile-drawer" id="admin-menu" ref={drawerDialog} aria-label="Menu quản trị"
          onCancel={event => { event.preventDefault(); setDrawer(false); }}
          onClick={event => { if (event.target === event.currentTarget) setDrawer(false); }}>
          <div className="drawer-panel">{adminNavigation(true)}</div>
        </dialog></>}
      <div className="body-shell">
        <header className="topbar">
          <div className="crumb">
            {admin ? <><button className="icon-button hide-desktop" ref={drawerTrigger} aria-label="Mở menu" aria-controls="admin-menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><Menu size={23} /></button>
              <span className="crumb-root">Quản trị</span><span className="crumb-slash">/</span><b>{label}</b></> : <Brand />}
          </div>
          <div className="top-actions">
            {demoMode && <button className="demo-chip" aria-label="Chế độ demo" onClick={demoSwitch} title={admin ? 'Mở góc nhìn nhân viên' : 'Mở góc nhìn quản trị'}><span /> <span>Chế độ demo</span><ArrowLeftRight size={14} /></button>}
            <button className="icon-button theme-toggle" aria-label="Đổi giao diện sáng tối" title="Đổi giao diện"
              onClick={() => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')}>
              <Sun className="sun-icon" size={18} /><Moon className="moon-icon" size={18} />
            </button>
            {!admin && !restricted && <EmployeeInbox key={session.user.id} client={client} home={home} now={session.now}
              openHome={() => navigate('home')} />}
            <button className="icon-button top-refresh" aria-label="Làm mới dữ liệu" title="Làm mới dữ liệu" disabled={loading} onClick={refresh}><RefreshCw size={18} className={loading ? 'spin' : ''} /></button>
            <div className="user-control">
              <button className="user-button" onClick={() => setAccount(x => !x)} aria-expanded={account} aria-label="Menu tài khoản">
                <Avatar name={session.user.name} /><span className="top-user"><b>{session.user.name}</b><small>{admin ? 'Quản trị viên' : 'Nhân viên'}</small></span><ChevronDown size={16} />
              </button>{account && userMenu}
            </div>
          </div>
        </header>
        <main className={'content ' + (!admin || active === 'profile' ? 'personal-content' : '') + (!admin && active === 'home' ? ' attendance-content' : '')} id="main" tabIndex={-1}>
          {!online && admin && <Notice>Mất Internet. Dữ liệu hiển thị là lần tải gần nhất.</Notice>}
          {error && <Notice>{error} <button className="link-button" onClick={refresh}>Thử lại</button></Notice>}
          <div key={active} className="page-stack">
            <Suspense fallback={<Loading />}>
            {isNetworkPage ? networkData ? <Networks client={client} data={networkData} open={setModal} notify={notify} /> : !error && <Loading />
              : admin && active !== 'profile' ? data ? <AdminPage page={active} client={client} data={data}
              session={data.generatedAt ? { ...session, now: data.generatedAt } : session} refresh={refresh}
              navigate={navigate} open={setModal} notify={notify} range={range ?? rangeFor(session.now)} setRange={setRange} loading={loading} /> : !error && <Loading />
              : <EmployeePage page={active} client={client} session={session} home={home} online={online} navigate={navigate} refresh={refresh} refreshing={loading}
                open={setModal} notify={notify} theme={theme} setTheme={setTheme} />}
            </Suspense>
          </div>
        </main>
        {!admin && !restricted && <nav className="bottom-nav" aria-label="Điều hướng nhân viên">
          {links.map(([key, Icon]) => <button key={key} onClick={() => navigate(key)} aria-current={active === key ? 'page' : undefined}
            aria-label={key === 'home' ? 'Trang chủ' : employeeTitle[key]}>
            <Icon size={21} aria-hidden="true" /><span>{key === 'home' ? 'Trang chủ' : employeeTitle[key]}</span></button>)}</nav>}
      </div>
      {modal && <Modal key={modal.title} content={modal} close={() => setModal(undefined)}
        done={() => { setModal(undefined); notify(modal.success ?? (modal.prepare ? 'Đã gửi yêu cầu duyệt thiết bị.' : 'Đã lưu thay đổi.')); refresh(); }} />}
      {toast && <Toast message={toast.message} danger={toast.error} close={closeToast} />}
    </div>;
}
const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);

