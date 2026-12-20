import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, AlertCircle, CircleCheck, LoaderCircle, X } from 'lucide-react';
import { ZONE, dayOffset, workDate } from '../../../packages/shared/attendance';
import type { Assignment, Shift } from '../../../packages/types';
import { errorText } from './client';

const time = new Intl.DateTimeFormat('vi-VN', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const local = new Intl.DateTimeFormat('vi-VN', { timeZone: ZONE, day: '2-digit', month: '2-digit', year: 'numeric' });
const english = new Intl.DateTimeFormat('vi-VN', { timeZone: ZONE, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
export const hm = (date?: string | null) => date ? time.format(new Date(date)) : '—';
const flexText = (action: 'in' | 'out', from?: string, to?: string) =>
  (action === 'in' ? 'Vào' : 'Ra') + (from && to ? ' linh hoạt ' + from + '–' + to : ' linh hoạt theo giờ thực tế');
export const flexWindowLabel = (shift: Assignment) => shift.flex && (shift.flex.byPunch
  ? flexText(shift.flex.action) : flexText(shift.flex.action, hm(shift.flex.from), hm(shift.flex.to)));
export const shiftTemplateLabel = (shift: Shift) => shift.name + ' (' + shift.start + '–' + shift.end
  + (shift.flex ? ' · ' + (shift.flex.byPunch
    ? flexText(shift.flex.action) : flexText(shift.flex.action, shift.flex.from, shift.flex.to)) : '') + ')';
export const shiftLabel = (shift: Assignment) => 'Ca ' + (shift.slot ?? 1) + ' · ' + shift.name;
export const dd = (date?: string | null) => date ? local.format(new Date(date)) : '—';
export const longDate = (date: string) => { const s = english.format(new Date(date)); return s.charAt(0).toUpperCase() + s.slice(1); };
export const rangeFor = (now: string) => ({ from: dayOffset(workDate(now), -30), to: workDate(now) });
export const queryDays = (days: { from: string; to: string }) => new URLSearchParams(days).toString();
export const asText = (data: FormData, key: string) => String(data.get(key) ?? '');
export const localTime = (value: string) => new Date(value + '+07:00').toISOString();
export function initials(name: string) { return name.trim().split(/\s+/).slice(-2).map(s => s[0]).join('').toUpperCase(); }
export function Avatar({ name, color = 0, small = false }: { name: string; color?: number; small?: boolean }) {
  return <span className={'avatar avatar-' + color % 5 + (small ? ' avatar-small' : '')} aria-hidden="true">{initials(name)}</span>;
}
export function Brand() {
  return <div className="brand"><span className="mark"><Activity size={22} strokeWidth={2.6} /></span><b>Work<span>Sync</span></b></div>;
}
export function Mascot({ mood = 'wave' }: { mood?: 'wave' | 'happy' | 'rest' }) {
  const labels = { wave: 'Linh vật WorkSync vẫy tay', happy: 'Linh vật WorkSync mỉm cười', rest: 'Linh vật WorkSync đang nghỉ' };
  return <svg className="employee-mascot" viewBox="0 0 92 92" role="img" aria-label={labels[mood]}>
    <ellipse cx="46" cy="84" rx="26" ry="5" fill="var(--mascot-shadow, #F3DCCB)" />
    <path d="M18 52c0-20 12-34 28-34s28 14 28 34c0 14-12 26-28 26S18 66 18 52z" fill="#FFD9C2" />
    <path d="M40 20c1-6 5-9 9-9 0 4-2 7-5 9z" fill="#7BC9A9" />
    {mood === 'wave' ? <g fill="#3A2E39"><circle cx="37" cy="50" r="3.6" /><circle cx="55" cy="50" r="3.6" /></g>
      : <path d={mood === 'happy' ? 'M33 51q4-7 8 0m10 0q4-7 8 0' : 'M33 49q4 5 8 0m10 0q4 5 8 0'}
        fill="none" stroke="#3A2E39" strokeWidth="2.6" strokeLinecap="round" />}
    <g fill="#FFB1A3"><ellipse cx="29" cy="58" rx="5" ry="3.2" /><ellipse cx="63" cy="58" rx="5" ry="3.2" /></g>
    <path d={mood === 'rest' ? 'M43 60q3 3 6 0' : 'M40 59q6 6 12 0'} fill="none" stroke="#3A2E39" strokeWidth="2.6" strokeLinecap="round" />
    {mood !== 'rest' && <path d={mood === 'wave' ? 'M72 46q10-6 12-17' : 'M72 47q9-5 12-13M20 47q-9-5-12-13'}
      fill="none" stroke="#FFD9C2" strokeWidth="7" strokeLinecap="round" />}
  </svg>;
}
export function Badge({ tone = 'gray', children, dot = true }: { tone?: string; children: ReactNode; dot?: boolean }) {
  return <span className={'badge badge-' + tone}>{dot && <i />}{children}</span>;
}
export function PageTitle({ title, children, subtitle }: { title: string; children?: ReactNode; subtitle?: string }) {
  return <div className="page-title"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{children && <div className="page-actions">{children}</div>}</div>;
}
export function Empty({ children = 'Chưa có dữ liệu để hiển thị.' }: { children?: ReactNode }) {
  return <div className="empty">{children}</div>;
}
export function Loading() {
  return <div className="skeleton-grid" role="status" aria-label="Đang tải"><span /><span /><span /></div>;
}
export function Notice({ children }: { children: ReactNode }) {
  return <div className="notice" role="status"><AlertCircle size={18} /><span>{children}</span></div>;
}
export function Table({ headers, rows, empty, mobileCards = false }: {
  headers: string[]; rows: { key: string; cells: ReactNode[] }[]; empty?: string; mobileCards?: boolean;
}) {
  return rows.length ? <div className={'table-scroll' + (mobileCards ? ' table-mobile-cards' : '')}><table role="table">
    <thead role="rowgroup"><tr role="row">{headers.map(label => <th role="columnheader" scope="col" key={label}>{label}</th>)}</tr></thead>
    <tbody role="rowgroup">{rows.map(({ key, cells }) => <tr role="row" key={key}>{cells.map((cell, i) => (
      <td role="cell" key={headers[i]}>
        {mobileCards && i > 0 && <span className="mobile-cell-label" aria-hidden="true">{headers[i]}</span>}
        <div className="table-value">{cell}</div>
      </td>
    ))}</tr>)}</tbody>
  </table></div> : <Empty>{empty}</Empty>;
}
export type Field = {
  name: string; label: string; type?: string; value?: string | number | boolean; required?: boolean;
  min?: number; max?: number;
  placeholder?: string; options?: { label: string; value: string }[]; emptyOption?: string; minLength?: number; maxLength?: number; autoComplete?: string;
};
export function Fields({ fields }: { fields: Field[] }) {
  return <>{fields.map(f => <label key={f.name} className={f.type === 'checkbox' ? 'check-field' : 'field'}>
    {f.type === 'checkbox' ? <><input name={f.name} type="checkbox" defaultChecked={Boolean(f.value)} />{f.label}</> : <>
      {f.label}
      {f.options ? <select name={f.name} defaultValue={String(f.value ?? '')} required={f.required !== false}>
        <option value="">{f.emptyOption ?? 'Chọn ' + f.label.toLowerCase()}</option>{f.options.map(o => <option value={o.value} key={o.value}>{o.label}</option>)}
      </select> : f.type === 'textarea'
        ? <textarea name={f.name} placeholder={f.placeholder} defaultValue={String(f.value ?? '')} minLength={f.minLength} maxLength={f.maxLength ?? 400} required={f.required !== false} />
        : <input name={f.name} min={f.min} max={f.max} type={f.type ?? 'text'} placeholder={f.placeholder} defaultValue={String(f.value ?? '')} minLength={f.minLength} maxLength={f.maxLength} autoComplete={f.autoComplete} required={f.required !== false} />}
    </>}
  </label>)}</>;
}
type ModalBase = {
  title: string; success?: string; alternate?: { label: string; select(): void };
};
type ModalForm = {
  note?: string; fields: Field[]; submit?: string; danger?: boolean; preview?(data: FormData): ReactNode;
};
export type ModalContent = ModalBase & (
  | { custom(setBusy: (busy: boolean) => void): ReactNode; prepare?: never }
  | (ModalForm & (
    | { run(data: FormData): Promise<void>; prepare?: never }
    | { prepare(data: FormData): Promise<() => Promise<unknown>>; run?: never; verifyLabel: string; verifyNote: string }
  ))
);
export function Modal({ content, close, done }: { content: ModalContent; close: () => void; done: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [verify, setVerify] = useState<(() => Promise<unknown>)>();
  const [previewData, setPreviewData] = useState<FormData>();
  const danger = !('custom' in content) && content.danger;
  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!modal.open) modal.showModal();
    const first = danger ? modal.querySelector<HTMLElement>('.modal-actions button') :
      modal.querySelector<HTMLElement>('form input, form select, form textarea, [data-modal-focus]');
    first?.focus();
    if (formRef.current) setPreviewData(new FormData(formRef.current));
    return () => {
      if (modal.open) modal.close();
      requestAnimationFrame(() => {
        if (!document.querySelector('dialog[open]')) (trigger?.isConnected ? trigger : document.getElementById('main'))?.focus();
      });
    };
  }, [danger]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || 'custom' in content) return;
    setBusy(true); setError('');
    try {
      if (verify) {
        await verify();
        done();
      } else if (content.prepare) {
        const confirm = await content.prepare(new FormData(event.currentTarget));
        setVerify(() => confirm);
        setBusy(false);
      } else {
        await content.run(new FormData(event.currentTarget));
        done();
      }
    } catch (error) { setError(errorText(error)); setVerify(undefined); setBusy(false); }
  }
  return <dialog className="modal" ref={dialog} aria-labelledby="modal-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="modal-header"><h2 id="modal-title">{content.title}</h2><button className="icon-button" type="button" aria-label="Đóng" onClick={close} disabled={busy}><X size={19} /></button></div>
    {content.alternate && <div className="modal-note"><button className="link-button" type="button" disabled={busy} onClick={content.alternate.select}>{content.alternate.label}</button></div>}
    {'custom' in content ? content.custom(setBusy) : <>
    {(verify && content.prepare ? content.verifyNote : content.note) && <p className="modal-note">{verify && content.prepare ? content.verifyNote : content.note}</p>}
    <form ref={formRef} onSubmit={submit} onChange={event => { if (content.preview) setPreviewData(new FormData(event.currentTarget)); }}>
      <div hidden={Boolean(verify)}><Fields fields={content.fields} /></div>
      {!verify && previewData && content.preview?.(previewData)}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><button className="button" type="button" onClick={close} disabled={busy}>Hủy</button>
        <button className={'button ' + (content.danger ? 'danger' : 'primary')} disabled={busy}>{busy && <LoaderCircle className="spin" size={16} />}{verify && content.prepare ? content.verifyLabel : content.submit ?? 'Lưu thay đổi'}</button></div>
    </form></>}
  </dialog>;
}
export function Toast({ message, close, danger = false }: { message: string; close: () => void; danger?: boolean }) {
  useEffect(() => { const id = window.setTimeout(close, 4400); return () => window.clearTimeout(id); }, [message, close]);
  return <div className={'toast' + (danger ? ' toast-error' : '')} role={danger ? 'alert' : 'status'}>
    {danger ? <AlertCircle size={21} /> : <span><CircleCheck size={21} /></span>}
    <span>{message}</span><button type="button" aria-label="Đóng thông báo" className="icon-button" onClick={close}><X size={16} /></button>
  </div>;
}

