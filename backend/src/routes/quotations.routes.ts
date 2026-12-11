import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { requirePermission, can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { enquiryScope, assertEnquiryAccess } from '../services/scope';
import { calculateQuotation, needsDiscountApproval } from '../services/pricing';
import { getSetting } from '../lib/settings';
import { nextQuotationCode } from '../lib/codes';
import { randomToken } from '../lib/crypto';
import { logActivity, notify, audit } from '../lib/audit';
import { num, serialize } from '../lib/money';
import { quotationPdf } from '../pdf/documents';
import { env } from '../config/env';
import { changeStatus } from '../services/enquiry.service';
import { markFirstResponse, renderTemplate, sendEmailToCustomer, sendWhatsAppToCustomer } from '../services/messaging.service';

const r = Router();
r.use(requirePermission('quotation.read'));

const SERVICE = z.enum(['HOTEL', 'TRANSPORT', 'DARSHAN_PASS', 'HELICOPTER', 'GUIDE', 'PERMIT', 'MEALS', 'ACTIVITY', 'GONDOLA', 'HOUSEBOAT', 'FLIGHT', 'TRAIN', 'INSURANCE', 'OTHER']);
const HOTEL = z.enum(['BUDGET', 'STANDARD', 'DELUXE_3_STAR', 'LUXURY_4_STAR', 'LUXURY_5_STAR', 'SWISS_CAMP', 'HOUSEBOAT']);

const itemSchema = z.object({
  type: SERVICE,
  description: z.string().min(1).max(500),
  dayNumber: z.coerce.number().int().min(1).max(60).optional().nullable(),
  quantity: z.coerce.number().min(0).max(10000).default(1),
  unitCost: z.coerce.number().min(0).default(0),
  unitSell: z.coerce.number().min(0).optional().nullable(),
  supplierId: z.string().optional().nullable(),
});
const dayItin = z.object({
  dayNumber: z.coerce.number().int(),
  title: z.string().max(200),
  description: z.string().max(4000).optional().nullable(),
  overnightAt: z.string().max(120).optional().nullable(),
  meals: z.string().max(40).optional().nullable(),
});
const quoteSchema = z.object({
  enquiryId: z.string(),
  packageId: z.string().optional().nullable(),
  title: z.string().min(2).max(200),
  travelStart: z.coerce.date().optional().nullable(),
  travelEnd: z.coerce.date().optional().nullable(),
  adults: z.coerce.number().int().min(1).max(500).default(2),
  children: z.coerce.number().int().min(0).max(500).default(0),
  hotelCategory: HOTEL.optional().nullable(),
  departureCity: z.string().max(100).optional().nullable(),
  isInternational: z.boolean().default(false),
  markupPct: z.coerce.number().min(0).max(500).default(0),
  discountType: z.enum(['NONE', 'PERCENT', 'FLAT']).default('NONE'),
  discountValue: z.coerce.number().min(0).default(0),
  gstPct: z.coerce.number().min(0).max(28).optional(),
  tcsPct: z.coerce.number().min(0).max(20).optional(),
  items: z.array(itemSchema).min(1, 'Add at least one line item').max(150),
  itinerary: z.array(dayItin).max(60).default([]),
  inclusions: z.array(z.string().max(300)).max(60).default([]),
  exclusions: z.array(z.string().max(300)).max(60).default([]),
  terms: z.string().max(8000).optional().nullable(),
  paymentTerms: z.string().max(4000).optional().nullable(),
  cancellationPolicy: z.string().max(4000).optional().nullable(),
  validUntil: z.coerce.date().optional().nullable(),
  sourceAgentQuoteId: z.string().optional().nullable(),
});
type QuoteInput = z.infer<typeof quoteSchema>;

async function computeData(b: QuoteInput, canApprove: boolean) {
  const tax = await getSetting('tax');
  const sales = await getSetting('sales');
  const qs = await getSetting('quotation');
  const gstPct = b.gstPct ?? tax.gstPct;
  const tcsPct = b.tcsPct ?? tax.tcsPct;
  const calc = calculateQuotation({
    items: b.items,
    markupPct: b.markupPct,
    discountType: b.discountType,
    discountValue: b.discountValue,
    gstPct,
    tcsPct,
    isInternational: b.isInternational,
    applyTcs: tax.tcsAppliesToInternational,
  });
  const approval = needsDiscountApproval(calc.discountPct, sales.discountApprovalLimitPct) ? (canApprove ? 'APPROVED' : 'PENDING') : 'NOT_REQUIRED';
  return {
    calc,
    approval: approval as 'APPROVED' | 'PENDING' | 'NOT_REQUIRED',
    data: {
      packageId: b.packageId || null,
      title: b.title,
      travelStart: b.travelStart ?? null,
      travelEnd: b.travelEnd ?? null,
      adults: b.adults,
      children: b.children,
      hotelCategory: b.hotelCategory ?? null,
      departureCity: b.departureCity ?? null,
      isInternational: b.isInternational,
      markupPct: b.markupPct,
      discountType: b.discountType,
      discountValue: b.discountValue,
      discountAmount: calc.discountAmount,
      discountPct: calc.discountPct,
      subtotalCost: calc.subtotalCost,
      subtotalSell: calc.subtotalSell,
      taxableAmount: calc.taxableAmount,
      gstPct,
      gstAmount: calc.gstAmount,
      tcsPct: calc.tcsPct,
      tcsAmount: calc.tcsAmount,
      grandTotal: calc.grandTotal,
      marginAmount: calc.marginAmount,
      itinerary: b.itinerary as object,
      inclusions: b.inclusions,
      exclusions: b.exclusions,
      terms: b.terms ?? null,
      paymentTerms: b.paymentTerms ?? null,
      cancellationPolicy: b.cancellationPolicy ?? null,
      validUntil: b.validUntil ?? new Date(Date.now() + qs.validityDays * 86_400_000),
    },
    items: b.items.map((it, i) => ({
      type: it.type,
      description: it.description,
      dayNumber: it.dayNumber ?? null,
      supplierId: it.supplierId || null,
      sortOrder: i,
      ...calc.items[i],
    })),
  };
}

async function loadQuote(req: import('express').Request, id: string) {
  const q = await prisma.quotation.findFirst({ where: { id, deletedAt: null, enquiry: enquiryScope(req) }, include: { items: { orderBy: { sortOrder: 'asc' } }, enquiry: { include: { customer: true } } } });
  if (!q) throw notFound('Quotation');
  return q;
}

r.get(
  '/',
  ah(async (req, res) => {
    const where = { deletedAt: null, enquiry: enquiryScope(req), ...(req.query.enquiryId ? { enquiryId: String(req.query.enquiryId) } : {}), ...(req.query.status ? { status: String(req.query.status) as never } : {}), ...(req.query.approval ? { approvalStatus: String(req.query.approval) as never } : {}) };
    const items = await prisma.quotation.findMany({
      where,
      include: { enquiry: { select: { code: true, customer: { select: { name: true } } } }, createdBy: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    res.json(serialize(items));
  }),
);

/** Starting point for the builder: from a package (itinerary, inclusions, per-person price) or blank. */
function parseTravelDate(text?: string | null): Date | null {
  if (!text) return null;
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

r.get(
  '/prefill',
  ah(async (req, res) => {
    const enquiry = await assertEnquiryAccess(req, String(req.query.enquiryId));
    const packageId = (req.query.packageId as string) || enquiry.packageId;
    const qs = await getSetting('quotation');
    const adults = (enquiry.adults || 0) + (enquiry.seniors || 0) || enquiry.paxCount || 2;
    const children = enquiry.children || 0;
    const travelStart = enquiry.travelDate ?? parseTravelDate(enquiry.travelDateText);
    if (!packageId) {
      const dest = enquiry.destinationId ? await prisma.destination.findUnique({ where: { id: enquiry.destinationId }, select: { name: true } }) : null;
      const title = enquiry.packageInterest || (dest ? `${dest.name} holiday package` : 'Custom holiday');
      const budget = num(enquiry.budget);
      const desc = [title, enquiry.departureCity, enquiry.hotelCategory].filter(Boolean).join(' · ');
      const items = budget > 0 ? [{ type: 'OTHER', description: desc, quantity: 1, unitCost: 0, unitSell: budget }] : [];
      const priceNote = [dest?.name, enquiry.travelDateText, enquiry.hotelCategory, enquiry.departureCity, budget > 0 ? `Budget ₹${budget.toLocaleString('en-IN')}` : null].filter(Boolean).join(' · ') || undefined;
      return res.json({ title, travelStart, adults, children, itinerary: [], inclusions: [], exclusions: [], items, paymentTerms: qs.paymentTerms, terms: qs.terms, departureCity: enquiry.departureCity, hotelCategory: enquiry.hotelCategory, priceNote });
    }
    const p = await prisma.package.findUnique({
      where: { id: packageId },
      include: { itineraryDays: { orderBy: { dayNumber: 'asc' } }, prices: { include: { packageType: true, departureCity: true } } },
    });
    if (!p) throw notFound('Package');
    const typeId = req.query.packageTypeId as string | undefined;
    const price =
      p.prices.find((x) => x.packageTypeId === typeId && (!enquiry.departureCity || x.departureCity?.name === enquiry.departureCity)) ||
      p.prices.find((x) => x.packageTypeId === typeId) ||
      null;
    const pp = price ? num(price.pricePerPerson) : num(p.startingPrice);
    const pax = adults + children;
    res.json({
      packageId: p.id,
      title: p.name,
      travelStart,
      adults,
      children,
      departureCity: enquiry.departureCity,
      hotelCategory: enquiry.hotelCategory,
      isInternational: p.isInternational,
      itinerary: p.itineraryDays.map(({ dayNumber, title, description, overnightAt, meals }) => ({ dayNumber, title, description, overnightAt, meals })),
      inclusions: p.inclusions,
      exclusions: p.exclusions,
      paymentTerms: qs.paymentTerms,
      terms: qs.terms,
      // Package price is GST-inclusive "starts from" on the website; split into a base line the consultant adjusts.
      items: [{ type: 'OTHER', description: `${p.name} – ${price?.packageType.name ?? 'Standard'} package (per person)`, quantity: pax, unitCost: 0, unitSell: pp }],
      priceNote: price ? `${price.packageType.name}${price.departureCity ? ' · ' + price.departureCity.name : ''}${price.seasonLabel ? ' · ' + price.seasonLabel : ''}` : 'Website "starts from" price – confirm before sending',
    });
  }),
);

/** Live totals for the builder (no save). */
r.post(
  '/calculate',
  validate(quoteSchema.partial({ enquiryId: true, title: true })),
  ah(async (req, res) => {
    const { calc, approval } = await computeData(req.body as QuoteInput, can(req, 'quotation.approve_discount'));
    const { discountApprovalLimitPct } = await getSetting('sales');
    res.json({ ...calc, approval, discountApprovalLimitPct });
  }),
);

r.get(
  '/compare',
  ah(async (req, res) => {
    const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 4);
    const items = await prisma.quotation.findMany({ where: { id: { in: ids }, deletedAt: null, enquiry: enquiryScope(req) }, include: { items: { orderBy: { sortOrder: 'asc' } } }, orderBy: { version: 'asc' } });
    res.json(serialize(items));
  }),
);

r.get(
  '/:id',
  ah(async (req, res) => {
    const q = await prisma.quotation.findFirst({
      where: { id: req.params.id, deletedAt: null, enquiry: enquiryScope(req) },
      include: { items: { orderBy: { sortOrder: 'asc' }, include: { supplier: { select: { id: true, name: true } } } }, enquiry: { include: { customer: true } }, createdBy: { select: { name: true } }, approvedBy: { select: { name: true } }, booking: { select: { id: true, code: true } } },
    });
    if (!q) throw notFound('Quotation');
    res.json(serialize(q));
  }),
);

r.post(
  '/',
  requirePermission('quotation.manage'),
  validate(quoteSchema),
  ah(async (req, res) => {
    const b = req.body as QuoteInput;
    const enquiry = await assertEnquiryAccess(req, b.enquiryId);
    const { data, items, approval } = await computeData(b, can(req, 'quotation.approve_discount'));
    const q = await prisma.$transaction(async (tx) => {
      const last = await tx.quotation.findFirst({ where: { enquiryId: enquiry.id }, orderBy: { version: 'desc' } });
      const version = (last?.version ?? 0) + 1;
      const code = last ? last.code : await nextQuotationCode(tx);
      return tx.quotation.create({
        data: {
          ...data,
          code,
          version,
          enquiryId: enquiry.id,
          approvalStatus: approval,
          approvedById: approval === 'APPROVED' ? req.user!.id : null,
          approvedAt: approval === 'APPROVED' ? new Date() : null,
          viewToken: randomToken(24),
          createdById: req.user!.id,
          sourceAgentQuoteId: b.sourceAgentQuoteId || null,
          items: { create: items },
        },
      });
    });
    await logActivity({ type: 'QUOTE_CREATED', title: `Quotation ${q.code} v${q.version} drafted – ₹${num(q.grandTotal).toLocaleString('en-IN')}`, enquiryId: enquiry.id, customerId: enquiry.customerId, userId: req.user!.id });
    if (approval === 'PENDING') await requestApproval(q.id, q.code, num(q.discountPct), enquiry.id);
    res.status(201).json(serialize(q));
  }),
);

async function requestApproval(id: string, code: string, pct: number, enquiryId: string) {
  const managers = await prisma.user.findMany({ where: { isActive: true, deletedAt: null, role: { key: { in: ['SALES_MANAGER', 'ADMIN', 'SUPER_ADMIN'] } } }, select: { id: true } });
  for (const m of managers) await notify(m.id, { type: 'DISCOUNT_APPROVAL', title: `Discount approval needed: ${code} (${pct}% off)`, link: `/quotations/${id}?enquiry=${enquiryId}` });
}

r.put(
  '/:id',
  requirePermission('quotation.manage'),
  validate(quoteSchema),
  ah(async (req, res) => {
    const existing = await loadQuote(req, req.params.id);
    if (existing.status !== 'DRAFT') throw badRequest('Only draft quotations can be edited. Create a new version instead.');
    const { data, items, approval } = await computeData(req.body as QuoteInput, can(req, 'quotation.approve_discount'));
    const q = await prisma.$transaction(async (tx) => {
      await tx.quotationItem.deleteMany({ where: { quotationId: existing.id } });
      return tx.quotation.update({
        where: { id: existing.id },
        data: {
          ...data,
          approvalStatus: approval,
          approvedById: approval === 'APPROVED' ? req.user!.id : null,
          approvedAt: approval === 'APPROVED' ? new Date() : null,
          items: { create: items },
        },
      });
    });
    if (approval === 'PENDING' && existing.approvalStatus !== 'PENDING') await requestApproval(q.id, q.code, num(q.discountPct), q.enquiryId);
    res.json(serialize(q));
  }),
);

/** Copy an existing quotation into a new draft version. */
r.post(
  '/:id/revise',
  requirePermission('quotation.manage'),
  ah(async (req, res) => {
    const src = await loadQuote(req, req.params.id);
    const last = await prisma.quotation.findFirst({ where: { enquiryId: src.enquiryId }, orderBy: { version: 'desc' } });
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const { id, createdAt, updatedAt, items, enquiry, version, status, sentAt, sentVia, viewToken, viewedAt, viewCount, acceptedAt, rejectedAt, approvalStatus, approvedById, approvedAt, sourceAgentQuoteId, deletedAt, ...copy } = src;
    /* eslint-enable @typescript-eslint/no-unused-vars */
    const q = await prisma.quotation.create({
      data: {
        ...copy,
        itinerary: (copy.itinerary as object) ?? undefined,
        version: (last?.version ?? 0) + 1,
        status: 'DRAFT',
        approvalStatus: src.approvalStatus === 'NOT_REQUIRED' ? 'NOT_REQUIRED' : 'PENDING',
        viewToken: randomToken(24),
        createdById: req.user!.id,
        items: { create: items.map(({ id: _i, quotationId: _q, ...it }) => it) },
      },
    });
    if (q.approvalStatus === 'PENDING') {
      if (can(req, 'quotation.approve_discount')) await prisma.quotation.update({ where: { id: q.id }, data: { approvalStatus: 'APPROVED', approvedById: req.user!.id, approvedAt: new Date() } });
      else await requestApproval(q.id, q.code, num(q.discountPct), q.enquiryId);
    }
    await logActivity({ type: 'QUOTE_CREATED', title: `Quotation ${q.code} v${q.version} created from v${src.version}`, enquiryId: q.enquiryId, userId: req.user!.id });
    res.status(201).json(serialize(q));
  }),
);

r.post(
  '/:id/approve',
  requirePermission('quotation.approve_discount'),
  validate(z.object({ approve: z.boolean(), note: z.string().max(500).optional() })),
  ah(async (req, res) => {
    const q = await loadQuote(req, req.params.id);
    if (q.approvalStatus !== 'PENDING') throw badRequest('This quotation is not awaiting approval');
    const updated = await prisma.quotation.update({
      where: { id: q.id },
      data: { approvalStatus: req.body.approve ? 'APPROVED' : 'REJECTED', approvedById: req.user!.id, approvedAt: new Date() },
    });
    await logActivity({ type: 'DISCOUNT_APPROVAL', title: `Discount ${req.body.approve ? 'approved' : 'rejected'} on ${q.code} v${q.version}${req.body.note ? ' – ' + req.body.note : ''}`, enquiryId: q.enquiryId, userId: req.user!.id });
    await audit(req, req.body.approve ? 'DISCOUNT_APPROVED' : 'DISCOUNT_REJECTED', 'Quotation', q.id, { discountPct: num(q.discountPct) });
    await notify(q.createdById, { type: 'DISCOUNT_APPROVAL', title: `Discount ${req.body.approve ? 'approved' : 'rejected'} on ${q.code} v${q.version}`, link: `/enquiries/${q.enquiryId}` });
    res.json(serialize(updated));
  }),
);

r.get(
  '/:id/pdf',
  ah(async (req, res) => {
    const q = await loadQuote(req, req.params.id);
    const pdf = await quotationPdf(q.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${pdf.filename}"`);
    res.send(pdf.buffer);
  }),
);

r.post(
  '/:id/send',
  requirePermission('quotation.manage'),
  validate(z.object({ channels: z.array(z.enum(['WHATSAPP', 'EMAIL'])).min(1), message: z.string().max(3000).optional() })),
  ah(async (req, res) => {
    const q = await loadQuote(req, req.params.id);
    if (q.approvalStatus === 'PENDING') throw forbidden('Discount approval is pending for this quotation');
    if (q.approvalStatus === 'REJECTED') throw forbidden('The discount on this quotation was rejected. Revise it first.');
    const customer = q.enquiry.customer;
    if (!customer) throw badRequest('This enquiry has no customer');
    const pdf = await quotationPdf(q.id);
    const link = `${env.API_URL}/api/public/quotations/${q.viewToken}`;
    const company = await getSetting('company');
    const tpl = await prisma.messageTemplate.findUnique({ where: { key: 'quotation' } });
    const text = renderTemplate(
      req.body.message ||
        tpl?.body ||
        'Namaste {{customerName}}, please find your quotation for {{packageName}} ({{total}}). View it here: {{link}}\nValid till {{validUntil}}. – {{companyName}}',
      {
        customerName: customer.name.split(' ')[0],
        packageName: q.title,
        total: `₹${num(q.grandTotal).toLocaleString('en-IN')}`,
        link,
        validUntil: q.validUntil?.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }),
        companyName: company.shortName,
        consultantName: req.user!.name,
      },
    );
    const results: Record<string, unknown> = {};
    const sentVia: string[] = [];
    for (const ch of req.body.channels as ('WHATSAPP' | 'EMAIL')[]) {
      try {
        const r2 =
          ch === 'WHATSAPP'
            ? await sendWhatsAppToCustomer(customer, text, { userId: req.user!.id, templateName: 'quotation', pdf })
            : await sendEmailToCustomer(customer, `Your TravelBit quotation – ${q.title} (${q.code} v${q.version})`, text, { userId: req.user!.id, templateName: 'quotation', attachments: [{ filename: pdf.filename, content: pdf.buffer }] });
        results[ch] = r2;
        if (r2.sent) sentVia.push(ch);
      } catch (e) {
        results[ch] = { sent: false, reason: (e as Error).message };
      }
    }
    // Only a provider-confirmed send marks the quote as SENT. A manual wa.me share is
    // confirmed separately via /:id/mark-sent once the consultant has actually sent it.
    if (sentVia.length) {
      await prisma.quotation.update({ where: { id: q.id }, data: { status: q.status === 'DRAFT' ? 'SENT' : q.status, sentAt: new Date(), sentVia: Array.from(new Set([...q.sentVia, ...sentVia])) } });
      await logActivity({ type: 'QUOTE_SENT', title: `Quotation ${q.code} v${q.version} sent via ${sentVia.join(' & ')}`, enquiryId: q.enquiryId, customerId: customer.id, userId: req.user!.id });
      await markFirstResponse(customer.id);
      if (['NEW', 'CONTACTED', 'REQUIREMENT_GATHERED'].includes(q.enquiry.status)) await changeStatus(q.enquiryId, 'QUOTE_SENT', req.user!.id);
    }
    res.json({ link, text, results });
  }),
);

/** Consultant confirms they shared the quote manually (wa.me / phone). */
r.post(
  '/:id/mark-sent',
  requirePermission('quotation.manage'),
  validate(z.object({ via: z.enum(['WHATSAPP_MANUAL', 'EMAIL_MANUAL', 'IN_PERSON']) })),
  ah(async (req, res) => {
    const q = await loadQuote(req, req.params.id);
    if (q.approvalStatus === 'PENDING' || q.approvalStatus === 'REJECTED') throw forbidden('Discount approval is pending or rejected');
    await prisma.quotation.update({ where: { id: q.id }, data: { status: q.status === 'DRAFT' ? 'SENT' : q.status, sentAt: new Date(), sentVia: Array.from(new Set([...q.sentVia, req.body.via])) } });
    await logActivity({ type: 'QUOTE_SENT', title: `Quotation ${q.code} v${q.version} shared manually (${req.body.via.replace('_', ' ').toLowerCase()})`, enquiryId: q.enquiryId, userId: req.user!.id });
    if (q.enquiry.customerId) await markFirstResponse(q.enquiry.customerId);
    if (['NEW', 'CONTACTED', 'REQUIREMENT_GATHERED'].includes(q.enquiry.status)) await changeStatus(q.enquiryId, 'QUOTE_SENT', req.user!.id);
    res.json({ ok: true });
  }),
);

r.post(
  '/:id/status',
  requirePermission('quotation.manage'),
  validate(z.object({ status: z.enum(['ACCEPTED', 'REJECTED']) })),
  ah(async (req, res) => {
    const q = await loadQuote(req, req.params.id);
    if (q.status === 'DRAFT') throw badRequest('Send the quotation before marking it accepted or rejected');
    const updated = await prisma.quotation.update({
      where: { id: q.id },
      data: {
        status: req.body.status,
        ...(req.body.status === 'ACCEPTED' && !q.sentAt ? { sentAt: new Date() } : {}),
        acceptedAt: req.body.status === 'ACCEPTED' ? new Date() : null,
        rejectedAt: req.body.status === 'REJECTED' ? new Date() : null,
      },
    });
    await logActivity({ type: 'QUOTE_STATUS', title: `Quotation ${q.code} v${q.version} ${req.body.status.toLowerCase()}`, enquiryId: q.enquiryId, userId: req.user!.id });
    if (req.body.status === 'ACCEPTED' && !['ADVANCE_PENDING', 'BOOKED'].includes(q.enquiry.status)) await changeStatus(q.enquiryId, 'ADVANCE_PENDING', req.user!.id);
    res.json(serialize(updated));
  }),
);

r.delete(
  '/:id',
  requirePermission('quotation.manage'),
  ah(async (req, res) => {
    const q = await loadQuote(req, req.params.id);
    if (q.status !== 'DRAFT') throw badRequest('Only drafts can be deleted');
    await prisma.quotation.update({ where: { id: q.id }, data: { deletedAt: new Date() } });
    res.json({ ok: true });
  }),
);

export default r;
