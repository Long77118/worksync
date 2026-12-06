import { strToU8, zipSync } from 'fflate';
import { assignmentKey } from '../../../packages/shared/attendance';
import type { Assignment, Attendance } from '../../../packages/types';
import type { ReconciledMonth } from './timesheet-report';
import { shiftLabel } from './ui';

const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const labels = ['Ngày công', 'Nhân viên', 'Ca làm', 'Giờ vào (VN)', 'Giờ ra (VN)', 'Phút làm', 'Phút trễ', 'Phút về sớm',
  'Phút tăng ca', 'Trạng thái', 'Tổng phút các ca trong file'];
const xmlText = (value: string) => Array.from(value).filter(ch => {
  const code = ch.codePointAt(0) ?? 0;
  return code === 9 || code === 10 || code === 13 || (code >= 32 && code < 0xd800)
    || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
}).join('').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

type Cell = string | number | undefined | { value: number; style: 2 | 3 | 4 };
interface Sheet {
  name: string; labels: string[]; rows: Cell[][]; widths: number[]; metadata?: Cell[][]; frozenColumns?: number;
}
const dateSerial = (date: string) => Date.parse(date + 'T00:00:00Z') / 86_400_000 + 25_569;
const dateCell = (date: string): Cell => ({ value: dateSerial(date), style: 2 });
const timeCell = (instant?: string | null): Cell => instant
  ? { value: (Date.parse(instant) + 7 * 3_600_000) / 86_400_000 + 25_569, style: 3 } : undefined;
const hoursCell = (minutes: number): Cell => ({ value: minutes / 1440, style: 4 });

export function timesheetRows(shifts: { shift: Assignment; status: string }[], records: Attendance[], employeeName: (uid: string) => string) {
  const byId = new Map(records.map(row => [row.assignmentId, row]));
  const totals = new Map<string, number>();
  for (const { shift } of shifts) {
    const row = byId.get(shift.id);
    if (!row?.checkOut) continue;
    const day = assignmentKey(shift.userId, shift.date);
    totals.set(day, (totals.get(day) ?? 0) + row.workedMinutes);
  }
  const shown = new Set<string>();
  return shifts.map(({ shift, status }): Cell[] => {
    const row = byId.get(shift.id);
    const day = assignmentKey(shift.userId, shift.date);
    const total = shown.has(day) ? '' : totals.get(day);
    shown.add(day);
    return [dateCell(shift.date), employeeName(shift.userId), shiftLabel(shift), timeCell(row?.checkIn), timeCell(row?.checkOut),
      row?.checkOut ? row.workedMinutes : undefined, row?.lateMinutes, row?.checkOut ? row.earlyMinutes : undefined,
      row?.checkOut ? row.overtimeMinutes : undefined, status, total];
  });
}

const styles = '<styleSheet xmlns="' + spreadsheet + '"><numFmts count="3"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>' +
  '<numFmt numFmtId="165" formatCode="dd/mm/yyyy hh:mm"/><numFmt numFmtId="166" formatCode="[h]:mm"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/>' +
  '<name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF353287"/>' +
  '<bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
  [164, 165, 166].map(id => '<xf numFmtId="' + id + '" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>').join('') +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function worksheet(sheet: Sheet) {
  const metadata = sheet.metadata ?? [];
  const header = metadata.length + 1;
  const end = header + sheet.rows.length;
  const lastColumn = String.fromCharCode(64 + sheet.labels.length);
  const data = [...metadata, sheet.labels, ...sheet.rows].map((values, index) => {
    const row = index + 1;
    const cells = values.map((value, c) => {
      const cell = ' r="' + String.fromCharCode(65 + c) + row + '"';
      if (value === undefined) return '<c' + cell + '/>';
      if (typeof value === 'object') return '<c' + cell + ' s="' + value.style + '"><v>' + value.value + '</v></c>';
      if (typeof value === 'number' && Number.isFinite(value)) return '<c' + cell + '><v>' + value + '</v></c>';
      return '<c' + cell + ' t="inlineStr"' + (row === header ? ' s="1"' : '') + '><is><t xml:space="preserve">' +
        xmlText(String(value)) + '</t></is></c>';
    }).join('');
    return '<row r="' + row + '">' + cells + '</row>';
  }).join('');
  const frozen = sheet.frozenColumns ?? 0;
  const columns = sheet.widths.map((width, idx) => '<col min="' + (idx + 1) + '" max="' + (idx + 1) + '" width="' + width + '" customWidth="1"/>').join('');
  return '<worksheet xmlns="' + spreadsheet + '"><sheetViews><sheetView workbookViewId="0"><pane ' +
    (frozen ? 'xSplit="' + frozen + '" ' : '') + 'ySplit="' + header + '" topLeftCell="' + String.fromCharCode(65 + frozen) + (header + 1) +
    '" activePane="' + (frozen ? 'bottomRight' : 'bottomLeft') + '" state="frozen"/></sheetView></sheetViews><cols>' + columns +
    '</cols><sheetData>' + data + '</sheetData><autoFilter ref="A' + header + ':' + lastColumn + end + '"/></worksheet>';
}

