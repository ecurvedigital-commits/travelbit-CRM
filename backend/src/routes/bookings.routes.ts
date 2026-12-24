import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound, paging } from '../lib/http';
import { requirePermission, can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { bookingScope, assertBookingAccess, assertEnquiryAccess } from '../services/scope';
import { nextBookingCode } from '../lib/codes';
import { audit, logActivity, notify } from '../lib/audit';
import { num, serialize } from '../lib/money';
import { sendExport } from '../lib/export';
import { getSetting } from '../lib/settings';
import { calculateCancellation } from '../services/pricing';
import { BOOKING_FLOW, recalcBooking, syncBookedEnquiries } from '../services/booking.service';
import { changeStatus } from '../services/enquiry.service';
import { manifestPdf, voucherPdf, quotationPdf } from '../pdf/documents';
import { renderTemplate, sendEmailToCustomer, sendWhatsAppToCustomer } from '../services/messaging.service';
import { requestReview } from '../services/review.service';
import { cancelScheduledActions, emitAutomationEvent } from '../services/automation';
import { requestSupplierNow } from '../services/automation/workflows/operations';

const r = Router();
r.use(requirePermission('booking.read'));

/** Operations checklist, pre-trip messages and payment reminders start from here. */
const bookingConfirmed = (b: { id: string; customerId: string; enquiryId: string | null }, userId: string) =>
  emitAutomationEvent('BOOKING_CONFIRMED', { entityType: 'Booking', entityId: b.id, bookingId: b.id, customerId: b.customerId, enquiryId: b.enquiryId, actorUserId: userId, dedupeKey: b.id });
const serviceAdded = (s: { id: string; bookingId: string; supplierId: string | null; type: string }, b: { customerId: string; enquiryId: string | null }, userId: string) =>
  s.supplierId &&
  emitAutomationEvent('BOOKING_SERVICE_ADDED', { entityType: 'BookingService', entityId: s.id, serviceId: s.id, bookingId: s.bookingId, customerId: b.customerId, enquiryId: b.enquiryId, actorUserId: userId, dedupeKey: `${s.id}:${s.supplierId}`, facts: { hasSupplier: true, serviceType: s.type } });

const SERVICE = z.enum(['HOTEL', 'TRANSPORT', 'DARSHAN_PASS', 'HELICOPTER', 'GUIDE', 'PERMIT', 'MEALS', 'ACTIVITY', 'GONDOLA', 'HOUSEBOAT', 'FLIGHT', 'TRAIN', 'INSURANCE', 'OTHER']);
const OPS_TYPES = new Set(['HOTEL', 'TRANSPORT', 'DARSHAN_PASS', 'HELICOPTER', 'GUIDE', 'GONDOLA', 'HOUSEBOAT', 'PERMIT', 'ACTIVITY', 'FLIGHT', 'TRAIN']);

const day = (s: string) => {
  const d = new Date(s);
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
};

r.get(
  '/',
  ah(async (req, res) => {
    await syncBookedEnquiries();
    const q = req.query as Record<string, string | undefined>;
    const and: Prisma.BookingWhereInput[] = [bookingScope(req)];
    if (q.status) and.push({ status: { in: q.status.split(',') as never } });
    if (q.paymentStatus) and.push({ paymentStatus: { in: q.paymentStatus.split(',') as never } });
    if (q.from) and.push({ startDate: { gte: day(q.from) } });
    if (q.to) and.push({ startDate: { lte: day(q.to) } });
    if (q.opsUserId) and.push({ opsUserId: q.opsUserId });
    if (q.outstanding === 'true') and.push({ balanceAmount: { gt: 0 }, status: { notIn: ['CANCELLED', 'REFUNDED'] } });
    if (q.q) {
      const t = q.q.trim();
      and.push({ OR: [{ code: { contains: t, mode: 'insensitive' } }, { title: { contains: t, mode: 'insensitive' } }, { customer: { name: { contains: t, mode: 'insensitive' } } }, { customer: { phone: { contains: t.replace(/\D/g, '') || t } } }] });
    }
    const where = { AND: and };
    const include = { customer: { select: { id: true, name: true, phone: true } }, consultant: { select: { name: true } }, opsUser: { select: { name: true } } };
    const orderBy: Prisma.BookingOrderByWithRelationInput = q.sort === 'createdAt' ? { createdAt: 'desc' } : { startDate: q.dir === 'desc' ? 'desc' : 'asc' };
    if (q.format) {
      const rows = await prisma.booking.findMany({ where, include, orderBy, take: 20_000 });
      await audit(req, 'EXPORT', 'Booking', null, { count: rows.length });
      return sendExport(res, q.format, 'bookings', rows, [
        { header: 'Booking', value: (b) => b.code },
        { header: 'Customer', value: (b) => b.customer.name },
        { header: 'Phone', value: (b) => b.customer.phone },
        { header: 'Tour', value: (b) => b.title },
        { header: 'Start', value: (b) => b.startDate.toISOString().slice(0, 10) },
        { header: 'End', value: (b) => b.endDate.toISOString().slice(0, 10) },
        { header: 'Pax', value: (b) => b.paxCount },
        { header: 'Total', value: (b) => num(b.totalAmount) },
        { header: 'Paid', value: (b) => num(b.paidAmount) },
        { header: 'Balance', value: (b) => num(b.balanceAmount) },
        { header: 'Status', value: (b) => b.status },
        { header: 'Payment', value: (b) => b.paymentStatus },
        { header: 'Consultant', value: (b) => b.consultant?.name },
        { header: 'Operations', value: (b) => b.opsUser?.name },
      ]);
    }
    const { skip, take, page, pageSize } = paging(req.query);
    const [items, total] = await Promise.all([prisma.booking.findMany({ where, include, orderBy, skip, take }), prisma.booking.count({ where })]);
    res.json(serialize({ items, total, page, pageSize }));
  }),
);

/** Departure manifest for a date (JSON or PDF). */
r.get(
  '/manifest',
  ah(async (req, res) => {
    const date = req.query.date ? day(String(req.query.date)) : day(new Date().toISOString());
    if (req.query.format === 'pdf') {
      const pdf = await manifestPdf(date);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
      return res.send(pdf.buffer);
    }
    const items = await prisma.booking.findMany({
      where: { AND: [bookingScope(req), { startDate: date, status: { notIn: ['CANCELLED', 'REFUNDED'] } }] },
      include: { customer: { select: { name: true, phone: true } }, services: { where: { type: 'TRANSPORT' } }, opsUser: { select: { name: true } } },
      orderBy: { pickupTime: 'asc' },
    });
    res.json(serialize({ date, items }));
  }),
);

r.get(
  '/:id',
  ah(async (req, res) => {
    await assertBookingAccess(req, req.params.id);
    const b = await prisma.booking.findUnique({
      where: { id: req.params.id },
      include: {
        customer: { include: { travellers: true } },
        enquiry: { select: { id: true, code: true, source: true } },
        quotation: { select: { id: true, code: true, version: true, grandTotal: true, itinerary: true } },
        package: { select: { id: true, name: true } },
        consultant: { select: { id: true, name: true } },
        opsUser: { select: { id: true, name: true, phone: true } },
        travellers: { include: { traveller: true } },
        services: { include: { supplier: { select: { id: true, name: true, phone: true, type: true } } }, orderBy: [{ serviceDate: 'asc' }, { dayNumber: 'asc' }] },
        payments: { orderBy: { paidAt: 'desc' }, include: { receivedBy: { select: { name: true } } } },
        refunds: { orderBy: { createdAt: 'desc' } },
        invoices: { orderBy: { issuedAt: 'desc' } },
        payables: { include: { supplier: { select: { name: true } } } },
        activities: { orderBy: { createdAt: 'desc' }, take: 100, include: { user: { select: { name: true } } } },
        review: true,
        documents: true,
      },
    });
    const safe = {
      ...b!,
      customer: { ...b!.customer, travellers: b!.customer.travellers.map(({ idNumberEnc: _e, ...t }) => t) },
      travellers: b!.travellers.map((bt) => {
        const { idNumberEnc: _e, ...t } = bt.traveller;
        return { ...bt, traveller: t };
      }),
    };
    res.json(serialize(safe));
  }),
);

const convertSchema = z.object({
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  travellerIds: z.array(z.string()).default([]),
  opsUserId: z.string().optional().nullable(),
  pickupPoint: z.string().max(200).optional().nullable(),
  pickupTime: z.string().max(40).optional().nullable(),
  emergencyContactName: z.string().max(120).optional().nullable(),
  emergencyContactPhone: z.string().max(30).optional().nullable(),
});

const createBookingSchema = z.object({
  enquiryId: z.string().optional().nullable(),
  customerId: z.string().optional().nullable(),
  title: z.string().min(2).max(200),
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  paxCount: z.coerce.number().int().min(1).max(200).default(2),
  totalAmount: z.coerce.number().min(0),
  costAmount: z.coerce.number().min(0).default(0),
  departureCity: z.string().max(80).optional().nullable(),
  pickupPoint: z.string().max(200).optional().nullable(),
  pickupTime: z.string().max(40).optional().nullable(),
  opsUserId: z.string().optional().nullable(),
  notes: z.string().max(4000).optional().nullable(),
  balanceDueDate: z.coerce.date().optional().nullable(),
});

/** Manually create a booking (from an enquiry or customer). */
r.post(
  '/',
  requirePermission('booking.manage'),
  validate(createBookingSchema),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof createBookingSchema>;
    if (b.endDate < b.startDate) throw badRequest('End date must be after start date');
    const enq = b.enquiryId ? await prisma.enquiry.findFirst({ where: { id: b.enquiryId, deletedAt: null } }) : null;
    if (b.enquiryId && !enq) throw notFound('Enquiry');
    const customerId = b.customerId || enq?.customerId;
    if (!customerId) throw badRequest('Select an enquiry or customer');

    const booking = await prisma.$transaction(async (tx) => {
      const code = await nextBookingCode(tx);
      const created = await tx.booking.create({
        data: {
          code,
          enquiryId: enq?.id ?? null,
          customerId,
          packageId: enq?.packageId ?? null,
          title: b.title.trim(),
          startDate: b.startDate,
          endDate: b.endDate,
          paxCount: b.paxCount,
          totalAmount: b.totalAmount,
          balanceAmount: b.totalAmount,
          costAmount: b.costAmount,
          consultantId: enq?.assignedToId ?? req.user!.id,
          opsUserId: b.opsUserId || null,
          departureCity: b.departureCity || enq?.departureCity || null,
          pickupPoint: b.pickupPoint || null,
          pickupTime: b.pickupTime || null,
          notes: b.notes || null,
          balanceDueDate: b.balanceDueDate ?? null,
        },
      });
      if (enq && enq.status !== 'BOOKED') {
        await tx.enquiry.update({ where: { id: enq.id }, data: { status: 'BOOKED' } });
      }
      await logActivity({ type: 'BOOKING_CREATED', title: `Booking ${code} created manually`, bookingId: created.id, enquiryId: enq?.id, customerId, userId: req.user!.id }, tx);
      return created;
    });
    await audit(req, 'CREATE', 'Booking', booking.id, { code: booking.code, totalAmount: b.totalAmount });
    bookingConfirmed(booking, req.user!.id);
    if (enq && enq.status !== 'BOOKED')
      emitAutomationEvent('ENQUIRY_STATUS_CHANGED', { entityType: 'Enquiry', entityId: enq.id, enquiryId: enq.id, customerId, dedupeKey: `${enq.id}:${enq.status}>BOOKED:${booking.id}`, facts: { statusFrom: enq.status, statusTo: 'BOOKED' } });
    res.status(201).json(serialize(booking));
  }),
);

