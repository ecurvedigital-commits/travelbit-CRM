import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, conflict, notFound, paging } from '../lib/http';
import { requirePermission, can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { enquiryScope, assertEnquiryAccess } from '../services/scope';
import { changeStatus, findOrCreateCustomer, matchPackage } from '../services/enquiry.service';
import { OPEN_STATUSES, pickAssignee } from '../services/assignment.service';
import { normalizePhone } from '../lib/phone';
import { nextEnquiryCode } from '../lib/codes';
import { audit, logActivity, notify } from '../lib/audit';
import { serialize } from '../lib/money';
import { sendExport } from '../lib/export';
import { bucketForPax, parseTravelDate } from '../services/formMapping';
import { logCallOrNote, markFirstResponse, renderTemplate, sendWhatsAppToCustomer, sendEmailToCustomer } from '../services/messaging.service';
import { emitToStaff } from '../lib/socket';
import { analyzeEnquiry } from '../services/automation/workflows/ai';
import { aiStatus } from '../services/automation/gemini';
import { businessDay } from '../services/automation/time';

const r = Router();
r.use(requirePermission('enquiry.read.all', 'enquiry.read.own'));

const STATUS = z.enum(['NEW', 'CONTACTED', 'REQUIREMENT_GATHERED', 'QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING', 'BOOKED', 'LOST', 'NOT_INTERESTED', 'INVALID']);
const SOURCE = z.enum(['WEBSITE_FORM', 'WHATSAPP', 'WHATSAPP_CLICK', 'CALL', 'MISSED_CALL', 'GOOGLE_ADS', 'INSTAGRAM', 'FACEBOOK', 'META_LEAD_AD', 'REFERRAL', 'WALK_IN', 'EMAIL', 'PARTNER', 'OTHER']);
const LOST = z.enum(['PRICE_TOO_HIGH', 'BOOKED_ELSEWHERE', 'PLAN_POSTPONED', 'NOT_REACHABLE', 'DARSHAN_UNAVAILABLE', 'WEATHER_ROUTE_CLOSURE', 'OTHER']);
const GROUP = z.enum(['SOLO', 'COUPLE', 'FAMILY_3_4', 'GROUP_5_8', 'LARGE_9_PLUS', 'FAMILY_WITH_SENIORS', 'FAMILY_WITH_KIDS', 'FRIENDS_6_PLUS', 'SENIOR_GROUP']);
const HOTEL = z.enum(['BUDGET', 'STANDARD', 'DELUXE_3_STAR', 'LUXURY_4_STAR', 'LUXURY_5_STAR', 'SWISS_CAMP', 'HOUSEBOAT']);
const csv = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(',').filter(Boolean) : undefined));

