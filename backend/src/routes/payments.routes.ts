import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound, paging } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { assertBookingAccess } from '../services/scope';
import { nextInvoiceNo, nextReceiptNo } from '../lib/codes';
import { audit, logActivity, notify } from '../lib/audit';
import { num, round2, serialize } from '../lib/money';
import { sendExport } from '../lib/export';
import { recalcBooking } from '../services/booking.service';
import { gstSplit } from '../services/pricing';
import { getSetting } from '../lib/settings';
import { invoicePdf, receiptPdf } from '../pdf/documents';
import { createPaymentLink } from '../integrations/razorpay';
import { renderTemplate, sendWhatsAppToCustomer } from '../services/messaging.service';
import { env } from '../config/env';

const r = Router();
const MODE = z.enum(['UPI', 'BANK_TRANSFER', 'CARD', 'CASH', 'PAYMENT_GATEWAY', 'CHEQUE']);
const dayStart = (s: string) => new Date(new Date(s).setHours(0, 0, 0, 0));
const dayEnd = (s: string) => new Date(new Date(s).setHours(23, 59, 59, 999));

const pdfOut = (res: import('express').Response, pdf: { buffer: Buffer; filename: string }) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
  res.send(pdf.buffer);
};

// ── Payments ──
r.get(
  '/payments',
  requirePermission('payment.read'),
  ah(async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const where: Prisma.PaymentWhereInput = {};
    if (q.from || q.to) where.paidAt = { ...(q.from ? { gte: dayStart(q.from) } : {}), ...(q.to ? { lte: dayEnd(q.to) } : {}) };
    if (q.mode) where.mode = q.mode as never;
    if (q.includeVoid !== 'true') where.isVoid = false;
    if (req.user!.role === 'CONSULTANT') where.booking = { OR: [{ consultantId: req.user!.id }, { enquiry: { assignedToId: req.user!.id } }] };
    const include = { booking: { select: { id: true, code: true, title: true, customer: { select: { name: true } } } }, receivedBy: { select: { name: true } } };
    if (q.format) {
      const rows = await prisma.payment.findMany({ where, include, orderBy: { paidAt: 'desc' }, take: 50_000 });
      await audit(req, 'EXPORT', 'Payment', null, { count: rows.length });
      return sendExport(res, q.format, 'collections', rows, [
        { header: 'Receipt', value: (p) => p.receiptNo },
        { header: 'Date', value: (p) => p.paidAt },
        { header: 'Booking', value: (p) => p.booking.code },
        { header: 'Customer', value: (p) => p.booking.customer.name },
        { header: 'Amount', value: (p) => num(p.amount) },
        { header: 'Mode', value: (p) => p.mode },
        { header: 'Reference / UTR', value: (p) => p.reference },
        { header: 'Received by', value: (p) => p.receivedBy?.name },
        { header: 'Void', value: (p) => (p.isVoid ? 'Yes' : '') },
      ]);
    }
    const { skip, take, page, pageSize } = paging(req.query);
    const [items, total, sum, byMode] = await Promise.all([
      prisma.payment.findMany({ where, include, orderBy: { paidAt: 'desc' }, skip, take }),
      prisma.payment.count({ where }),
      prisma.payment.aggregate({ where: { ...where, isVoid: false }, _sum: { amount: true } }),
      prisma.payment.groupBy({ by: ['mode'], where: { ...where, isVoid: false }, _sum: { amount: true } }),
    ]);
    res.json(serialize({ items, total, page, pageSize, totalAmount: num(sum._sum.amount), byMode: byMode.map((m) => ({ mode: m.mode, amount: num(m._sum.amount) })) }));
  }),
);

const paymentSchema = z.object({
  bookingId: z.string(),
  amount: z.coerce.number().positive().max(100_000_000),
  mode: MODE,
  reference: z.string().max(100).optional().nullable(),
  paidAt: z.coerce.date().default(() => new Date()),
  notes: z.string().max(1000).optional().nullable(),
});