/** Convert an accepted (or sent) quotation into a booking. */
r.post(
  '/from-quotation/:quotationId',
  requirePermission('booking.manage'),
  validate(convertSchema),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof convertSchema>;
    const q = await prisma.quotation.findFirst({ where: { id: req.params.quotationId, deletedAt: null }, include: { items: true, enquiry: true, booking: true } });
    if (!q) throw notFound('Quotation');
    await assertEnquiryAccess(req, q.enquiryId);
    if (q.booking) throw badRequest(`Already converted to booking ${q.booking.code}`);
    if (!['SENT', 'VIEWED', 'ACCEPTED'].includes(q.status)) throw badRequest('Send the quotation to the customer before converting it');
    if (q.approvalStatus === 'PENDING' || q.approvalStatus === 'REJECTED') throw badRequest('Discount approval is pending or rejected');
    if (!q.enquiry.customerId) throw badRequest('Enquiry has no customer');
    if (b.endDate < b.startDate) throw badRequest('End date must be after start date');

    const booking = await prisma.$transaction(async (tx) => {
      const code = await nextBookingCode(tx);
      const created = await tx.booking.create({
        data: {
          code,
          enquiryId: q.enquiryId,
          quotationId: q.id,
          customerId: q.enquiry.customerId!,
          packageId: q.packageId,
          title: q.title,
          startDate: b.startDate,
          endDate: b.endDate,
          paxCount: q.adults + q.children,
          totalAmount: q.grandTotal,
          balanceAmount: q.grandTotal,
          costAmount: q.subtotalCost,
          consultantId: q.enquiry.assignedToId ?? req.user!.id,
          opsUserId: b.opsUserId || null,
          departureCity: q.departureCity,
          pickupPoint: b.pickupPoint,
          pickupTime: b.pickupTime,
          emergencyContactName: b.emergencyContactName,
          emergencyContactPhone: b.emergencyContactPhone,
          travellers: { create: b.travellerIds.map((travellerId, i) => ({ travellerId, isLead: i === 0 })) },
          services: {
            create: q.items
              .filter((it) => OPS_TYPES.has(it.type))
              .map((it) => ({
                type: it.type,
                description: it.description,
                dayNumber: it.dayNumber,
                serviceDate: it.dayNumber ? new Date(b.startDate.getTime() + (it.dayNumber - 1) * 86_400_000) : null,
                supplierId: it.supplierId,
                costAmount: it.totalCost,
              })),
          },
        },
      });
      await tx.quotation.update({ where: { id: q.id }, data: { status: 'ACCEPTED', acceptedAt: q.acceptedAt ?? new Date() } });
      return created;
    });
    await changeStatus(q.enquiryId, 'BOOKED', req.user!.id);
    await logActivity({ type: 'BOOKING_CREATED', title: `Booking ${booking.code} confirmed from ${q.code} v${q.version}`, enquiryId: q.enquiryId, bookingId: booking.id, customerId: booking.customerId, userId: req.user!.id });
    if (b.opsUserId) await notify(b.opsUserId, { type: 'BOOKING_ASSIGNED', title: `New booking ${booking.code} – ${booking.title}`, link: `/bookings/${booking.id}` });
    bookingConfirmed(booking, req.user!.id);
    const withServices = await prisma.bookingService.findMany({ where: { bookingId: booking.id, supplierId: { not: null } }, select: { id: true, bookingId: true, supplierId: true, type: true } });
    for (const s of withServices) serviceAdded(s, booking, req.user!.id);
    res.status(201).json(serialize(booking));
  }),
);

const patchSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  paxCount: z.coerce.number().int().min(1).optional(),
  opsUserId: z.string().nullable().optional(),
  departureCity: z.string().max(100).nullable().optional(),
  pickupPoint: z.string().max(200).nullable().optional(),
  pickupTime: z.string().max(40).nullable().optional(),
  emergencyContactName: z.string().max(120).nullable().optional(),
  emergencyContactPhone: z.string().max(30).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  totalAmount: z.coerce.number().min(0).optional(),
  /** when the balance is due (payment reminders count back from it; default: 15 days before travel) */
  balanceDueDate: z.coerce.date().nullable().optional(),
});

r.patch(
  '/:id',
  requirePermission('booking.manage', 'booking.operations'),
  validate(patchSchema),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const data = req.body as z.infer<typeof patchSchema>;
    if (data.totalAmount !== undefined && !can(req, 'payment.manage') && !can(req, 'booking.manage')) throw badRequest('Not allowed to change the booking total');
    await prisma.booking.update({ where: { id: b.id }, data });
    if (data.totalAmount !== undefined && data.totalAmount !== num(b.totalAmount)) {
      await audit(req, 'BOOKING_TOTAL_CHANGED', 'Booking', b.id, { from: num(b.totalAmount), to: data.totalAmount });
      await logActivity({ type: 'UPDATED', title: `Booking total changed ₹${num(b.totalAmount)} → ₹${data.totalAmount}`, bookingId: b.id, userId: req.user!.id });
    }
    if (data.opsUserId && data.opsUserId !== b.opsUserId) await notify(data.opsUserId, { type: 'BOOKING_ASSIGNED', title: `Booking ${b.code} assigned to you`, link: `/bookings/${b.id}` });
    res.json(serialize(await recalcBooking(b.id)));
  }),
);

