import { prisma } from '../lib/prisma';
import type { Tx } from '../lib/prisma';
import { bookingBalance } from './pricing';
import { num } from '../lib/money';
import { nextBookingCode } from '../lib/codes';
import { logActivity } from '../lib/audit';

/** Creates a Booking from an Enquiry marked BOOKED if one does not already exist. */
export async function ensureBookingForEnquiry(enquiryId: string, userId?: string | null) {
  const existing = await prisma.booking.findFirst({ where: { enquiryId, deletedAt: null } });
  if (existing) return existing;
  const e = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    include: {
      customer: true,
      destination: true,
      package: true,
      quotations: { where: { deletedAt: null }, orderBy: { version: 'desc' } },
    },
  });
  if (!e || !e.customerId) return null;
  const bestQuote = e.quotations.find((q) => q.status === 'ACCEPTED') ?? e.quotations.find((q) => q.status !== 'REJECTED');
  const quoteInUse = bestQuote ? await prisma.booking.findFirst({ where: { quotationId: bestQuote.id, deletedAt: null }, select: { id: true } }) : null;
  const totalAmount = bestQuote ? num(bestQuote.grandTotal) : num(e.budget);
  const startDate = e.travelDate ?? new Date(Date.now() + 7 * 86_400_000);
  const nights = e.package?.nights ?? 4;
  const endDate = new Date(startDate.getTime() + nights * 86_400_000);
  const paxCount = e.paxCount ?? ((e.adults ?? 0) + (e.children ?? 0) + (e.seniors ?? 0) || 2);
  const title = bestQuote?.title || e.package?.name || e.packageInterest || (e.destination ? `${e.destination.name} trip` : `${e.customer?.name ?? 'Customer'} booking`);
  const booking = await prisma.$transaction(async (tx) => {
    const code = await nextBookingCode(tx);
    const b = await tx.booking.create({
      data: {
        code,
        enquiryId: e.id,
        quotationId: bestQuote && !quoteInUse ? bestQuote.id : null,
        customerId: e.customerId!,
        packageId: e.packageId ?? bestQuote?.packageId ?? null,
        title,
        startDate,
        endDate,
        paxCount,
        totalAmount,
        balanceAmount: totalAmount,
        status: 'CONFIRMED',
        paymentStatus: 'UNPAID',
        consultantId: e.assignedToId ?? userId ?? null,
      },
    });
    await logActivity({ type: 'BOOKING_CREATED', title: `Booking ${b.code} auto-created (${title})`, bookingId: b.id, enquiryId: e.id, customerId: e.customerId, userId: userId ?? null }, tx);
    return b;
  });
  const { emitAutomationEvent } = await import('./automation');
  emitAutomationEvent('BOOKING_CONFIRMED', { entityType: 'Booking', entityId: booking.id, bookingId: booking.id, customerId: booking.customerId, enquiryId: booking.enquiryId, actorUserId: userId ?? null, dedupeKey: booking.id });
  return booking;
}

/** Backfills missing Booking records for any Enquiry already in BOOKED stage. */
export async function syncBookedEnquiries() {
  const missing = await prisma.enquiry.findMany({
    where: { status: 'BOOKED', deletedAt: null, customerId: { not: null }, bookings: { none: { deletedAt: null } } },
    select: { id: true, assignedToId: true },
    take: 50,
  });
  for (const e of missing) await ensureBookingForEnquiry(e.id, e.assignedToId);
}

/** Recomputes paid / refunded / balance / payment status and the customer's lifetime value. */
export async function recalcBooking(bookingId: string, client: Tx | typeof prisma = prisma) {
  const b = await client.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { payments: true, refunds: true } });
  const m = bookingBalance(
    num(b.totalAmount),
    b.payments.map((p) => ({ amount: num(p.amount), isVoid: p.isVoid })),
    b.refunds.map((r) => ({ amount: num(r.amount), status: r.status })),
  );
  const updated = await client.booking.update({
    where: { id: bookingId },
    data: {
      paidAmount: m.paid,
      refundedAmount: m.refunded,
      balanceAmount: b.status === 'CANCELLED' || b.status === 'REFUNDED' ? 0 : m.balance,
      paymentStatus: m.paymentStatus,
      status: m.paymentStatus === 'REFUNDED' && b.status === 'CANCELLED' ? 'REFUNDED' : undefined,
    },
  });
  await recalcLifetimeValue(b.customerId, client);
  return updated;
}

export async function recalcLifetimeValue(customerId: string, client: Tx | typeof prisma = prisma) {
  const agg = await client.payment.aggregate({ where: { isVoid: false, booking: { customerId } }, _sum: { amount: true } });
  const ref = await client.refund.aggregate({ where: { status: 'PROCESSED', booking: { customerId } }, _sum: { amount: true } });
  const ltv = num(agg._sum.amount) - num(ref._sum.amount);
  const bookings = await client.booking.count({ where: { customerId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, deletedAt: null } });
  const c = await client.customer.findUnique({ where: { id: customerId }, select: { tags: true } });
  const tags = new Set(c?.tags ?? []);
  if (bookings > 1) tags.add('Repeat');
  await client.customer.update({ where: { id: customerId }, data: { lifetimeValue: Math.max(0, ltv), tags: [...tags] } });
}

export const BOOKING_FLOW: Record<string, string[]> = {
  CONFIRMED: ['VOUCHERED', 'ON_TRIP', 'COMPLETED', 'CANCELLED'],
  VOUCHERED: ['CONFIRMED', 'ON_TRIP', 'COMPLETED', 'CANCELLED'],
  ON_TRIP: ['VOUCHERED', 'CONFIRMED', 'COMPLETED'],
  COMPLETED: ['ON_TRIP', 'VOUCHERED', 'CONFIRMED'],
  CANCELLED: ['REFUNDED'],
  REFUNDED: [],
};