r.post(
  '/payments',
  requirePermission('payment.manage'),
  validate(paymentSchema),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.body.bookingId);
    if (['CANCELLED', 'REFUNDED'].includes(b.status)) throw badRequest('Cannot record a payment on a cancelled booking');
    if (req.body.mode !== 'CASH' && !req.body.reference) throw badRequest('Reference / UTR is required for non-cash payments');
    if (req.body.amount > num(b.balanceAmount) + 1) throw badRequest(`Amount exceeds the balance of ₹${num(b.balanceAmount).toLocaleString('en-IN')}`);
    const p = await prisma.$transaction(async (tx) => {
      const receiptNo = await nextReceiptNo(tx);
      const pay = await tx.payment.create({ data: { ...req.body, receiptNo, receivedById: req.user!.id } });
      await recalcBooking(b.id, tx);
      return pay;
    });
    await audit(req, 'PAYMENT_RECORDED', 'Payment', p.id, { bookingId: b.id, amount: req.body.amount, mode: req.body.mode });
    await logActivity({ type: 'PAYMENT', title: `Payment received ₹${req.body.amount.toLocaleString('en-IN')} (${req.body.mode.replace('_', ' ')})`, bookingId: b.id, customerId: b.customerId, userId: req.user!.id });
    if (b.consultantId && b.consultantId !== req.user!.id) await notify(b.consultantId, { type: 'PAYMENT', title: `₹${req.body.amount.toLocaleString('en-IN')} received on ${b.code}`, link: `/bookings/${b.id}` });
    res.status(201).json(serialize(p));
  }),
);

r.patch(
  '/payments/:id',
  requirePermission('payment.manage'),
  validate(paymentSchema.omit({ bookingId: true }).partial().extend({ reason: z.string().min(3).max(500) })),
  ah(async (req, res) => {
    const before = await prisma.payment.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('Payment');
    if (before.isVoid) throw badRequest('Voided payments cannot be edited');
    const { reason, ...data } = req.body;
    const p = await prisma.payment.update({ where: { id: before.id }, data });
    await recalcBooking(before.bookingId);
    await audit(req, 'PAYMENT_EDITED', 'Payment', p.id, { reason, before: serialize(before), after: serialize(data) });
    res.json(serialize(p));
  }),
);

r.post(
  '/payments/:id/void',
  requirePermission('payment.manage'),
  validate(z.object({ reason: z.string().min(3).max(500) })),
  ah(async (req, res) => {
    const p = await prisma.payment.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('Payment');
    if (p.isVoid) throw badRequest('This payment is already void');
    await prisma.payment.update({ where: { id: p.id }, data: { isVoid: true, voidReason: req.body.reason } });
    await recalcBooking(p.bookingId);
    await audit(req, 'PAYMENT_VOIDED', 'Payment', p.id, { amount: num(p.amount), reason: req.body.reason });
    await logActivity({ type: 'PAYMENT', title: `Payment ${p.receiptNo} voided – ${req.body.reason}`, bookingId: p.bookingId, userId: req.user!.id });
    res.json({ ok: true });
  }),
);

r.get(
  '/payments/:id/receipt.pdf',
  requirePermission('payment.read'),
  ah(async (req, res) => {
    const p = await prisma.payment.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('Payment');
    await assertBookingAccess(req, p.bookingId);
    pdfOut(res, await receiptPdf(p.id));
  }),
);

