import { strToU8, zipSync } from 'fflate';
import { assignmentKey } from '../../../packages/shared/attendance';
import type { Assignment, Attendance } from '../../../packages/types';
import { dd, hm, shiftLabel } from './ui';

const xsi = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const labels = ['Ngày', 'Nhân viên', 'Ca làm', 'Giờ vào', 'Giờ ra', 'Phút làm', 'Phút trễ', 'Phút về sớm', 'Phút tăng ca', 'Trạng thái', 'Tổng phút trong ngày'];
const xmlText = (value: string) => Array.from(value).filter(ch => {
  const code = ch.codePointAt(0) ?? 0;
  return code === 9 || code === 10 || code === 13 || (code >= 32 && code < 0xd800)
    || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
}).join('').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function timesheetRows(shifts: { shift: Assignment; status: string }[], records: Attendance[], employeeName: (uid: string) => string) {
  const byId = new Map(records.map(row => [row.assignmentId, row]));
  const totals = new Map<string, number>();
  for (const row of records) {
    const day = assignmentKey(row.userId, row.date);
    totals.set(day, (totals.get(day) ?? 0) + row.workedMinutes);
  }
  const shown = new Set<string>();
  return shifts.map(({ shift, status }) => {
    const row = byId.get(shift.id);
    const day = assignmentKey(shift.userId, shift.date);
    const total = shown.has(day) ? '' : totals.get(day) ?? 0;
    shown.add(day);
    return [dd(shift.date), employeeName(shift.userId), shiftLabel(shift), hm(row?.checkIn), hm(row?.checkOut),
      row?.workedMinutes ?? 0, row?.lateMinutes ?? 0, row?.earlyMinutes ?? 0, row?.overtimeMinutes ?? 0, status, total];
  });
}

export function workbook(rows: (string | number)[][]) {
  const data = [labels, ...rows].map((values, i) => {
    const cells = values.map((value, c) => {
      const cell = ' r="' + String.fromCharCode(65 + c) + (i + 1) + '"';
      return typeof value === 'number' && Number.isFinite(value) ? '<c' + cell + '><v>' + value + '</v></c>'
        : '<c' + cell + ' t="inlineStr"' + (i === 0 ? ' s="1"' : '') + '><is><t xml:space="preserve">' + xmlText(String(value)) + '</t></is></c>';
    }).join('');
    return '<row r="' + (i + 1) + '">' + cells + '</row>';
  }).join('');
  const files: Record<string, string> = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + pkg + '"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="' + xsi + '" xmlns:r="' + rel + '"><sheets><sheet name="Bảng công" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + pkg + '"><Relationship Id="rId1" Type="' + rel +
      '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet xmlns="' + xsi + '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF353287"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + xsi + '"><sheetViews><sheetView workbookViewId="0">' +
      '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
      '<col min="1" max="1" width="15" customWidth="1"/><col min="2" max="3" width="28" customWidth="1"/>' +
      '<col min="4" max="9" width="17" customWidth="1"/><col min="10" max="11" width="22" customWidth="1"/></cols><sheetData>' +
      data + '</sheetData><autoFilter ref="A1:K' + (rows.length + 1) + '"/></worksheet>',
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, strToU8(declaration + contents)])));
}

export function saveWorkbook(rows: (string | number)[][]) {
  const blob = new Blob([new Uint8Array(workbook(rows))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const download = document.createElement('a');
  download.href = url;
  download.download = 'worksync-bang-cong.xlsx';
  document.body.append(download);
  download.click();
  download.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