r.post(
  '/:id/status',
  requirePermission('booking.manage', 'booking.operations'),
  validate(z.object({ status: z.enum(['CONFIRMED', 'VOUCHERED', 'ON_TRIP', 'COMPLETED']) })),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    if (!BOOKING_FLOW[b.status]?.includes(req.body.status)) throw badRequest(`Cannot move from ${b.status} to ${req.body.status}`);
    const updated = await prisma.booking.update({ where: { id: b.id }, data: { status: req.body.status } });
    await logActivity({ type: 'BOOKING_STATUS', title: `Booking status: ${b.status.replace('_', ' ')} → ${req.body.status.replace('_', ' ')}`, bookingId: b.id, customerId: b.customerId, userId: req.user!.id });
    if (req.body.status === 'COMPLETED') await requestReview(b.id).catch(() => undefined);
    emitAutomationEvent('BOOKING_STATUS_CHANGED', { entityType: 'Booking', entityId: b.id, bookingId: b.id, customerId: b.customerId, enquiryId: b.enquiryId, actorUserId: req.user!.id, dedupeKey: `${b.id}:${b.status}>${req.body.status}:${Math.floor(Date.now() / 60_000)}`, facts: { statusFrom: b.status, statusTo: req.body.status } });
    res.json(serialize(updated));
  }),
);