// ── Payment links (Razorpay) ──
r.post(
  '/payment-links',
  requirePermission('payment.manage', 'booking.manage'),
  validate(z.object({ bookingId: z.string(), amount: z.coerce.number().positive(), sendWhatsApp: z.boolean().default(true) })),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.body.bookingId);
    const full = await prisma.booking.findUniqueOrThrow({ where: { id: b.id }, include: { customer: true } });
    if (req.body.amount > num(b.balanceAmount) + 1) throw badRequest('Amount exceeds the balance');
    const link = await createPaymentLink({
      amount: req.body.amount,
      description: `${b.code} – ${b.title}`,
      referenceId: `${b.code}-${Date.now().toString(36)}`,
      customer: { name: full.customer.name, contact: full.customer.phone, email: full.customer.email },
      callbackUrl: `${env.APP_URL}/payment-complete`,
    });
    const row = await prisma.paymentLink.create({ data: { bookingId: b.id, provider: 'razorpay', amount: req.body.amount, providerLinkId: link.id, shortUrl: link.shortUrl } });
    let message: unknown = null;
    if (req.body.sendWhatsApp) {
      const tpl = await prisma.messageTemplate.findUnique({ where: { key: 'payment_link' } });
      const text = renderTemplate(tpl?.body || 'Namaste {{customerName}}, please pay {{amount}} for {{tour}} ({{bookingCode}}) here: {{link}}', {
        customerName: full.customer.name.split(' ')[0],
        amount: `₹${req.body.amount.toLocaleString('en-IN')}`,
        tour: b.title,
        bookingCode: b.code,
        link: link.shortUrl,
      });
      message = await sendWhatsAppToCustomer(full.customer, text, { userId: req.user!.id, templateName: 'payment_link' });
    }
    await logActivity({ type: 'PAYMENT_LINK', title: `Payment link created for ₹${req.body.amount.toLocaleString('en-IN')}`, bookingId: b.id, userId: req.user!.id });
    res.status(201).json({ link: serialize(row), message });
  }),
);

