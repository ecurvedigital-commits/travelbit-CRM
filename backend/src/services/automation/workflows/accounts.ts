/**
 * Phase 3 – accounts: payment receipts, balance reminders, GST invoice on full payment
 * (automatic or via Accounts approval), refund notices and supplier payable alerts.
 * All customer messages here are TRANSACTIONAL.
 */
import type { AutomationApproval } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { getSetting } from '../../../lib/settings';
import { num } from '../../../lib/money';
import { invoicePdf, receiptPdf } from '../../../pdf/documents';
import { issueInvoice } from '../../invoice.service';
import { sendEmailToCustomer } from '../../messaging.service';
import { createApproval, registerApprovalHandler } from '../approvals';
import { registerAction, registerWorkflow } from '../registry';
import { processEvent } from '../rulesEngine';
import { resolveChannels, sendForCtx } from '../actions';
import { registerDailyScan } from '../daily';
import { automationActivity } from '../staff';
import { addDaysToKey, dateKey, dbDateKey } from '../time';
import { approveRuleJob } from './operations';
import type { ActionOutcome } from '../types';

const LIVE = ['CONFIRMED', 'VOUCHERED', 'ON_TRIP'] as const;
const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const prettyDate = (key: string) => new Date(`${key}T00:00:00.000Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });

registerWorkflow('paymentReceipt', async (_p, ctx) => {
  const a = await getSetting('automation');
  if (!a.payments.autoReceipt) return { status: 'SKIPPED', summary: 'Automatic receipts are off (Settings → Automations → Payments)' };
  if (!ctx.paymentId) return { status: 'SKIPPED', summary: 'No payment' };
  const pay = await prisma.payment.findUnique({ where: { id: ctx.paymentId }, select: { isVoid: true } });
  if (!pay || pay.isVoid) return { status: 'SKIPPED', summary: 'Payment was voided' };
  return sendForCtx(ctx, { template: 'payment_receipt', channels: resolveChannels(['WHATSAPP', 'EMAIL'], ctx.facts.originChannel), category: 'TRANSACTIONAL', pdf: () => receiptPdf(ctx.paymentId!) });
});

registerWorkflow('refundNotice', async (_p, ctx) => {
  const a = await getSetting('automation');
  if (!a.payments.autoRefundNotification) return { status: 'SKIPPED', summary: 'Refund notifications are off (Settings → Automations → Payments)' };
  if (!ctx.refundId) return { status: 'SKIPPED', summary: 'No refund' };
  return sendForCtx(ctx, { template: 'refund_processed', channels: resolveChannels(['WHATSAPP', 'EMAIL'], ctx.facts.originChannel), category: 'TRANSACTIONAL' });
});

/** Issue the invoice and email it to the customer (email only: GST invoices are documents of record). */
async function issueAndSend(bookingId: string, dryRun: boolean): Promise<ActionOutcome> {
  const b = await prisma.booking.findUnique({ where: { id: bookingId }, include: { customer: true, invoices: { where: { isCancelled: false } } } });
  if (!b) return { status: 'SKIPPED', summary: 'Booking not found' };
  if (b.invoices.length) return { status: 'SKIPPED', summary: `Invoice ${b.invoices[0].number} already issued` };
  if (b.paymentStatus !== 'FULLY_PAID') return { status: 'SKIPPED', summary: 'Booking is not fully paid' };
  if (dryRun) return { status: 'DRY_RUN', summary: `Dry run: would issue the GST invoice for ${b.code} and email it` };
  const inv = await issueInvoice(b.id);
  await automationActivity({ title: `GST invoice ${inv.number} issued automatically (fully paid)`, bookingId: b.id, customerId: b.customerId });
  if (!b.customer.email) return { status: 'DONE', summary: `Invoice ${inv.number} issued – customer has no email, share it manually` };
  const pdf = await invoicePdf(inv.id);
  const r = await sendEmailToCustomer(b.customer, `GST invoice ${inv.number} – ${b.code}`, `Dear ${b.customer.name.split(' ')[0]},\n\nThank you for travelling with us. Please find attached GST invoice ${inv.number} for booking ${b.code} (${b.title}), total ${rupees(num(inv.total))}.\n\nWarm regards,\nAccounts team`, { templateName: 'gst_invoice', attachments: [{ filename: pdf.filename, content: pdf.buffer }], meta: { automation: true, rule: 'accounts.invoice' } });
  return r.sent ? { status: 'DONE', summary: `Invoice ${inv.number} issued and emailed` } : { status: 'DONE', summary: `Invoice ${inv.number} issued; email not sent – ${r.reason}` };
}

registerAction('ISSUE_INVOICE', async (_p, ctx) => {
  if (!ctx.bookingId) return { status: 'SKIPPED', summary: 'No booking' };
  const a = await getSetting('automation');
  const b = await prisma.booking.findUnique({ where: { id: ctx.bookingId }, select: { code: true, paymentStatus: true, invoices: { where: { isCancelled: false }, select: { number: true } } } });
  if (!b) return { status: 'SKIPPED', summary: 'Booking not found' };
  if (b.invoices.length) return { status: 'SKIPPED', summary: `Invoice ${b.invoices[0].number} already issued` };
  if (a.payments.autoInvoiceOnFullPayment || ctx.rule?.requireApproval) return issueAndSend(ctx.bookingId, ctx.dryRun);
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: `Dry run: would ask Accounts to approve the GST invoice for ${b.code}` };
  const ap = await createApproval({ kind: 'INVOICE_ISSUE', entityType: 'Booking', entityId: ctx.bookingId, title: `Issue GST invoice for ${b.code} (fully paid)`, payload: { bookingId: ctx.bookingId, sourceKey: `invoice:${ctx.bookingId}` } });
  return { status: 'DONE', summary: `GST invoice for ${b.code} waiting for Accounts approval`, details: { approvalId: ap.id } };
});

registerApprovalHandler('INVOICE_ISSUE', async (ap: AutomationApproval, reviewerId, edits) => {
  const p = ap.payload as { ruleId?: string; bookingId?: string };
  if (p.ruleId) return approveRuleJob(ap, reviewerId, edits);
  if (!p.bookingId) return { summary: 'Approved' };
  const out = await issueAndSend(p.bookingId, false);
  if (out.status !== 'DONE') throw new Error(out.summary);
  return { summary: out.summary };
});

// ───────────── scanners ─────────────

/** Balance reminders: N days before balanceDueDate (default: 15 days before travel). */
export async function scanPaymentsDue(now = new Date()) {
  const a = await getSetting('automation');
  const today = dateKey(now, a.officeHours.timezone);
  const days = [...new Set(a.payments.reminderDaysBefore)].filter((d) => d >= 0);
  if (!days.length) return 'no reminder days configured';
  const horizon = new Date(`${addDaysToKey(today, Math.max(...days) + 16)}T00:00:00.000Z`);
  const rows = await prisma.booking.findMany({
    where: { deletedAt: null, status: { in: [...LIVE] }, paymentStatus: { in: ['UNPAID', 'PARTIALLY_PAID'] }, balanceAmount: { gt: 0 }, OR: [{ balanceDueDate: { lte: horizon, gte: new Date(`${today}T00:00:00.000Z`) } }, { balanceDueDate: null, startDate: { lte: horizon, gte: new Date(`${today}T00:00:00.000Z`) } }] },
    select: { id: true, customerId: true, enquiryId: true, balanceDueDate: true, startDate: true, balanceAmount: true },
    take: 1000,
  });
  let n = 0;
  for (const b of rows) {
    const due = b.balanceDueDate ? dbDateKey(b.balanceDueDate) : addDaysToKey(dbDateKey(b.startDate), -15);
    for (const d of days) {
      if (addDaysToKey(due, -d) !== today) continue;
      await processEvent('PAYMENT_DUE', { entityType: 'Booking', entityId: b.id, bookingId: b.id, customerId: b.customerId, enquiryId: b.enquiryId, dedupeKey: `${b.id}:${due}:d${d}`, facts: { dueDate: prettyDate(due), daysBefore: d, balance: num(b.balanceAmount) } });
      n++;
    }
  }
  return `${n} reminder(s) due`;
}

/** Supplier payables due in N days → Accounts alert. */
export async function scanPayablesDue(now = new Date()) {
  const a = await getSetting('automation');
  const target = addDaysToKey(dateKey(now, a.officeHours.timezone), Math.max(0, a.payments.payableAlertDaysBefore));
  const rows = await prisma.supplierPayable.findMany({ where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] }, dueDate: new Date(`${target}T00:00:00.000Z`) }, include: { supplier: { select: { name: true } }, bookingService: { select: { description: true } }, booking: { select: { customerId: true } } }, take: 1000 });
  for (const p of rows) {
    await processEvent('PAYABLE_DUE', {
      entityType: 'SupplierPayable',
      entityId: p.id,
      payableId: p.id,
      bookingId: p.bookingId,
      customerId: p.booking?.customerId,
      dedupeKey: `${p.id}:${target}`,
      facts: { supplierName: p.supplier.name, outstanding: rupees(num(p.amount) - num(p.paidAmount)), dueDate: prettyDate(target), serviceDescription: p.bookingService?.description ?? '' },
    });
  }
  return `${rows.length} payable(s) due ${target}`;
}

registerDailyScan({ name: 'payments_due', time: '10:30', run: () => scanPaymentsDue() });
registerDailyScan({ name: 'payables_due', time: '09:45', run: () => scanPayablesDue() });
