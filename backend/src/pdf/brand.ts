import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import type { Settings } from '../lib/settings';

export const C = {
  saffron: '#FEA116',
  saffronDark: '#FA8B00',
  forest: '#08342C',
  forestText: '#1E3A34',
  navy: '#0F172B',
  mint: '#DCECE5',
  border: '#E2E8F0',
  muted: '#64748B',
  body: '#334155',
  inquiry: '#B45309',
  inquiryBg: '#FFF8EE',
};

/** Put the real logo at backend/assets/travelbit-logo.png (same file as /img/travelbit-logo.png on the site). */
const LOGO = path.resolve(__dirname, '../../assets/travelbit-logo.png');

export type Doc = PDFKit.PDFDocument;

export function createDoc(): Doc {
  return new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 60, left: 40, right: 40 }, bufferPages: true });
}

export function toBuffer(doc: Doc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

/** Rupee sign is missing from the standard PDF fonts, so amounts print as "Rs." */
export const rs = (n: number) => 'Rs. ' + new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
export const rs0 = (n: number) => 'Rs. ' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(n);
export const d = (v?: Date | string | null) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—');

export function header(doc: Doc, company: Settings['company'], title: string, subtitle?: string) {
  const w = doc.page.width;
  doc.save().rect(0, 0, w, 6).fill(C.saffron).restore();
  const top = 24;
  if (fs.existsSync(LOGO)) {
    doc.image(LOGO, 40, top, { height: 46 });
  } else {
    // Fallback mark: saffron sun with a forest-green horizon
    doc.save().circle(63, top + 23, 20).fill(C.saffron).restore();
    doc.save().rect(43, top + 28, 40, 4).fill(C.forest).restore();
  }
  doc.fillColor(C.forest).font('Times-Bold').fontSize(22).text('TravelBit', 96, top + 2);
  doc.fillColor(C.muted).font('Helvetica').fontSize(7).text('H O L I D A Y S   P V T .   L T D .', 97, top + 28);
  doc.fillColor(C.saffronDark).font('Helvetica-Bold').fontSize(16).text(title.toUpperCase(), 300, top + 4, { width: w - 340, align: 'right' });
  if (subtitle) doc.fillColor(C.muted).font('Helvetica').fontSize(9).text(subtitle, 300, top + 26, { width: w - 340, align: 'right' });
  doc.moveTo(40, top + 58).lineTo(w - 40, top + 58).strokeColor(C.border).lineWidth(1).stroke();
  doc.y = top + 70;
  doc.x = 40;
}

export function footer(doc: Doc, company: Settings['company']) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const h = doc.page.height;
    const w = doc.page.width;
    const oldBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.save().rect(0, h - 46, w, 46).fill(C.forest).restore();
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(company.name, 40, h - 38, { width: w - 80, lineBreak: false });
    doc
      .fillColor(C.mint)
      .font('Helvetica')
      .fontSize(7)
      .text(
        `${company.address}  |  Toll free ${company.tollFree}  |  WhatsApp ${company.whatsapp}  |  ${company.email}  |  ${company.website.replace(/^https?:\/\//, '')}${company.gstin ? '  |  GSTIN ' + company.gstin : ''}`,
        40,
        h - 26,
        { width: w - 120, lineBreak: true, height: 20 },
      );
    doc.fillColor(C.saffron).fontSize(7).text(`Page ${i + 1} / ${range.count}`, w - 90, h - 38, { width: 50, align: 'right', lineBreak: false });
    doc.page.margins.bottom = oldBottom;
  }
}

export function eyebrow(doc: Doc, text: string, color = C.forest) {
  ensureSpace(doc, 40);
  doc.moveDown(0.6);
  doc.fillColor(color).font('Helvetica-Bold').fontSize(8).text(text.toUpperCase().split('').join(' '), { characterSpacing: 0.5 });
  doc.moveDown(0.3);
}

export function ensureSpace(doc: Doc, needed: number) {
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom - 10) doc.addPage();
}

