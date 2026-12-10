import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { enquiryScope, bookingScope } from '../services/scope';
import { num, round2, serialize } from '../lib/money';
import { getSetting } from '../lib/settings';
import { dateRange, lakhs, pct, responseStats } from '../services/reportMath';

const r = Router();
r.use(requirePermission('dashboard.read'));

r.get(
  '/',
  ah(async (req, res) => {
    const { start, end } = dateRange(req.query.from as string, req.query.to as string, 30);
    const isConsultant = req.user!.role === 'CONSULTANT';
    const canEnq = req.user!.permissions.has('enquiry.read.all') || req.user!.permissions.has('enquiry.read.own');
    const eScope: Prisma.EnquiryWhereInput = canEnq ? { AND: [enquiryScope(req), { isStub: false }] } : { id: '__none__' };
    const bScope: Prisma.BookingWhereInput = req.user!.permissions.has('booking.read') ? bookingScope(req) : { id: '__none__' };
    const inRange = { gte: start, lte: end };
    const { firstResponseSlaMinutes } = await getSetting('sales');
    const today0 = new Date(new Date().setHours(0, 0, 0, 0));
    const today1 = new Date(new Date().setHours(23, 59, 59, 999));
    const week = new Date(today0.getTime() + 7 * 86_400_000);

    const [
      newEnquiries,
      bookedFromRange,
      quotationsCount,
      bookingsAgg,
      bookedEnquiriesAgg,
      payAgg,
      refundAgg,
      outstandingAgg,
      responseRows,
      byDestinationRaw,
      bySourceRaw,
      revenueByCategoryRaw,
      liveFeed,
      followToday,
      followOverdue,
      overdueEnquiries,
      upcomingDepartures,
      onTrip,
      pendingPasses,
      seasons,
      reachedContacted,
      reachedQuote,
      reachedNegotiation,
    ] = await Promise.all([
      prisma.enquiry.count({ where: { AND: [eScope, { createdAt: inRange }] } }),
      prisma.enquiry.count({ where: { AND: [eScope, { createdAt: inRange, status: 'BOOKED' }] } }),
      prisma.quotation.count({
        where: {
          deletedAt: null,
          enquiry: eScope,
          OR: [{ sentAt: inRange }, { status: { in: ['SENT', 'VIEWED', 'ACCEPTED'] }, updatedAt: inRange }],
        },
      }),
      prisma.booking.aggregate({ where: { AND: [bScope, { createdAt: inRange, status: { notIn: ['CANCELLED', 'REFUNDED'] } }] }, _sum: { totalAmount: true }, _count: true }),
      prisma.enquiry.aggregate({
        where: { AND: [eScope, { status: 'BOOKED', bookings: { none: {} }, OR: [{ createdAt: inRange }, { updatedAt: inRange }] }] },
        _sum: { budget: true },
        _count: true,
      }),
      prisma.payment.aggregate({ where: { paidAt: inRange, isVoid: false, booking: bScope }, _sum: { amount: true } }),
      prisma.refund.aggregate({ where: { processedAt: inRange, status: 'PROCESSED', booking: bScope }, _sum: { amount: true } }),
      prisma.booking.aggregate({ where: { AND: [bScope, { status: { notIn: ['CANCELLED', 'REFUNDED'] }, balanceAmount: { gt: 0 } }] }, _sum: { balanceAmount: true }, _count: true }),
      prisma.enquiry.findMany({ where: { AND: [eScope, { createdAt: inRange }] }, select: { createdAt: true, firstResponseAt: true } }),
      prisma.enquiry.groupBy({ by: ['destinationId'], where: { AND: [eScope, { createdAt: inRange }] }, _count: true }),
      prisma.enquiry.groupBy({ by: ['source'], where: { AND: [eScope, { createdAt: inRange }] }, _count: true }),
      prisma.booking.findMany({ where: { AND: [bScope, { createdAt: inRange, status: { notIn: ['CANCELLED', 'REFUNDED'] } }] }, select: { totalAmount: true, package: { select: { category: { select: { name: true } } } } } }),
      prisma.enquiry.findMany({
        where: { AND: [eScope, { source: { in: ['WEBSITE_FORM', 'GOOGLE_ADS', 'INSTAGRAM', 'FACEBOOK', 'WHATSAPP_CLICK'] } }] },
        select: { id: true, code: true, createdAt: true, formName: true, packageInterest: true, status: true, source: true, customer: { select: { name: true } }, destination: { select: { name: true } }, assignedTo: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      prisma.followUp.findMany({
        where: { status: 'PENDING', dueAt: { gte: today0, lte: today1 }, ...(isConsultant || !req.user!.permissions.has('enquiry.read.all') ? { assignedToId: req.user!.id } : {}) },
        include: { enquiry: { select: { id: true, code: true, customer: { select: { name: true, phone: true } } } }, assignedTo: { select: { name: true } } },
        orderBy: { dueAt: 'asc' },
        take: 15,
      }),
      prisma.followUp.count({ where: { status: 'PENDING', dueAt: { lt: today0 }, ...(isConsultant || !req.user!.permissions.has('enquiry.read.all') ? { assignedToId: req.user!.id } : {}) } }),
      prisma.enquiry.count({ where: { AND: [eScope, { status: 'NEW', firstResponseAt: null, createdAt: { lt: new Date(Date.now() - firstResponseSlaMinutes * 60_000) } }] } }),
      prisma.booking.findMany({
        where: { AND: [bScope, { startDate: { gte: today0, lt: week }, status: { notIn: ['CANCELLED', 'REFUNDED'] } }] },
        select: { id: true, code: true, title: true, startDate: true, paxCount: true, status: true, customer: { select: { name: true } } },
        orderBy: { startDate: 'asc' },
        take: 20,
      }),
      prisma.booking.aggregate({ where: { AND: [bScope, { OR: [{ status: 'ON_TRIP' }, { startDate: { lte: today0 }, endDate: { gte: today0 }, status: { in: ['CONFIRMED', 'VOUCHERED'] } }] }] }, _sum: { paxCount: true }, _count: true }),
      prisma.bookingService.groupBy({
        by: ['type'],
        where: { type: { in: ['HELICOPTER', 'DARSHAN_PASS'] }, status: { in: ['PENDING', 'REQUESTED'] }, booking: { AND: [bScope, { status: { notIn: ['CANCELLED', 'REFUNDED', 'COMPLETED'] } }] } },
        _count: true,
      }),
      prisma.yatraSeason.findMany({ where: { year: new Date().getFullYear() }, orderBy: { shrine: 'asc' } }),
      prisma.enquiry.count({ where: { AND: [eScope, { createdAt: inRange }, { OR: [{ firstResponseAt: { not: null } }, { status: { notIn: ['NEW', 'INVALID'] } }] }] } }),
      prisma.enquiry.count({ where: { AND: [eScope, { createdAt: inRange }, { OR: [{ quotations: { some: { sentAt: { not: null } } } }, { status: { in: ['QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING', 'BOOKED'] } }] }] } }),
      prisma.enquiry.count({
        where: {
          AND: [eScope, { createdAt: inRange }, { OR: [{ status: { in: ['NEGOTIATION', 'ADVANCE_PENDING', 'BOOKED'] } }, { activities: { some: { type: 'STATUS_CHANGE', meta: { path: ['to'], equals: 'NEGOTIATION' } } } },
                { activities: { some: { type: 'STATUS_CHANGE', meta: { path: ['to'], equals: 'ADVANCE_PENDING' } } } }] }],
        },
      }),
    ]);

    const destinations = await prisma.destination.findMany({ select: { id: true, name: true } });
    const dname = (id: string | null) => destinations.find((d) => d.id === id)?.name ?? 'Not specified';

    // Enquiries by month, stacked by source (last 12 months, scoped)
    const since = new Date(new Date().getFullYear(), new Date().getMonth() - 11, 1);
    const scopeSql = isConsultant ? Prisma.sql`AND "assignedToId" = ${req.user!.id}` : Prisma.empty;
    const monthly = canEnq
      ? await prisma.$queryRaw<{ month: string; source: string; count: bigint }[]>`
          SELECT to_char(date_trunc('month', "createdAt" AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM') AS month, source::text AS source, COUNT(*)::bigint AS count
          FROM "Enquiry" WHERE "deletedAt" IS NULL AND "isStub" = false AND "createdAt" >= ${since} ${scopeSql}
          GROUP BY 1, 2 ORDER BY 1`
      : [];
    const months: string[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(new Date().getFullYear(), new Date().getMonth() - i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    const enquiriesByMonth = months.map((m) => {
      const row: Record<string, string | number> = { month: m };
      for (const x of monthly.filter((x) => x.month === m)) row[x.source] = Number(x.count);
      return row;
    });

    const catMap = new Map<string, number>();
    for (const b of revenueByCategoryRaw) {
      const k = b.package?.category?.name ?? 'Custom / unassigned';
      catMap.set(k, (catMap.get(k) ?? 0) + num(b.totalAmount));
    }

    const revenue = num(bookingsAgg._sum.totalAmount) + num(bookedEnquiriesAgg._sum.budget);
    const bookingsConfirmed = bookingsAgg._count + bookedEnquiriesAgg._count;
    const quotationsSent = Math.max(quotationsCount, reachedQuote);
    const collections = num(payAgg._sum.amount) - num(refundAgg._sum.amount);
    const outstanding = num(outstandingAgg._sum.balanceAmount);
    const sla = responseStats(responseRows, firstResponseSlaMinutes);

    res.json(
      serialize({
        range: { from: start, to: end },
        kpis: {
          newEnquiries,
          quotationsSent,
          bookingsConfirmed,
          revenueBooked: revenue,
          revenueBookedLabel: lakhs(revenue),
          collections: round2(collections),
          collectionsLabel: lakhs(collections),
          outstanding,
          outstandingLabel: lakhs(outstanding),
          outstandingBookings: outstandingAgg._count,
          conversionPct: pct(bookedFromRange, newEnquiries),
          avgFirstResponseMinutes: sla.avgMinutes,
          slaMinutes: firstResponseSlaMinutes,
          slaPct: sla.slaPct,
          overdueFirstResponse: overdueEnquiries,
        },
        enquiriesByMonth,
        enquiriesBySource: bySourceRaw.map((s) => ({ source: s.source, count: s._count })).sort((a, b) => b.count - a.count),
        enquiriesByDestination: byDestinationRaw.map((d) => ({ destination: dname(d.destinationId), count: d._count })).sort((a, b) => b.count - a.count),
        revenueByCategory: [...catMap.entries()].map(([category, amount]) => ({ category, amount: round2(amount) })).sort((a, b) => b.amount - a.amount),
        funnel: [
          { stage: 'Enquiry', count: newEnquiries },
          { stage: 'Contacted', count: reachedContacted },
          { stage: 'Quote Sent', count: reachedQuote },
          { stage: 'Negotiation', count: reachedNegotiation },
          { stage: 'Booked', count: bookedFromRange },
        ],
        season: {
          shrines: seasons,
          upcomingDepartures,
          travellersOnTripNow: onTrip._sum.paxCount ?? 0,
          bookingsOnTripNow: onTrip._count,
          pendingHelicopter: pendingPasses.find((p) => p.type === 'HELICOPTER')?._count ?? 0,
          pendingDarshanPasses: pendingPasses.find((p) => p.type === 'DARSHAN_PASS')?._count ?? 0,
        },
        liveFeed,
        followUpsToday: followToday,
        followUpsOverdue: followOverdue,
      }),
    );
  }),
);

export default r;
