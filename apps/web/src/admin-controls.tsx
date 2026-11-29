import { Pencil, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Field } from './ui';

export const textField = (name: string, label: string, value?: string): Field => ({ name, label, value, maxLength: 100 });
export function actionButton(text: string, onClick: () => void) { return <button className="button button-sm" onClick={onClick}>{text}</button>; }
export function editButton(label: string, onClick: () => void) {
  return <button className="icon-button" type="button" aria-label={label} title={label} onClick={onClick}><Pencil size={16} /></button>;
}
export function deleteButton(label: string, onClick: () => void) {
  return <button className="icon-button" type="button" aria-label={label} title={label} onClick={onClick}><Trash2 size={16} /></button>;
}
export function EditSection({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="card section-card"><div className="card-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}