r.get(
  '/:id/cancellation-preview',
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const { slabs } = await getSetting('cancellation');
    const nonRefundable = Number(req.query.nonRefundable || 0);
    res.json(calculateCancellation(num(b.totalAmount), num(b.paidAmount), b.startDate, slabs, nonRefundable));
  }),
);

r.post(
  '/:id/cancel',
  requirePermission('booking.manage'),
  validate(z.object({ reason: z.string().min(3).max(1000), nonRefundable: z.coerce.number().min(0).default(0), chargeOverride: z.coerce.number().min(0).optional() })),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    if (['CANCELLED', 'REFUNDED', 'COMPLETED'].includes(b.status)) throw badRequest(`Booking is already ${b.status.toLowerCase()}`);
    const { slabs } = await getSetting('cancellation');
    const calc = calculateCancellation(num(b.totalAmount), num(b.paidAmount), b.startDate, slabs, req.body.nonRefundable);
    const charge = req.body.chargeOverride ?? calc.charge;
    const refundable = Math.max(0, num(b.paidAmount) - charge);
    await prisma.$transaction(async (tx) => {
      await tx.booking.update({ where: { id: b.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: req.body.reason, cancellationCharge: charge, balanceAmount: 0 } });
      await tx.bookingService.updateMany({ where: { bookingId: b.id, status: { not: 'CANCELLED' } }, data: { status: 'CANCELLED' } });
      if (refundable > 0) await tx.refund.create({ data: { bookingId: b.id, amount: refundable, cancellationCharge: charge, reason: req.body.reason, status: 'PENDING' } });
    });
    await audit(req, 'BOOKING_CANCELLED', 'Booking', b.id, { charge, refundable, override: req.body.chargeOverride !== undefined });
    await logActivity({ type: 'BOOKING_CANCELLED', title: `Booking cancelled – charge ₹${charge.toLocaleString('en-IN')}, refundable ₹${refundable.toLocaleString('en-IN')}`, bookingId: b.id, customerId: b.customerId, userId: req.user!.id, meta: { reason: req.body.reason, daysBefore: calc.daysBefore } });
    const accounts = await prisma.user.findMany({ where: { isActive: true, role: { key: 'ACCOUNTS' } }, select: { id: true } });
    if (refundable > 0) for (const a of accounts) await notify(a.id, { type: 'REFUND_PENDING', title: `Refund pending for ${b.code}: ₹${refundable.toLocaleString('en-IN')}`, link: `/bookings/${b.id}` });
    // nothing more goes out for a cancelled trip (pre-trip messages, payment reminders, supplier requests)
    await cancelScheduledActions({ entityType: 'Booking', entityId: b.id, reason: 'Booking cancelled' });
    emitAutomationEvent('BOOKING_STATUS_CHANGED', { entityType: 'Booking', entityId: b.id, bookingId: b.id, customerId: b.customerId, enquiryId: b.enquiryId, actorUserId: req.user!.id, dedupeKey: `${b.id}:cancel`, facts: { statusFrom: b.status, statusTo: 'CANCELLED' } });
    res.json({ charge, refundable, daysBefore: calc.daysBefore });
  }),
);

