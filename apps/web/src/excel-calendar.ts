import { cellXml, columnName, columnWidths, spreadsheet } from './excel-format';
import { attendanceCalendar, type ReconciledMonth } from './timesheet-report';

const sheetName = 'Bảng chấm công';
const legend = 'X = Đủ lượt vào và ra của tất cả ca     P = Nghỉ đã duyệt     ! = Cần đối soát (xem Chi tiết đối soát)     Trống = Không có ca hoặc chưa đến lượt';
const rowXml = (row: number, height: number, cells: string) =>
  `<row r="${row}" ht="${height}" customHeight="1">${cells}</row>`;

export function calendarSheet(report: ReconciledMonth) {
  const { days, rows } = attendanceCalendar(report);
  const [year, month] = report.month.split('-');
  const last = columnName(days.length + 2);
  const legendRow = rows.length + 8;
  const header = (row: number, key: 'day' | 'weekday') => days.map((day, index) =>
    cellXml(index + 3, row, day[key], day.weekday === 'CN' ? 'sunday' : 'day')).join('');
  const grid = rows.map(({ name, jobTitle, marks }, index) => {
    const row = index + 7;
    const lines = Math.max(1, Math.ceil(name.length / 22), Math.ceil(jobTitle.length / 15));
    const cells = marks.map((mark, i) =>
      cellXml(i + 3, row, mark || undefined, mark === '!' ? 'review' : mark === 'P' ? 'leave' : 'grid'));
    return rowXml(row, lines * 17, cellXml(0, row, index + 1, 'serial') + cellXml(1, row, name, 'name') +
      cellXml(2, row, jobTitle || undefined, 'grid') + cells.join(''));
  });
  const merges = [`A1:${last}1`, 'A5:A6', 'B5:B6', 'C5:C6', `A${legendRow}:${last}${legendRow}`];
  const xml = `<worksheet xmlns="${spreadsheet}">` +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    '<sheetViews><sheetView workbookViewId="0" showGridLines="0">' +
    '<pane xSplit="3" ySplit="6" topLeftCell="D7" activePane="bottomRight" state="frozen"/>' +
    '<selection pane="bottomRight" activeCell="D7" sqref="D7"/></sheetView></sheetViews>' +
    '<cols>' + columnWidths([5, 25, 17, 6, ...Array(days.length - 1).fill(4)]) + '</cols><sheetData>' +
    rowXml(1, 30, cellXml(0, 1, `BẢNG CHẤM CÔNG THÁNG ${month}/${year}`, 'title')) +
    rowXml(2, 16, cellXml(2, 2, 'Tháng', 'period') + cellXml(3, 2, Number(month), 'period')) +
    rowXml(3, 16, cellXml(2, 3, 'Năm', 'period') + cellXml(3, 3, Number(year), 'period')) +
    rowXml(5, 17, ['STT', 'Tên nhân viên', 'Chức vụ'].map((label, i) => cellXml(i, 5, label, 'day')).join('') + header(5, 'day')) +
    rowXml(6, 19, [0, 1, 2].map(i => cellXml(i, 6, undefined, 'day')).join('') + header(6, 'weekday')) +
    grid.join('') + rowXml(legendRow, 32, cellXml(0, legendRow, legend, 'legend')) + '</sheetData>' +
    `<mergeCells count="${merges.length}">` + merges.map(ref => `<mergeCell ref="${ref}"/>`).join('') + '</mergeCells>' +
    '<printOptions horizontalCentered="1"/>' +
    '<pageMargins left="0.25" right="0.25" top="0.4" bottom="0.4" header="0.15" footer="0.15"/>' +
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
  return { name: sheetName, xml, repeatRows: 6 };
}