const listQuery = z.object({
  page: z.coerce.number().optional(),
  pageSize: z.coerce.number().optional(),
  q: z.string().max(100).optional(),
  status: csv,
  source: csv,
  formId: csv,
  destinationId: csv,
  packageId: z.string().optional(),
  assignedToId: z.string().optional(),
  travelMonth: z.string().optional(),
  departureCity: z.string().optional(),
  groupSize: csv,
  budgetMin: z.coerce.number().optional(),
  budgetMax: z.coerce.number().optional(),
  utmCampaign: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  followUp: z.enum(['today', 'overdue', 'none']).optional(),
  includeStubs: z.enum(['true', 'false']).optional(),
  sort: z.enum(['createdAt', 'nextFollowUpAt', 'lastActivityAt', 'code', 'status', 'priority']).default('createdAt'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  format: z.enum(['csv', 'xlsx']).optional(),
});

/** A plain date from a filter means that day in India, whatever the server's time zone. */
const istDayStart = (d: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00+05:30` : d);

function buildWhere(req: import('express').Request, q: z.infer<typeof listQuery>): Prisma.EnquiryWhereInput {
  const and: Prisma.EnquiryWhereInput[] = [enquiryScope(req)];
  if (q.includeStubs !== 'true') and.push({ isStub: false });
  if (q.q) {
    const term = q.q.trim();
    const digits = term.replace(/\D/g, '');
    and.push({
      OR: [
        { code: { contains: term, mode: 'insensitive' } },
        { customer: { name: { contains: term, mode: 'insensitive' } } },
        { customer: { email: { contains: term, mode: 'insensitive' } } },
        ...(digits.length >= 4 ? [{ customer: { phone: { contains: digits.slice(-10) } } }] : []),
        { packageInterest: { contains: term, mode: 'insensitive' } },
      ],
    });
  }
  if (q.status) and.push({ status: { in: q.status as never } });
  else if (!q.q) and.push({ status: { not: 'INVALID' } }); // spam and wrong numbers only under their own status or in a search
  if (q.source) and.push({ source: { in: q.source as never } });
  if (q.formId) and.push({ formId: { in: q.formId } });
  if (q.destinationId) and.push({ destinationId: { in: q.destinationId } });
  if (q.packageId) and.push({ packageId: q.packageId });
  if (q.assignedToId) and.push({ assignedToId: q.assignedToId === 'unassigned' ? null : q.assignedToId });
  if (q.travelMonth) and.push({ travelMonth: q.travelMonth });
  if (q.departureCity) and.push({ departureCity: { contains: q.departureCity, mode: 'insensitive' } });
  if (q.groupSize) and.push({ groupSize: { in: q.groupSize as never } });
  if (q.budgetMin !== undefined) and.push({ budget: { gte: q.budgetMin } });
  if (q.budgetMax !== undefined) and.push({ budget: { lte: q.budgetMax } });
  if (q.utmCampaign) and.push({ utmCampaign: q.utmCampaign });
  if (q.from) and.push({ createdAt: { gte: istDayStart(q.from) } });
  if (q.to) and.push({ createdAt: { lte: new Date(istDayStart(q.to).getTime() + 86_399_999) } });
  const today = businessDay();
  if (q.followUp === 'today') and.push({ nextFollowUpAt: { gte: today.start, lte: today.end } });
  if (q.followUp === 'overdue') and.push({ nextFollowUpAt: { lt: new Date() }, status: { in: [...OPEN_STATUSES] } });
  if (q.followUp === 'none') and.push({ nextFollowUpAt: null, status: { in: [...OPEN_STATUSES] } });
  return { AND: and };
}

const listInclude = {
  customer: { select: { id: true, name: true, phone: true, whatsapp: true, email: true, city: true } },
  destination: { select: { id: true, name: true } },
  package: { select: { id: true, name: true } },
  assignedTo: { select: { id: true, name: true } },
} satisfies Prisma.EnquiryInclude;

r.get(
  '/',
  validate(listQuery, 'query'),
  ah(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const where = buildWhere(req, q);
    const orderBy = { [q.sort]: q.dir } as Prisma.EnquiryOrderByWithRelationInput;

    if (q.format) {
      if (!can(req, 'enquiry.export')) throw badRequest('Export not permitted for your role');
      const rows = await prisma.enquiry.findMany({ where, include: listInclude, orderBy, take: 20_000 });
      await audit(req, 'EXPORT', 'Enquiry', null, { count: rows.length, format: q.format, filters: req.query });
      return sendExport(res, q.format, 'enquiries', rows, [
        { header: 'Enquiry ID', value: (e) => e.code },
        { header: 'Created', value: (e) => e.createdAt },
        { header: 'Customer', value: (e) => e.customer?.name },
        { header: 'Phone', value: (e) => e.customer?.phone },
        { header: 'Email', value: (e) => e.customer?.email },
        { header: 'Destination', value: (e) => e.destination?.name },
        { header: 'Package', value: (e) => e.package?.name ?? e.packageInterest },
        { header: 'Travel date', value: (e) => e.travelDateText },
        { header: 'Pax', value: (e) => e.paxCount },
        { header: 'Group', value: (e) => e.groupSize },
        { header: 'Departure city', value: (e) => e.departureCity },
        { header: 'Source', value: (e) => e.source },
        { header: 'Form', value: (e) => e.formName },
        { header: 'Page', value: (e) => e.sourcePageUrl },
        { header: 'UTM source', value: (e) => e.utmSource },
        { header: 'UTM campaign', value: (e) => e.utmCampaign },
        { header: 'gclid', value: (e) => e.gclid },
        { header: 'Status', value: (e) => e.status },
        { header: 'Lost reason', value: (e) => e.lostReason },
        { header: 'Consultant', value: (e) => e.assignedTo?.name },
        { header: 'Next follow-up', value: (e) => e.nextFollowUpAt },
      ]);
    }

    const { skip, take, page, pageSize } = paging(q);
    const scopeOnly = { AND: [enquiryScope(req), { isStub: false }] };
    const [items, total, counts] = await Promise.all([
      prisma.enquiry.findMany({ where, include: listInclude, orderBy, skip, take }),
      prisma.enquiry.count({ where }),
      prisma.enquiry.groupBy({ by: ['status'], where: scopeOnly, _count: true }),
    ]);
    res.json(
      serialize({
        items,
        total,
        page,
        pageSize,
        statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
      }),
    );
  }),
);

r.get(
  '/pipeline',
  ah(async (req, res) => {
    const where: Prisma.EnquiryWhereInput = { AND: [enquiryScope(req), { isStub: false }] };
    const assignedToId = req.query.assignedToId as string | undefined;
    if (assignedToId) (where.AND as Prisma.EnquiryWhereInput[]).push({ assignedToId });
    const columns = await Promise.all(
      STATUS.options.map(async (status) => {
        const recentOnly = ['BOOKED', 'LOST', 'NOT_INTERESTED', 'INVALID'].includes(status) ? { updatedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } : {};
        const w = { AND: [where, { status }, recentOnly] };
        const [items, count] = await Promise.all([
          prisma.enquiry.findMany({ where: w, include: listInclude, orderBy: { lastActivityAt: 'desc' }, take: 50 }),
          prisma.enquiry.count({ where: w }),
        ]);
        return { status, count, items };
      }),
    );
    res.json(serialize({ columns }));
  }),
);

r.get(
  '/check-duplicate',
  ah(async (req, res) => {
    const phone = normalizePhone(req.query.phone);
    if (!phone) return res.json({ customer: null, openEnquiries: [] });
    const customer = await prisma.customer.findUnique({ where: { phone }, select: { id: true, name: true, phone: true, email: true } });
    const openEnquiries = customer
      ? await prisma.enquiry.findMany({
          where: { customerId: customer.id, deletedAt: null, status: { in: [...OPEN_STATUSES] } },
          select: { id: true, code: true, status: true, packageInterest: true, createdAt: true, assignedTo: { select: { name: true } } },
        })
      : [];
    res.json({ phone, customer, openEnquiries });
  }),
);

const createSchema = z.object({
  name: z.string().min(2).max(120),
  phone: z.string().max(30).optional(),
  email: z.string().email().max(200).optional().or(z.literal('')),
  city: z.string().max(100).optional(),
  source: SOURCE.default('CALL'),
  destinationId: z.string().optional(),
  packageId: z.string().optional(),
  packageInterest: z.string().max(300).optional(),
  travelDateText: z.string().max(100).optional(),
  groupSize: GROUP.optional(),
  paxCount: z.coerce.number().int().min(1).max(500).optional(),
  adults: z.coerce.number().int().min(0).max(500).optional(),
  children: z.coerce.number().int().min(0).max(500).optional(),
  seniors: z.coerce.number().int().min(0).max(500).optional(),
  departureCity: z.string().max(100).optional(),
  hotelCategory: HOTEL.optional(),
  budget: z.coerce.number().min(0).optional(),
  specialRequirements: z.string().max(4000).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
  assignedToId: z.string().optional(),
  utmCampaign: z.string().max(200).optional(),
  consentMarketing: z.boolean().default(false),
  force: z.boolean().default(false),
});

const GROUP_PAX: Record<string, number | undefined> = { SOLO: 1, COUPLE: 2, FAMILY_3_4: 3, GROUP_5_8: 5, LARGE_9_PLUS: 9, FRIENDS_6_PLUS: 6 };

r.post(
  '/',
  requirePermission('enquiry.create'),
  validate(createSchema),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof createSchema>;
    const phone = b.phone ? normalizePhone(b.phone) : null;
    if (b.phone && !phone) throw badRequest('Enter a valid mobile number (10 digits for India, or +country code)');
    const email = b.email ? b.email.toLowerCase() : null;
    if (!phone && !email) throw badRequest('Phone or email is required');

    if (phone && !b.force) {
      const existing = await prisma.customer.findUnique({ where: { phone } });
      if (existing) {
        const open = await prisma.enquiry.findMany({
          where: { customerId: existing.id, deletedAt: null, status: { in: [...OPEN_STATUSES] } },
          select: { id: true, code: true, status: true, packageInterest: true },
        });
        if (open.length) throw conflict('This customer already has an open enquiry', { customer: { id: existing.id, name: existing.name }, openEnquiries: open });
      }
    }

    const pkg = b.packageId ? await prisma.package.findUnique({ where: { id: b.packageId } }) : await matchPackage(b.packageInterest, b.destinationId);
    const destinationId = b.destinationId || pkg?.destinationId;
    const dates = parseTravelDate(b.travelDateText);
    const paxCount = b.paxCount ?? ((b.adults ?? 0) + (b.children ?? 0) + (b.seniors ?? 0) || (b.groupSize ? GROUP_PAX[b.groupSize] : undefined));
    const isConsultant = req.user!.role === 'CONSULTANT';
    const assignedToId = isConsultant ? req.user!.id : b.assignedToId || (await pickAssignee(destinationId));
    const campaign = b.utmCampaign ? await prisma.campaign.findUnique({ where: { utmCampaign: b.utmCampaign } }) : null;

    const created = await prisma.$transaction(async (tx) => {
      const { customer } = await findOrCreateCustomer({ name: b.name, phone, email, city: b.city, consent: b.consentMarketing }, tx);
      const code = await nextEnquiryCode(tx);
      const e = await tx.enquiry.create({
        data: {
          code,
          customerId: customer.id,
          source: b.source,
          formName: 'Quick Add (CRM)',
          destinationId,
          packageId: pkg?.id,
          packageInterest: b.packageInterest || pkg?.name,
          travelDateText: b.travelDateText,
          travelDate: dates.travelDate,
          travelMonth: dates.travelMonth,
          groupSize: b.groupSize ?? (paxCount ? bucketForPax(paxCount) : undefined),
          paxCount,
          adults: b.adults,
          children: b.children,
          seniors: b.seniors,
          departureCity: b.departureCity,
          hotelCategory: b.hotelCategory,
          budget: b.budget,
          specialRequirements: b.specialRequirements,
          priority: b.priority,
          assignedToId,
          assignedAt: assignedToId ? new Date() : undefined,
          utmCampaign: b.utmCampaign,
          campaignId: campaign?.id,
          consentMarketing: b.consentMarketing,
        },
      });
      await logActivity({ type: 'CREATED', title: `Enquiry added manually (${b.source.replace(/_/g, ' ').toLowerCase()})`, enquiryId: e.id, customerId: customer.id, userId: req.user!.id }, tx);
      return e;
    });
    if (assignedToId && assignedToId !== req.user!.id)
      await notify(assignedToId, { type: 'ENQUIRY_ASSIGNED', title: `New enquiry ${created.code} – ${b.name}`, link: `/enquiries/${created.id}` });
    emitToStaff('enquiry:new', { id: created.id, code: created.code, customerName: b.name, source: b.source, createdAt: created.createdAt });
    res.status(201).json(serialize(created));
  }),
);

r.get(
  '/saved-filters',
  ah(async (req, res) => {
    res.json(await prisma.savedFilter.findMany({ where: { userId: req.user!.id, module: 'enquiries' }, orderBy: { name: 'asc' } }));
  }),
);

r.post(
  '/saved-filters',
  validate(z.object({ name: z.string().min(1).max(60), filters: z.record(z.unknown()) })),
  ah(async (req, res) => {
    const row = await prisma.savedFilter.upsert({
      where: { userId_module_name: { userId: req.user!.id, module: 'enquiries', name: req.body.name } },
      create: { userId: req.user!.id, module: 'enquiries', name: req.body.name, filters: req.body.filters },
      update: { filters: req.body.filters },
    });
    res.status(201).json(row);
  }),
);

r.delete(
  '/saved-filters/:id',
  ah(async (req, res) => {
    await prisma.savedFilter.deleteMany({ where: { id: req.params.id, userId: req.user!.id } });
    res.json({ ok: true });
  }),
);

r.post(
  '/bulk-assign',
  requirePermission('enquiry.assign'),
  validate(z.object({ ids: z.array(z.string()).min(1).max(500), assignedToId: z.string() })),
  ah(async (req, res) => {
    const user = await prisma.user.findFirst({ where: { id: req.body.assignedToId, isActive: true, deletedAt: null } });
    if (!user) throw badRequest('Consultant not found');
    const ids: string[] = req.body.ids;
    const result = await prisma.enquiry.updateMany({ where: { id: { in: ids }, deletedAt: null }, data: { assignedToId: user.id, assignedAt: new Date() } });
    await prisma.activity.createMany({ data: ids.map((id) => ({ enquiryId: id, type: 'ASSIGNED', title: `Assigned to ${user.name}`, userId: req.user!.id })) });
    await notify(user.id, { type: 'ENQUIRY_ASSIGNED', title: `${result.count} enquiries assigned to you`, link: '/enquiries' });
    await audit(req, 'BULK_ASSIGN', 'Enquiry', null, { count: result.count, to: user.id });
    res.json({ updated: result.count });
  }),
);

r.post(
  '/bulk-delete',
  requirePermission('enquiry.delete'),
  validate(
    z
      .object({ ids: z.array(z.string()).min(1).max(500).optional(), allInvalid: z.boolean().optional() })
      .refine((v) => v.allInvalid === true || (Array.isArray(v.ids) && v.ids.length > 0), { message: 'Provide ids or allInvalid: true' }),
  ),
  ah(async (req, res) => {
    const body = req.body as { ids?: string[]; allInvalid?: boolean };
    const where: Prisma.EnquiryWhereInput = body.allInvalid
      ? { status: 'INVALID', deletedAt: null }
      : { id: { in: body.ids! }, deletedAt: null };
    const result = await prisma.enquiry.updateMany({ where, data: { deletedAt: new Date() } });
    await audit(req, 'BULK_DELETE', 'Enquiry', null, { count: result.count, allInvalid: !!body.allInvalid, ...(body.ids ? { ids: body.ids } : {}) });
    emitToStaff('enquiry:updated', { bulkDeleted: result.count });
    res.json({ deleted: result.count });
  }),
);

r.get(
  '/:id',
  ah(async (req, res) => {
    const e = await prisma.enquiry.findFirst({
      where: { id: req.params.id, ...enquiryScope(req) },
      include: {
        customer: { include: { travellers: { orderBy: { createdAt: 'asc' } } } },
        destination: true,
        package: { include: { packageTypes: true, departureCities: true } },
        assignedTo: { select: { id: true, name: true, email: true, phone: true } },
        campaign: true,
        activities: { orderBy: { createdAt: 'desc' }, take: 200, include: { user: { select: { name: true } } } },
        followUps: { orderBy: { dueAt: 'desc' }, include: { assignedTo: { select: { name: true } } } },
        quotations: { where: { deletedAt: null }, orderBy: { version: 'desc' }, include: { createdBy: { select: { name: true } } } },
        bookings: { where: { deletedAt: null }, select: { id: true, code: true, status: true, paymentStatus: true, totalAmount: true, startDate: true } },
        shares: { include: { partnerAgent: { select: { id: true, companyName: true } } } },
        agentQuotes: { include: { partnerAgent: { select: { id: true, companyName: true, city: true } } } },
        documents: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!e) throw notFound('Enquiry');
    const conversations = e.customerId
      ? await prisma.conversation.findMany({
          where: { customerId: e.customerId },
          include: { messages: { orderBy: { createdAt: 'asc' }, take: 300, include: { sentBy: { select: { name: true } } } } },
        })
      : [];
    res.json(serialize({ ...e, conversations }));
  }),
);

const updateSchema = createSchema
  .omit({ force: true, source: true, name: true, phone: true, email: true, city: true, assignedToId: true, consentMarketing: true })
  .partial()
  .extend({ nextFollowUpAt: z.coerce.date().nullable().optional() });

r.patch(
  '/:id',
  requirePermission('enquiry.update'),
  validate(updateSchema),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    const b = req.body as z.infer<typeof updateSchema>;
    const dates = b.travelDateText !== undefined ? parseTravelDate(b.travelDateText) : {};
    const updated = await prisma.enquiry.update({
      where: { id: e.id },
      data: {
        ...b,
        ...(b.travelDateText !== undefined ? { travelDate: dates.travelDate ?? null, travelMonth: dates.travelMonth ?? null } : {}),
        ...(b.paxCount && !b.groupSize ? { groupSize: bucketForPax(b.paxCount) } : {}),
      },
    });
    const changed = Object.keys(b).filter((k) => JSON.stringify((e as Record<string, unknown>)[k]) !== JSON.stringify((b as Record<string, unknown>)[k]));
    if (changed.length) await logActivity({ type: 'UPDATED', title: `Requirement updated (${changed.join(', ')})`, enquiryId: e.id, userId: req.user!.id });
    res.json(serialize(updated));
  }),
);

r.post(
  '/:id/status',
  requirePermission('enquiry.update'),
  validate(
    z.object({
      status: STATUS,
      lostReason: LOST.optional(),
      lostNote: z.string().max(1000).optional(),
      lostFollowUpDays: z.number().int().min(0).max(365).optional(),
      lostFollowUpAt: z.coerce.date().optional(),
    }),
  ),
  ah(async (req, res) => {
    await assertEnquiryAccess(req, req.params.id);
    const updated = await changeStatus(req.params.id, req.body.status, req.user!.id, req.body);
    res.json(serialize(updated));
  }),
);

r.post(
  '/:id/assign',
  requirePermission('enquiry.assign'),
  validate(z.object({ assignedToId: z.string().nullable() })),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    const user = req.body.assignedToId ? await prisma.user.findFirst({ where: { id: req.body.assignedToId, isActive: true } }) : null;
    if (req.body.assignedToId && !user) throw badRequest('User not found');
    await prisma.enquiry.update({ where: { id: e.id }, data: { assignedToId: user?.id ?? null, assignedAt: user ? new Date() : null } });
    await logActivity({ type: 'ASSIGNED', title: user ? `Assigned to ${user.name}` : 'Unassigned', enquiryId: e.id, userId: req.user!.id });
    if (user) await notify(user.id, { type: 'ENQUIRY_ASSIGNED', title: `Enquiry ${e.code} assigned to you`, link: `/enquiries/${e.id}` });
    res.json({ ok: true });
  }),
);

r.post(
  '/:id/notes',
  requirePermission('enquiry.update'),
  validate(z.object({ body: z.string().min(1).max(4000) })),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    if (e.customerId) await logCallOrNote(e.customerId, 'NOTE', req.body.body, req.user!.id, { enquiryId: e.id });
    const a = await logActivity({ type: 'NOTE', title: req.body.body.slice(0, 500), enquiryId: e.id, customerId: e.customerId, userId: req.user!.id });
    res.status(201).json(a);
  }),
);

r.post(
  '/:id/call-log',
  requirePermission('enquiry.update'),
  validate(z.object({ outcome: z.enum(['CONNECTED', 'NO_ANSWER', 'BUSY', 'SWITCHED_OFF', 'WRONG_NUMBER', 'CALL_BACK']), durationSec: z.coerce.number().int().min(0).optional(), notes: z.string().max(2000).optional() })),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    if (!e.customerId) throw badRequest('This enquiry has no customer yet');
    await logCallOrNote(e.customerId, 'CALL', req.body.notes || req.body.outcome, req.user!.id, { outcome: req.body.outcome, durationSec: req.body.durationSec, enquiryId: e.id });
    await logActivity({ type: 'CALL', title: `Call: ${req.body.outcome.replace(/_/g, ' ').toLowerCase()}${req.body.notes ? ' – ' + req.body.notes.slice(0, 200) : ''}`, enquiryId: e.id, customerId: e.customerId, userId: req.user!.id });
    if (req.body.outcome === 'CONNECTED') await markFirstResponse(e.customerId);
    if (req.body.outcome === 'CONNECTED' && e.status === 'NEW') await changeStatus(e.id, 'CONTACTED', req.user!.id);
    res.status(201).json({ ok: true });
  }),
);

/** Send a WhatsApp / email to the enquiry's customer (template or free text). */
r.post(
  '/:id/message',
  requirePermission('inbox.use'),
  validate(z.object({ channel: z.enum(['WHATSAPP', 'EMAIL']), templateKey: z.string().optional(), text: z.string().max(4000).optional(), subject: z.string().max(200).optional() })),
  ah(async (req, res) => {
    const e = await prisma.enquiry.findFirst({ where: { id: req.params.id, ...enquiryScope(req) }, include: { customer: true, package: true, destination: true, assignedTo: true } });
    if (!e || !e.customer) throw notFound('Enquiry');
    let text = req.body.text as string | undefined;
    let subject = req.body.subject as string | undefined;
    let templateName: string | undefined;
    if (req.body.templateKey) {
      const t = await prisma.messageTemplate.findUnique({ where: { key: req.body.templateKey } });
      if (!t) throw badRequest('Template not found');
      const { getSetting } = await import('../lib/settings');
      const company = await getSetting('company');
      text = renderTemplate(text || t.body, {
        customerName: e.customer.name.split(' ')[0],
        packageName: e.package?.name || e.packageInterest || e.destination?.name || 'your trip',
        destination: e.destination?.name,
        travelDate: e.travelDateText,
        consultantName: e.assignedTo?.name || req.user!.name,
        companyName: company.shortName,
        tollFree: company.tollFree,
        whatsapp: company.whatsapp,
        enquiryCode: e.code,
      });
      subject = subject || t.subject || undefined;
      templateName = t.key;
    }
    if (!text) throw badRequest('Message text is required');
    const result =
      req.body.channel === 'WHATSAPP'
        ? await sendWhatsAppToCustomer(e.customer, text, { userId: req.user!.id, templateName })
        : await sendEmailToCustomer(e.customer, subject || `TravelBit Holidays – ${e.code}`, text, { userId: req.user!.id, templateName });
    await logActivity({
      type: req.body.channel,
      title: result.sent ? `${req.body.channel === 'WHATSAPP' ? 'WhatsApp' : 'Email'} sent${templateName ? ` (${templateName})` : ''}` : `${req.body.channel === 'WHATSAPP' ? 'WhatsApp' : 'Email'} prepared – not sent automatically (${result.reason})`,
      enquiryId: e.id,
      customerId: e.customerId,
      userId: req.user!.id,
    });
    if (result.sent) await markFirstResponse(e.customer.id);
    res.json(result);
  }),
);

r.delete(
  '/:id',
  requirePermission('enquiry.delete'),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    await prisma.enquiry.update({ where: { id: e.id }, data: { deletedAt: new Date() } });
    await audit(req, 'DELETE', 'Enquiry', e.id, { code: e.code });
    res.json({ ok: true });
  }),
);

/** AI: extract requirements (fills empty fields only) and re-score the lead. */
r.post(
  '/:id/ai-analyze',
  requirePermission('enquiry.update'),
  validate(z.object({ extract: z.boolean().default(true), score: z.boolean().default(true), apply: z.boolean().default(true) })),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    const b = req.body as { extract: boolean; score: boolean; apply: boolean };
    const out = await analyzeEnquiry(e.id, { extract: b.extract, score: b.score, dryRun: !b.apply });
    if (b.apply && (out.applied.length || out.score)) {
      await logActivity({ type: 'UPDATED', title: `AI analysis${out.applied.length ? `: filled ${out.applied.join(', ')}` : ''}${out.score ? ` · lead ${out.score.score}/100 (${out.score.tier})` : ''}`, enquiryId: e.id, customerId: e.customerId, userId: req.user!.id });
    }
    const enquiry = await prisma.enquiry.findUnique({ where: { id: e.id }, select: { leadScore: true, leadTier: true, leadScoreReason: true, priority: true, aiExtractedJson: true, aiExtractedAt: true } });
    res.json({ ...out, enquiry: serialize(enquiry), aiStatus: await aiStatus() });
  }),
);

/** Automations on this enquiry: what is scheduled (drips, reminders) and what already ran. */
r.get(
  '/:id/automations',
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    const quoteIds = (await prisma.quotation.findMany({ where: { enquiryId: e.id }, select: { id: true } })).map((q) => q.id);
    const entity = { OR: [{ entityType: 'Enquiry', entityId: e.id }, { entityType: 'Quotation', entityId: { in: quoteIds } }] };
    const [pending, runs] = await Promise.all([
      prisma.scheduledAction.findMany({ where: { ...entity, status: { in: ['PENDING', 'PROCESSING'] } }, orderBy: { runAt: 'asc' }, take: 20, select: { id: true, idempotencyKey: true, actionType: true, runAt: true, status: true, rule: { select: { name: true, key: true } } } }),
      prisma.automationRun.findMany({ where: entity, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, status: true, summary: true, trigger: true, createdAt: true, rule: { select: { name: true } } } }),
    ]);
    res.json({ pending, runs, canManage: can(req, 'automation.manage') || can(req, 'enquiry.update') });
  }),
);

export default r;