// ── Travellers on the booking ──
r.put(
  '/:id/travellers',
  requirePermission('booking.manage', 'booking.operations'),
  validate(z.object({ travellerIds: z.array(z.string()).max(200), leadId: z.string().optional() })),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const valid = await prisma.traveller.findMany({ where: { id: { in: req.body.travellerIds }, customerId: b.customerId }, select: { id: true } });
    await prisma.$transaction([
      prisma.bookingTraveller.deleteMany({ where: { bookingId: b.id } }),
      prisma.bookingTraveller.createMany({ data: valid.map((t) => ({ bookingId: b.id, travellerId: t.id, isLead: t.id === (req.body.leadId || req.body.travellerIds[0]) })) }),
    ]);
    if (valid.length && valid.length !== b.paxCount) await prisma.booking.update({ where: { id: b.id }, data: { paxCount: valid.length } });
    res.json({ ok: true, count: valid.length });
  }),
);

// ── Services (hotel nights, vehicle, helicopter, darshan pass, gondola, houseboat …) ──
const serviceSchema = z.object({
  type: SERVICE,
  description: z.string().min(1).max(500),
  supplierId: z.string().nullable().optional(),
  dayNumber: z.coerce.number().int().min(1).max(60).nullable().optional(),
  serviceDate: z.coerce.date().nullable().optional(),
  endDate: z.coerce.date().nullable().optional(),
  location: z.string().max(200).nullable().optional(),
  confirmationNo: z.string().max(100).nullable().optional(),
  status: z.enum(['PENDING', 'REQUESTED', 'CONFIRMED', 'CANCELLED']).optional(),
  costAmount: z.coerce.number().min(0).optional(),
  driverName: z.string().max(120).nullable().optional(),
  driverPhone: z.string().max(30).nullable().optional(),
  vehicleNo: z.string().max(30).nullable().optional(),
  slotTime: z.string().max(40).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

async function syncPayable(serviceId: string) {
  const s = await prisma.bookingService.findUniqueOrThrow({ where: { id: serviceId } });
  const existing = await prisma.supplierPayable.findFirst({ where: { bookingServiceId: s.id } });
  if (!s.supplierId || num(s.costAmount) <= 0 || s.status === 'CANCELLED') {
    if (existing && num(existing.paidAmount) === 0) await prisma.supplierPayable.delete({ where: { id: existing.id } });
    return;
  }
  if (s.status !== 'CONFIRMED') return;
  if (existing) await prisma.supplierPayable.update({ where: { id: existing.id }, data: { amount: s.costAmount, supplierId: s.supplierId } });
  else await prisma.supplierPayable.create({ data: { supplierId: s.supplierId, bookingId: s.bookingId, bookingServiceId: s.id, amount: s.costAmount, dueDate: s.serviceDate } });
}

r.post(
  '/:id/services',
  requirePermission('booking.operations', 'booking.manage'),
  validate(serviceSchema),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const s = await prisma.bookingService.create({ data: { ...req.body, bookingId: b.id, ...(req.body.status === 'CONFIRMED' ? { supplierConfirmedAt: new Date() } : {}) } });
    await syncPayable(s.id);
    await logActivity({ type: 'SERVICE', title: `Service added: ${s.type.replace('_', ' ').toLowerCase()} – ${s.description}`, bookingId: b.id, userId: req.user!.id });
    if (s.status === 'PENDING') serviceAdded(s, b, req.user!.id);
    res.status(201).json(serialize(s));
  }),
);

