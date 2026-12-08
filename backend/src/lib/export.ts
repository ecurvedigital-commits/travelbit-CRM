import type { Response } from 'express';
import ExcelJS from 'exceljs';

export interface ExportColumn<T> {
  header: string;
  value: (row: T) => string | number | null | undefined | Date;
  width?: number;
}

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  // neutralise spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv<T>(rows: T[], cols: ExportColumn<T>[]): string {
  const head = cols.map((c) => csvCell(c.header)).join(',');
  const body = rows.map((r) => cols.map((c) => csvCell(c.value(r))).join(',')).join('\n');
  return '﻿' + head + '\n' + body;
}

export async function sendExport<T>(res: Response, format: string | undefined, name: string, rows: T[], cols: ExportColumn<T>[]) {
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'TravelBit CRM';
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = cols.map((c) => ({ header: c.header, width: c.width ?? 18 }));
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF08342C' } };
    for (const r of rows) ws.addRow(cols.map((c) => c.value(r) ?? ''));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}-${stamp}.xlsx"`);
    await wb.xlsx.write(res);
    return res.end();
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${stamp}.csv"`);
  res.send(toCsv(rows, cols));
}