// ── Refunds ──
r.get(
  '/refunds',
  requirePermission('refund.manage', 'payment.read'),
  ah(async (req, res) => {
    const where: Prisma.RefundWhereInput = req.query.status ? { status: String(req.query.status) as never } : {};
    // Same record-level scope as the payments list: consultants only see their own bookings.
    if (req.user!.role === 'CONSULTANT') where.booking = { OR: [{ consultantId: req.user!.id }, { enquiry: { assignedToId: req.user!.id } }] };
    const items = await prisma.refund.findMany({
      where,
      include: { booking: { select: { id: true, code: true, title: true, customer: { select: { name: true } } } }, processedBy: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    res.json(serialize(items));
  }),
);

r.post(
  '/refunds/:id/process',
  requirePermission('refund.manage'),
  validate(z.object({ status: z.enum(['PROCESSED', 'REJECTED']), mode: MODE.optional(), reference: z.string().max(100).optional(), amount: z.coerce.number().positive().optional() })),
  ah(async (req, res) => {
    const rf = await prisma.refund.findUnique({ where: { id: req.params.id } });
    if (!rf) throw notFound('Refund');
    if (rf.status !== 'PENDING') throw badRequest('Refund already handled');
    if (req.body.status === 'PROCESSED' && !req.body.reference) throw badRequest('Reference / UTR is required');
    await prisma.refund.update({
      where: { id: rf.id },
      data: { status: req.body.status, mode: req.body.mode, reference: req.body.reference, amount: req.body.amount ?? rf.amount, processedAt: new Date(), processedById: req.user!.id },
    });
    await recalcBooking(rf.bookingId);
    await audit(req, `REFUND_${req.body.status}`, 'Refund', rf.id, { amount: req.body.amount ?? num(rf.amount) });
    await logActivity({ type: 'REFUND', title: `Refund ${req.body.status.toLowerCase()} – ₹${(req.body.amount ?? num(rf.amount)).toLocaleString('en-IN')}`, bookingId: rf.bookingId, userId: req.user!.id });
    res.json({ ok: true });
  }),
);

// ── GST invoices ──
r.post(
  '/invoices',
  requirePermission('invoice.manage'),
  validate(z.object({ bookingId: z.string(), customerGstin: z.string().max(20).optional().nullable(), placeOfSupply: z.string().max(60).optional() })),
  ah(async (req, res) => {
    const b = await prisma.booking.findUnique({ where: { id: req.body.bookingId }, include: { customer: true, quotation: true, invoices: { where: { isCancelled: false } } } });
    if (!b) throw notFound('Booking');
    if (b.invoices.length) throw badRequest(`Invoice ${b.invoices[0].number} already exists. Cancel it first to re-issue.`);
    const company = await getSetting('company');
    const tax = await getSetting('tax');
    const gstPct = b.quotation ? num(b.quotation.gstPct) : tax.gstPct;
    const tcs = b.quotation ? num(b.quotation.tcsAmount) : 0;
    const taxable = round2((num(b.totalAmount) - tcs) / (1 + gstPct / 100));
    const placeOfSupply = req.body.placeOfSupply || b.customer.state || company.stateName;
    const intra = placeOfSupply.trim().toLowerCase() === company.stateName.trim().toLowerCase();
    const split = gstSplit(taxable, gstPct, intra);
    const inv = await prisma.$transaction(async (tx) =>
      tx.invoice.create({
        data: {
          number: await nextInvoiceNo(tx),
          bookingId: b.id,
          placeOfSupply,
          customerGstin: req.body.customerGstin ?? b.customer.gstin,
          taxableAmount: taxable,
          cgst: split.cgst,
          sgst: split.sgst,
          igst: split.igst,
          tcs,
          total: round2(taxable + split.gst + tcs),
        },
      }),
    );
    await audit(req, 'INVOICE_ISSUED', 'Invoice', inv.id, { number: inv.number, bookingId: b.id });
    await logActivity({ type: 'INVOICE', title: `GST invoice ${inv.number} issued`, bookingId: b.id, userId: req.user!.id });
    res.status(201).json(serialize(inv));
  }),
);

r.post(
  '/invoices/:id/cancel',
  requirePermission('invoice.manage'),
  validate(z.object({ reason: z.string().min(3).max(500) })),
  ah(async (req, res) => {
    const existing = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Invoice');
    if (existing.isCancelled) throw badRequest('This invoice is already cancelled');
    const inv = await prisma.invoice.update({ where: { id: existing.id }, data: { isCancelled: true } });
    await audit(req, 'INVOICE_CANCELLED', 'Invoice', inv.id, { reason: req.body.reason });
    res.json({ ok: true });
  }),
);

r.get(
  '/invoices/:id/pdf',
  requirePermission('payment.read', 'invoice.manage'),
  ah(async (req, res) => {
    const inv = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!inv) throw notFound('Invoice');
    await assertBookingAccess(req, inv.bookingId);
    pdfOut(res, await invoicePdf(inv.id));
  }),
);

// ── Supplier payables ──
r.get(
  '/payables',
  requirePermission('payable.manage', 'supplier.read'),
  ah(async (req, res) => {
    const where: Prisma.SupplierPayableWhereInput = req.query.status ? { status: { in: String(req.query.status).split(',') as never } } : { status: { in: ['OPEN', 'PARTIALLY_PAID'] } };
    if (req.query.supplierId) where.supplierId = String(req.query.supplierId);
    const items = await prisma.supplierPayable.findMany({
      where,
      include: { supplier: { select: { id: true, name: true, type: true } }, booking: { select: { id: true, code: true, title: true, startDate: true } }, bookingService: { select: { description: true, type: true } } },
      orderBy: [{ dueDate: 'asc' }],
      take: 1000,
    });
    const outstanding = items.reduce((s, p) => s + num(p.amount) - num(p.paidAmount), 0);
    res.json(serialize({ items, outstanding: round2(outstanding) }));
  }),
);

r.post(
  '/payables/:id/pay',
  requirePermission('payable.manage'),
  validate(z.object({ amount: z.coerce.number().positive(), reference: z.string().min(1).max(100), paidAt: z.coerce.date().default(() => new Date()) })),
  ah(async (req, res) => {
    const p = await prisma.supplierPayable.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('Payable');
    const paid = round2(num(p.paidAmount) + req.body.amount);
    if (paid > num(p.amount) + 0.5) throw badRequest('Payment exceeds the amount due');
    await prisma.supplierPayable.update({
      where: { id: p.id },
      data: { paidAmount: paid, status: paid >= num(p.amount) ? 'PAID' : 'PARTIALLY_PAID', reference: req.body.reference, paidAt: req.body.paidAt },
    });
    await audit(req, 'SUPPLIER_PAID', 'SupplierPayable', p.id, { amount: req.body.amount, reference: req.body.reference });
    res.json({ ok: true });
  }),
);

export default r;