r.patch(
  '/:id/services/:sid',
  requirePermission('booking.operations', 'booking.manage'),
  validate(serviceSchema.partial()),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const before = await prisma.bookingService.findFirst({ where: { id: req.params.sid, bookingId: b.id } });
    if (!before) throw notFound('Service');
    const confirmedNow = req.body.status === 'CONFIRMED' && before.status !== 'CONFIRMED';
    const s = await prisma.bookingService.update({ where: { id: before.id }, data: { ...req.body, ...(confirmedNow ? { supplierConfirmedAt: new Date() } : {}) } });
    await syncPayable(s.id);
    if (s.supplierId && s.supplierId !== before.supplierId && s.status === 'PENDING') serviceAdded(s, b, req.user!.id);
    if (req.body.status && req.body.status !== before.status)
      await logActivity({ type: 'SERVICE', title: `${s.type.replace('_', ' ').toLowerCase()} ${req.body.status.toLowerCase()}${s.confirmationNo ? ` (${s.confirmationNo})` : ''}`, bookingId: b.id, userId: req.user!.id });
    res.json(serialize(s));
  }),
);

r.delete(
  '/:id/services/:sid',
  requirePermission('booking.operations', 'booking.manage'),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const paid = await prisma.supplierPayable.findFirst({ where: { bookingServiceId: req.params.sid, paidAmount: { gt: 0 } } });
    if (paid) throw badRequest('A payment was already made to the supplier for this service. Cancel it instead.');
    await prisma.supplierPayable.deleteMany({ where: { bookingServiceId: req.params.sid } });
    await prisma.bookingService.deleteMany({ where: { id: req.params.sid, bookingId: b.id } });
    res.json({ ok: true });
  }),
);

/** Send (or re-send) the booking request to the service's supplier now. */
r.post(
  '/:id/services/:sid/request-supplier',
  requirePermission('booking.operations', 'booking.manage'),
  validate(z.object({ note: z.string().max(500).optional() })),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const s = await prisma.bookingService.findFirst({ where: { id: req.params.sid, bookingId: b.id } });
    if (!s) throw notFound('Service');
    if (!s.supplierId) throw badRequest('Choose a supplier for this service first');
    const out = await requestSupplierNow(s.id, req.user!.id, req.body.note);
    if (out.status === 'SKIPPED') throw badRequest(out.summary);
    await audit(req, 'SUPPLIER_REQUEST', 'BookingService', s.id, { status: out.status });
    res.json({ ...out, service: serialize(await prisma.bookingService.findUnique({ where: { id: s.id } })) });
  }),
);

