/** Reads spreadsheets away from the page: a huge or hostile file can be stopped without freezing the CRM. */
import { read, utils, type WorkBook } from 'xlsx';
import { decodeText } from './decode';

export interface SheetData {
  rows: string[][];
  /** Column → is every value a number (shown right-aligned)? */
  numeric: boolean[];
  merges: { r: number; c: number; rows: number; cols: number }[];
  total: number;
  hiddenCols: number;
}
export const MAX_ROWS = 5000;
export const MAX_COLS = 200;

let book: WorkBook;
/** Lines in a CSV: SheetJS does not say how many it left out. */
let csvLines = 0;

function sheet(i: number): SheetData {
  const ws = book.Sheets[book.SheetNames[i]];
  if (!ws?.['!ref']) return { rows: [], numeric: [], merges: [], total: 0, hiddenCols: 0 };
  const full = utils.decode_range((ws['!fullref'] as string | undefined) ?? ws['!ref']);
  const range = utils.decode_range(ws['!ref']);
  const cols = Math.min(MAX_COLS, range.e.c + 1);
  const rows: string[][] = [];
  const numeric = Array<boolean>(cols).fill(true);
  const last = Math.min(range.e.r, MAX_ROWS - 1);
  for (let r = 0; r <= last; r++) {
    const row: string[] = [];
    for (let c = 0; c < cols; c++) {
      const cell = ws[utils.encode_cell({ r, c })];
      row.push(cell ? (cell.w ?? (cell.v === undefined ? '' : String(cell.v))) : '');
      if (cell && cell.t !== 'n' && cell.t !== 'z' && r > 0) numeric[c] = false;
    }
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((v) => !v)) rows.pop();
  const merges = (ws['!merges'] ?? []).filter((m) => m.s.r <= last && m.s.c < cols).map((m) => ({ r: m.s.r, c: m.s.c, rows: Math.min(m.e.r, last) - m.s.r + 1, cols: Math.min(m.e.c, cols - 1) - m.s.c + 1 }));
  return { rows, numeric, merges, total: rows.length < last + 1 ? rows.length : rows.length === MAX_ROWS ? Math.max(full.e.r + 1, csvLines) : full.e.r + 1, hiddenCols: range.e.c + 1 - cols };
}

/** An .xlsx or .ods without its closing record is incomplete, and SheetJS would search it for minutes. */
function cutOff(b: Uint8Array) {
  if (b[0] !== 0x50 || b[1] !== 0x4b) return false;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 5 && b[i + 3] === 6) return false;
  return true;
}

self.onmessage = (e: MessageEvent<{ buf?: ArrayBuffer; csv?: boolean; sheet?: number }>) => {
  try {
    if (e.data.buf) {
      if (cutOff(new Uint8Array(e.data.buf))) throw new Error('incomplete');
      // CSV values stay as typed: no guessed dates, no lost leading zeros.
      const text = e.data.csv ? decodeText(e.data.buf) : '';
      csvLines = 0;
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) csvLines++;
      if (text && !text.endsWith('\n')) csvLines++;
      book = e.data.csv ? read(text, { type: 'string', raw: true, sheetRows: MAX_ROWS }) : read(new Uint8Array(e.data.buf), { type: 'array', sheetRows: MAX_ROWS, cellHTML: false, cellFormula: false, dateNF: 'dd/mm/yyyy' });
      const hidden = book.Workbook?.Sheets?.map((s) => !!s.Hidden) ?? [];
      const names = book.SheetNames.map((name, index) => ({ name, index })).filter((s) => !hidden[s.index]);
      postMessage({ names });
    } else if (e.data.sheet !== undefined) postMessage({ index: e.data.sheet, data: sheet(e.data.sheet) });
  } catch (err) {
    postMessage({ error: /password|encrypt/i.test(String(err)) ? 'This spreadsheet is password-protected. Download it and open it with the password.' : 'This spreadsheet is damaged and cannot be opened.' });
  }
};
