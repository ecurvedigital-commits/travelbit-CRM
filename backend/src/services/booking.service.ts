import { prisma } from '../lib/prisma';
import type { Tx } from '../lib/prisma';
import { bookingBalance } from './pricing';
import { num } from '../lib/money';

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
  CONFIRMED: ['VOUCHERED', 'ON_TRIP', 'CANCELLED'],
  VOUCHERED: ['ON_TRIP', 'CONFIRMED', 'CANCELLED'],
  ON_TRIP: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: ['REFUNDED'],
  REFUNDED: [],
};
