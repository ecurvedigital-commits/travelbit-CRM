/** Record a customer payment (Accounts screen, and an approved AI payment suggestion). */
import type { PaymentMode } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { badRequest, notFound } from '../lib/http';
import { nextReceiptNo } from '../lib/codes';
import { logActivity, notify } from '../lib/audit';
import { num } from '../lib/money';
import { recalcBooking } from './booking.service';
import { emitAutomationEvent } from './automation';

export interface PaymentInput {
  bookingId: string;
  amount: number;
  mode: PaymentMode;
  reference?: string | null;
  paidAt?: Date;
  notes?: string | null;
}

/** `rejectDuplicateReference`: refuse a UTR already recorded on the booking (used for AI suggestions). */
export async function recordPayment(input: PaymentInput, userId: string, opts: { rejectDuplicateReference?: boolean } = {}) {
  const b = await prisma.booking.findFirst({ where: { id: input.bookingId, deletedAt: null } });
  if (!b) throw notFound('Booking');
  if (['CANCELLED', 'REFUNDED'].includes(b.status)) throw badRequest('Cannot record a payment on a cancelled booking');
  if (input.mode !== 'CASH' && !input.reference) throw badRequest('Reference / UTR is required for non-cash payments');
  if (input.amount > num(b.balanceAmount) + 1) throw badRequest(`Amount exceeds the balance of ₹${num(b.balanceAmount).toLocaleString('en-IN')}`);
  if (opts.rejectDuplicateReference && input.reference) {
    const dup = await prisma.payment.findFirst({ where: { bookingId: b.id, reference: input.reference, isVoid: false }, select: { receiptNo: true } });
    if (dup) throw badRequest(`A payment with reference ${input.reference} is already recorded (receipt ${dup.receiptNo})`);
  }
  const p = await prisma.$transaction(async (tx) => {
    const receiptNo = await nextReceiptNo(tx);
    const pay = await tx.payment.create({ data: { bookingId: b.id, amount: input.amount, mode: input.mode, reference: input.reference ?? null, paidAt: input.paidAt ?? new Date(), notes: input.notes ?? null, receiptNo, receivedById: userId } });
    await recalcBooking(b.id, tx);
    return pay;
  });
  await logActivity({ type: 'PAYMENT', title: `Payment received ₹${input.amount.toLocaleString('en-IN')} (${input.mode.replace('_', ' ')})`, bookingId: b.id, customerId: b.customerId, userId });
  if (b.consultantId && b.consultantId !== userId) await notify(b.consultantId, { type: 'PAYMENT', title: `₹${input.amount.toLocaleString('en-IN')} received on ${b.code}`, link: `/bookings/${b.id}` });
  const after = await prisma.booking.findUnique({ where: { id: b.id }, select: { paymentStatus: true } });
  emitAutomationEvent('PAYMENT_RECEIVED', { entityType: 'Payment', entityId: p.id, paymentId: p.id, bookingId: b.id, customerId: b.customerId, actorUserId: userId, dedupeKey: p.id, facts: { paymentStatus: after?.paymentStatus, amount: input.amount } });
  return p;
}
