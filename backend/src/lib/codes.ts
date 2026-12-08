import type { Tx } from './prisma';
import { prisma } from './prisma';
import { getSetting } from './settings';

async function next(key: string, client: Tx | typeof prisma = prisma): Promise<number> {
  const row = await client.counter.upsert({
    where: { key },
    create: { key, value: 1 },
    update: { value: { increment: 1 } },
  });
  return row.value;
}

const pad = (n: number, width = 6) => String(n).padStart(width, '0');

export async function nextEnquiryCode(client?: Tx) {
  const { enquiryPrefix } = await getSetting('codes');
  return `${enquiryPrefix}${pad(await next('enquiry', client))}`;
}

export async function nextBookingCode(client?: Tx) {
  const { bookingPrefix } = await getSetting('codes');
  return `${bookingPrefix}${pad(await next('booking', client))}`;
}

export async function nextQuotationCode(client?: Tx) {
  const { quotationPrefix } = await getSetting('codes');
  return `${quotationPrefix}${pad(await next('quotation', client))}`;
}

export async function nextReceiptNo(client?: Tx) {
  const { receiptPrefix } = await getSetting('codes');
  return `${receiptPrefix}${pad(await next('receipt', client))}`;
}

/** Indian financial year, e.g. 2026-27 for any date between 1 Apr 2026 and 31 Mar 2027. */
export function financialYear(d = new Date()): string {
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

/** GST invoice numbers restart every financial year: TB/2026-27/0001 (max 16 chars per GST rules). */
export async function nextInvoiceNo(client?: Tx, d = new Date()) {
  const { invoicePrefix } = await getSetting('codes');
  const fy = financialYear(d);
  return `${invoicePrefix}/${fy}/${pad(await next(`invoice:${fy}`, client), 4)}`;
}
