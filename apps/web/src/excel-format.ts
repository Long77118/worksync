export const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

export function columnName(index: number) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

const xmlText = (value: string) => Array.from(value).filter(ch => {
  const code = ch.codePointAt(0) ?? 0;
  return code === 9 || code === 10 || code === 13 || (code >= 32 && code < 0xd800)
    || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
}).join('').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const font = (name: string, size: number, bold = false, color = '000000') =>
  `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="${name}"/></font>`;
const fonts = [
  font('Calibri', 11), font('Calibri', 11, true, 'FFFFFF'),
  font('Times New Roman', 10), font('Times New Roman', 10, true), font('Times New Roman', 15, true, 'CE1919'),
];
const fills = [
  '<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>',
  ...['353287', 'A9D18E', 'F4B183', 'FFE7B3', 'E1EDFF'].map(color =>
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`),
];
const borders = [
  '<border><left/><right/><top/><bottom/><diagonal/></border>',
  ...['thin', 'dotted'].map(line => '<border><left style="thin"/><right style="thin"/>' +
    `<top style="${line}"/><bottom style="${line}"/><diagonal/></border>`),
];
function calendarFormat(fontId: number, fillId = 0, borderId = 0, horizontal = 'center') {
  return `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" ` +
    'applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
    `<alignment horizontal="${horizontal}" vertical="center" wrapText="1"/></xf>`;
}
const numberFormat = (id: number) =>
  `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`;
const formats = {
  normal: '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  header: '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>',
  date: numberFormat(164), time: numberFormat(165), hours: numberFormat(166),
  title: calendarFormat(4), period: calendarFormat(3, 0, 1), day: calendarFormat(3, 3, 1),
  sunday: calendarFormat(3, 4, 1), serial: calendarFormat(2, 3, 2), name: calendarFormat(2, 0, 2, 'left'),
  grid: calendarFormat(2, 0, 2), review: calendarFormat(3, 5, 2), leave: calendarFormat(3, 6, 2),
  legend: calendarFormat(2, 0, 0, 'left'),
};
type Format = keyof typeof formats;
const formatIds = new Map(Object.keys(formats).map((key, index) => [key, index]));
const section = (name: string, parts: string[]) => `<${name} count="${parts.length}">${parts.join('')}</${name}>`;
export const styles = '<styleSheet xmlns="' + spreadsheet + '"><numFmts count="3"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>' +
  '<numFmt numFmtId="165" formatCode="dd/mm/yyyy hh:mm"/><numFmt numFmtId="166" formatCode="[h]:mm"/></numFmts>' +
  section('fonts', fonts) + section('fills', fills) + section('borders', borders) +
  section('cellStyleXfs', [formats.normal]) + section('cellXfs', Object.values(formats)) +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

export function cellXml(column: number, row: number, value: string | number | undefined, format: Format = 'normal') {
  const address = columnName(column) + row;
  const style = format === 'normal' ? '' : ` s="${formatIds.get(format)}"`;
  if (value === undefined) return `<c r="${address}"${style}/>`;
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${address}"${style}><v>${value}</v></c>`;
  return `<c r="${address}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlText(String(value))}</t></is></c>`;
}

export const columnWidths = (widths: number[]) => widths.map((width, index) =>
  `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('');
