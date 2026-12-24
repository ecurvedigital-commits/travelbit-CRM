/** GST invoice issue, shared by Accounts (POST /api/accounts/invoices) and the invoice automation. */
import { prisma } from '../lib/prisma';
import { badRequest, notFound } from '../lib/http';
import { nextInvoiceNo } from '../lib/codes';
import { num, round2 } from '../lib/money';
import { getSetting } from '../lib/settings';
import { gstSplit } from './pricing';

export async function issueInvoice(bookingId: string, opts: { customerGstin?: string | null; placeOfSupply?: string } = {}) {
  const b = await prisma.booking.findUnique({ where: { id: bookingId }, include: { customer: true, quotation: true, invoices: { where: { isCancelled: false } } } });
  if (!b) throw notFound('Booking');
  if (b.invoices.length) throw badRequest(`Invoice ${b.invoices[0].number} already exists. Cancel it first to re-issue.`);
  const company = await getSetting('company');
  const tax = await getSetting('tax');
  const gstPct = b.quotation ? num(b.quotation.gstPct) : tax.gstPct;
  const tcs = b.quotation ? num(b.quotation.tcsAmount) : 0;
  const taxable = round2((num(b.totalAmount) - tcs) / (1 + gstPct / 100));
  const placeOfSupply = opts.placeOfSupply || b.customer.state || company.stateName;
  const intra = placeOfSupply.trim().toLowerCase() === company.stateName.trim().toLowerCase();
  const split = gstSplit(taxable, gstPct, intra);
  return prisma.$transaction(async (tx) =>
    tx.invoice.create({
      data: {
        number: await nextInvoiceNo(tx),
        bookingId: b.id,
        placeOfSupply,
        customerGstin: opts.customerGstin ?? b.customer.gstin,
        taxableAmount: taxable,
        cgst: split.cgst,
        sgst: split.sgst,
        igst: split.igst,
        tcs,
        total: round2(taxable + split.gst + tcs),
      },
    }),
  );
}