export function keyValueGrid(doc: Doc, pairs: [string, string | undefined | null][], cols = 2) {
  const w = doc.page.width - 80;
  const colW = w / cols;
  const startY = doc.y;
  let row = 0;
  pairs.forEach(([k, v], i) => {
    const col = i % cols;
    if (col === 0 && i > 0) row++;
    const x = 40 + col * colW;
    const y = startY + row * 28;
    doc.fillColor(C.muted).font('Helvetica').fontSize(7.5).text(k.toUpperCase(), x, y, { width: colW - 10 });
    doc.fillColor(C.navy).font('Helvetica-Bold').fontSize(9.5).text(v || '—', x, y + 10, { width: colW - 10, lineBreak: false, ellipsis: true });
  });
  doc.y = startY + (row + 1) * 28 + 4;
  doc.x = 40;
}

export interface Col {
  label: string;
  width: number;
  align?: 'left' | 'right' | 'center';
}

export function table(doc: Doc, cols: Col[], rows: string[][]) {
  const x0 = 40;
  const drawHead = () => {
    const y = doc.y;
    doc.save().roundedRect(x0, y, doc.page.width - 80, 20, 4).fill(C.forest).restore();
    let x = x0 + 6;
    for (const c of cols) {
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8).text(c.label, x, y + 6, { width: c.width - 12, align: c.align || 'left' });
      x += c.width;
    }
    doc.y = y + 24;
  };
  drawHead();
  rows.forEach((r, ri) => {
    const heights = r.map((cell, i) => doc.font('Helvetica').fontSize(8.5).heightOfString(cell || '', { width: cols[i].width - 12 }));
    const h = Math.max(...heights, 10) + 8;
    if (doc.y + h > doc.page.height - doc.page.margins.bottom - 10) {
      doc.addPage();
      drawHead();
    }
    const y = doc.y;
    if (ri % 2 === 1) doc.save().rect(x0, y - 2, doc.page.width - 80, h).fill('#F8FAFC').restore();
    let x = x0 + 6;
    r.forEach((cell, i) => {
      doc.fillColor(C.body).font('Helvetica').fontSize(8.5).text(cell || '', x, y + 2, { width: cols[i].width - 12, align: cols[i].align || 'left' });
      x += cols[i].width;
    });
    doc.y = y + h;
  });
  doc.x = x0;
  doc.moveDown(0.4);
}

export function totalsBox(doc: Doc, lines: [string, string, boolean?][]) {
  ensureSpace(doc, lines.length * 18 + 20);
  const w = 230;
  const x = doc.page.width - 40 - w;
  let y = doc.y + 4;
  for (const [label, value, strong] of lines) {
    if (strong) {
      doc.save().roundedRect(x, y - 3, w, 22, 6).fill(C.saffron).restore();
      doc.fillColor(C.navy).font('Helvetica-Bold').fontSize(11).text(label, x + 10, y + 3, { width: 120 });
      doc.text(value, x + 110, y + 3, { width: w - 120, align: 'right' });
      y += 26;
    } else {
      doc.fillColor(C.muted).font('Helvetica').fontSize(9).text(label, x + 10, y, { width: 120 });
      doc.fillColor(C.navy).font('Helvetica-Bold').fontSize(9).text(value, x + 110, y, { width: w - 120, align: 'right' });
      y += 16;
    }
  }
  doc.y = y + 6;
  doc.x = 40;
}

export function bullets(doc: Doc, items: string[], color = C.forest) {
  for (const it of items) {
    ensureSpace(doc, 16);
    const y = doc.y;
    doc.save().circle(46, y + 4.5, 2).fill(color).restore();
    doc.fillColor(C.body).font('Helvetica').fontSize(9).text(it, 54, y, { width: doc.page.width - 100 });
    doc.moveDown(0.15);
  }
  doc.x = 40;
}

export function paragraph(doc: Doc, text: string) {
  ensureSpace(doc, 30);
  doc.fillColor(C.body).font('Helvetica').fontSize(9).text(text, 40, doc.y, { width: doc.page.width - 80, lineGap: 1.5 });
  doc.x = 40;
}