function packageSheets(sheets: Sheet[]) {
  const files: Record<string, string> = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheets.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + pkg + '"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="' + spreadsheet + '" xmlns:r="' + rel + '"><bookViews><workbookView/></bookViews><sheets>' +
      sheets.map(({ name }, idx) => '<sheet name="' + name + '" sheetId="' + (idx + 1) + '" r:id="rId' + (idx + 1) + '"/>').join('') +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + pkg + '">' +
      sheets.map((_, idx) => '<Relationship Id="rId' + (idx + 1) + '" Type="' + rel + '/worksheet" Target="worksheets/sheet' + (idx + 1) + '.xml"/>').join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': styles,
  };
  sheets.forEach((sheet, idx) => { files['xl/worksheets/sheet' + (idx + 1) + '.xml'] = worksheet(sheet); });
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, strToU8(declaration + contents)])));
}

export function workbook(rows: Cell[][]) {
  return packageSheets([{ name: 'Bảng công', labels, rows, widths: [15, 28, 27, 21, 21, 13, 13, 15, 16, 24, 30] }]);
}

export function monthlyWorkbook(report: ReconciledMonth) {
  const review = report.activePeriod || report.pendingRows.length > 0;
  const metadata: Cell[][] = [
    ['WorkSync · Bảng công tháng', report.month, 'Trạng thái', review ? 'Bản đối soát' : 'Đã đủ dữ liệu đối soát'],
    ['Ngày đầu kỳ', dateCell(report.from), 'Ngày cuối kỳ', dateCell(report.to), 'Dữ liệu lúc (giờ VN)', timeCell(report.generatedAt)],
    ['Nhóm', report.team || 'Tất cả', 'Nhân viên', report.employeeId ? report.staff.get(report.employeeId)?.name ?? report.employeeId : 'Tất cả'],
    ['Ca qua đêm ghi theo ngày bắt đầu ca. Giờ làm lấy từ các lượt đã có giờ vào và ra.'],
  ];
  const summary: Sheet = {
    name: 'Tổng hợp tháng', metadata, frozenColumns: 2,
    labels: ['Mã nhân viên', 'Họ tên', 'Nhóm', 'Ca đã phân', 'Ca đủ giờ', 'Tổng giờ làm', 'Phút đi trễ', 'Phút về sớm',
      'Phút sau giờ ca', 'Ngày nghỉ đã duyệt', 'Mục cần xử lý'],
    widths: [32, 27, 23, 14, 14, 16, 15, 16, 18, 25, 19],
    rows: report.employees.map(row => [row.id, row.name, row.team, row.planned, row.complete, row.complete ? hoursCell(row.worked) : undefined,
      row.late, row.early, row.overtime, row.leaves, row.flagged]),
  };
  const detail: Sheet = {
    name: 'Chi tiết đối soát', metadata, frozenColumns: 2,
    labels: ['Ngày công', 'Mã nhân viên', 'Họ tên', 'Nhóm', 'Mã ca', 'Thứ tự ca', 'Ca làm', 'Bắt đầu lịch (VN)', 'Kết thúc lịch (VN)',
      'Giờ vào (VN)', 'Giờ ra (VN)', 'Phút làm', 'Phút đi trễ', 'Phút về sớm', 'Phút sau giờ ca', 'Trạng thái', 'Điều chỉnh', 'Cần xử lý', 'Phút nghỉ giữa ca'],
    widths: [15, 32, 27, 23, 41, 12, 23, 24, 24, 22, 22, 13, 15, 16, 17, 38, 21, 14, 21],
    rows: report.rows.map(row => {
      const person = report.staff.get(row.userId);
      return [dateCell(row.date), row.userId, person?.name, person?.team, row.kind === 'shift' ? row.id : undefined, row.slot, row.name,
        timeCell(row.startsAt), timeCell(row.endsAt), timeCell(row.checkIn), timeCell(row.checkOut),
        row.worked, row.late, row.early, row.overtime, row.status, row.adjustment, row.flagged ? 'Có' : '', row.breakMinutes];
    }),
  };
  return packageSheets([summary, detail]);
}

export function saveWorkbook(bytes: Uint8Array, filename: string) {
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const download = document.createElement('a');
  download.href = url;
  download.download = filename;
  document.body.append(download);
  download.click();
  download.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