/** What automation has scheduled / done for this booking (pre-trip messages, reminders …). */
r.get(
  '/:id/automations',
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const services = (await prisma.bookingService.findMany({ where: { bookingId: b.id }, select: { id: true } })).map((s) => s.id);
    const entity = { OR: [{ entityType: 'Booking', entityId: b.id }, { entityType: 'BookingService', entityId: { in: services } }] };
    const [pending, runs, approvals] = await Promise.all([
      prisma.scheduledAction.findMany({ where: { ...entity, status: { in: ['PENDING', 'PROCESSING'] } }, orderBy: { runAt: 'asc' }, take: 20, select: { id: true, idempotencyKey: true, actionType: true, runAt: true, status: true, lastError: true, rule: { select: { name: true } } } }),
      prisma.automationRun.findMany({ where: entity, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, status: true, summary: true, trigger: true, createdAt: true } }),
      prisma.automationApproval.findMany({ where: { ...entity, status: 'PENDING' }, select: { id: true, kind: true, title: true, createdAt: true } }),
    ]);
    res.json({ pending, runs, approvals });
  }),
);

/** Issue vouchers: numbers every confirmed service and moves the booking to VOUCHERED. */
r.post(
  '/:id/vouchers',
  requirePermission('booking.operations'),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const services = await prisma.bookingService.findMany({ where: { bookingId: b.id, status: { not: 'CANCELLED' } } });
    const pending = services.filter((s) => s.status !== 'CONFIRMED');
    if (pending.length) throw badRequest(`${pending.length} service(s) are not confirmed yet`);
    let i = 0;
    for (const s of services) {
      i++;
      if (!s.voucherNo) await prisma.bookingService.update({ where: { id: s.id }, data: { voucherNo: `${b.code}-V${String(i).padStart(2, '0')}`, voucherIssuedAt: new Date() } });
    }
    if (b.status === 'CONFIRMED') await prisma.booking.update({ where: { id: b.id }, data: { status: 'VOUCHERED' } });
    await logActivity({ type: 'VOUCHERED', title: `Vouchers issued for ${services.length} services`, bookingId: b.id, customerId: b.customerId, userId: req.user!.id });
    res.json({ ok: true });
  }),
);

r.get(
  '/:id/voucher.pdf',
  ah(async (req, res) => {
    await assertBookingAccess(req, req.params.id);
    const pdf = await voucherPdf(req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
    res.send(pdf.buffer);
  }),
);

/** Send itinerary (quotation PDF) and/or voucher to the customer on WhatsApp / email. */
r.post(
  '/:id/send-documents',
  requirePermission('booking.operations', 'booking.manage'),
  validate(z.object({ channel: z.enum(['WHATSAPP', 'EMAIL']), document: z.enum(['voucher', 'itinerary']), message: z.string().max(2000).optional() })),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.id);
    const full = await prisma.booking.findUniqueOrThrow({ where: { id: b.id }, include: { customer: true } });
    let pdf: { buffer: Buffer; filename: string };
    if (req.body.document === 'voucher') pdf = await voucherPdf(b.id);
    else if (b.quotationId) pdf = await quotationPdf(b.quotationId);
    else throw badRequest('This booking has no quotation / itinerary');
    const tpl = await prisma.messageTemplate.findUnique({ where: { key: req.body.document === 'voucher' ? 'booking_confirmation' : 'pre_departure' } });
    const text = renderTemplate(req.body.message || tpl?.body || 'Namaste {{customerName}}, please find your {{document}} for {{tour}} ({{bookingCode}}).', {
      customerName: full.customer.name.split(' ')[0],
      tour: b.title,
      bookingCode: b.code,
      document: req.body.document,
      startDate: b.startDate.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }),
      pickupPoint: b.pickupPoint,
      pickupTime: b.pickupTime,
    });
    const result =
      req.body.channel === 'WHATSAPP'
        ? await sendWhatsAppToCustomer(full.customer, text, { userId: req.user!.id, pdf })
        : await sendEmailToCustomer(full.customer, `${b.title} – your ${req.body.document} (${b.code})`, text, { userId: req.user!.id, attachments: [{ filename: pdf.filename, content: pdf.buffer }] });
    await logActivity({ type: 'DOCUMENT_SENT', title: result.sent ? `${req.body.document} sent via ${req.body.channel.toLowerCase()}` : `${req.body.document} not sent automatically (${result.reason})`, bookingId: b.id, userId: req.user!.id });
    res.json(result);
  }),
);

export default r;
