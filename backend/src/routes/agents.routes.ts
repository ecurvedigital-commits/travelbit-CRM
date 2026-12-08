/**
 * Partner-agent marketplace ("Compare quotes from 3 agents").
 * Staff share an enquiry WITHOUT customer contact details with up to 3 agents;
 * agents quote from a restricted portal; staff compare and convert the winner
 * into a TravelBit quotation with margin.
 */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { assertEnquiryAccess } from '../services/scope';
import { hashPassword } from '../services/auth.service';
import { audit, logActivity, notify } from '../lib/audit';
import { num, round2, serialize } from '../lib/money';
import { getSetting } from '../lib/settings';
import { nextQuotationCode } from '../lib/codes';
import { randomToken } from '../lib/crypto';
import { calculateQuotation } from '../services/pricing';
import { emitToUser } from '../lib/socket';

const r = Router();
const MAX_AGENTS = 3;
const HOTEL = z.enum(['BUDGET', 'STANDARD', 'DELUXE_3_STAR', 'LUXURY_4_STAR', 'LUXURY_5_STAR', 'SWISS_CAMP', 'HOUSEBOAT']);

// ───────────── Staff: manage agents ─────────────
r.get(
  '/agents',
  requirePermission('agent.manage', 'agent.share'),
  ah(async (_req, res) => {
    const agents = await prisma.partnerAgent.findMany({ include: { user: { select: { id: true, email: true, isActive: true, lastLoginAt: true } } }, orderBy: { companyName: 'asc' } });
    const quotes = await prisma.agentQuote.groupBy({ by: ['partnerAgentId', 'status'], _count: true, _avg: { rating: true } });
    const shares = await prisma.enquiryShare.groupBy({ by: ['partnerAgentId'], _count: true });
    res.json(
      agents.map((a) => {
        const q = quotes.filter((x) => x.partnerAgentId === a.id);
        const submitted = q.reduce((s, x) => s + x._count, 0);
        const won = q.find((x) => x.status === 'SELECTED')?._count ?? 0;
        const rated = q.filter((x) => x._avg.rating !== null);
        return {
          ...a,
          stats: {
            shared: shares.find((s) => s.partnerAgentId === a.id)?._count ?? 0,
            quoted: submitted,
            won,
            winRate: submitted ? round2((won / submitted) * 100) : 0,
            avgRating: rated.length ? round2(rated.reduce((s, x) => s + (x._avg.rating ?? 0), 0) / rated.length) : null,
          },
        };
      }),
    );
  }),
);

const agentSchema = z.object({
  companyName: z.string().min(2).max(160),
  contactName: z.string().min(2).max(120),
  email: z.string().email().max(200),
  phone: z.string().max(30).optional().nullable(),
  city: z.string().max(100).optional().nullable(),
  specialities: z.array(z.string()).default([]),
  isActive: z.boolean().optional(),
  password: z.string().min(10).max(100).optional(),
});

r.post(
  '/agents',
  requirePermission('agent.manage'),
  validate(agentSchema),
  ah(async (req, res) => {
    const { password, ...b } = req.body as z.infer<typeof agentSchema>;
    const role = await prisma.role.findUniqueOrThrow({ where: { key: 'PARTNER_AGENT' } });
    const agent = await prisma.$transaction(async (tx) => {
      const a = await tx.partnerAgent.create({ data: { ...b, email: b.email.toLowerCase() } });
      if (password) await tx.user.create({ data: { name: b.contactName, email: b.email.toLowerCase(), phone: b.phone, passwordHash: await hashPassword(password), roleId: role.id, partnerAgentId: a.id, acceptsLeads: false } });
      return a;
    });
    await audit(req, 'CREATE', 'PartnerAgent', agent.id, { companyName: agent.companyName, portalLogin: !!password });
    res.status(201).json(agent);
  }),
);

r.patch(
  '/agents/:id',
  requirePermission('agent.manage'),
  validate(agentSchema.partial()),
  ah(async (req, res) => {
    const { password, ...b } = req.body as Partial<z.infer<typeof agentSchema>>;
    const a = await prisma.partnerAgent.update({ where: { id: req.params.id }, data: b, include: { user: true } });
    if (b.isActive !== undefined && a.user) await prisma.user.update({ where: { id: a.user.id }, data: { isActive: b.isActive } });
    if (password) {
      if (a.user) await prisma.user.update({ where: { id: a.user.id }, data: { passwordHash: await hashPassword(password) } });
      else {
        const role = await prisma.role.findUniqueOrThrow({ where: { key: 'PARTNER_AGENT' } });
        await prisma.user.create({ data: { name: a.contactName, email: a.email, phone: a.phone, passwordHash: await hashPassword(password), roleId: role.id, partnerAgentId: a.id, acceptsLeads: false } });
      }
    }
    res.json(a);
  }),
);

// ───────────── Staff: share & compare ─────────────
r.post(
  '/enquiries/:id/share',
  requirePermission('agent.share'),
  validate(z.object({ partnerAgentIds: z.array(z.string()).min(1).max(MAX_AGENTS) })),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    const existing = await prisma.enquiryShare.findMany({ where: { enquiryId: e.id, status: { not: 'WITHDRAWN' } } });
    const newIds = (req.body.partnerAgentIds as string[]).filter((id) => !existing.some((s) => s.partnerAgentId === id));
    if (existing.length + newIds.length > MAX_AGENTS) throw badRequest(`An enquiry can be shared with at most ${MAX_AGENTS} partner agents`);
    const agents = await prisma.partnerAgent.findMany({ where: { id: { in: newIds }, isActive: true }, include: { user: true } });
    for (const a of agents) {
      await prisma.enquiryShare.upsert({
        where: { enquiryId_partnerAgentId: { enquiryId: e.id, partnerAgentId: a.id } },
        create: { enquiryId: e.id, partnerAgentId: a.id, sharedById: req.user!.id },
        update: { status: 'SHARED', sharedAt: new Date(), sharedById: req.user!.id },
      });
      if (a.user) {
        await notify(a.user.id, { type: 'AGENT_SHARE', title: `New requirement ${e.code} shared with you`, link: `/portal/enquiries/${e.id}` });
        emitToUser(a.user.id, 'portal:share', { enquiryId: e.id });
      }
    }
    await logActivity({ type: 'AGENT_SHARE', title: `Shared with ${agents.map((a) => a.companyName).join(', ')} for quotes`, enquiryId: e.id, userId: req.user!.id });
    res.json({ shared: agents.length });
  }),
);

r.post(
  '/enquiries/:id/share/:agentId/withdraw',
  requirePermission('agent.share'),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    await prisma.enquiryShare.updateMany({ where: { enquiryId: e.id, partnerAgentId: req.params.agentId }, data: { status: 'WITHDRAWN' } });
    res.json({ ok: true });
  }),
);

r.get(
  '/enquiries/:id/agent-quotes',
  requirePermission('agent.share'),
  ah(async (req, res) => {
    const e = await assertEnquiryAccess(req, req.params.id);
    const [shares, quotes] = await Promise.all([
      prisma.enquiryShare.findMany({ where: { enquiryId: e.id }, include: { partnerAgent: true } }),
      prisma.agentQuote.findMany({ where: { enquiryId: e.id }, include: { partnerAgent: true, quotation: { select: { id: true, code: true, version: true } } }, orderBy: { totalAmount: 'asc' } }),
    ]);
    res.json(serialize({ shares, quotes }));
  }),
);

r.post(
  '/agent-quotes/:id/rate',
  requirePermission('agent.share'),
  validate(z.object({ rating: z.coerce.number().int().min(1).max(5) })),
  ah(async (req, res) => {
    const q = await prisma.agentQuote.findUnique({ where: { id: req.params.id } });
    if (!q) throw notFound('Agent quote');
    await assertEnquiryAccess(req, q.enquiryId);
    res.json(await prisma.agentQuote.update({ where: { id: q.id }, data: { rating: req.body.rating } }));
  }),
);

/** Turn the chosen agent quote into a TravelBit quotation draft with our margin on top. */
r.post(
  '/agent-quotes/:id/select',
  requirePermission('agent.share'),
  validate(z.object({ markupPct: z.coerce.number().min(0).max(100).default(10) })),
  ah(async (req, res) => {
    const aq = await prisma.agentQuote.findUnique({ where: { id: req.params.id }, include: { partnerAgent: true, enquiry: { include: { package: true } } } });
    if (!aq) throw notFound('Agent quote');
    const e = await assertEnquiryAccess(req, aq.enquiryId);
    // A second click would draft a duplicate quotation version from the same agent quote.
    if (aq.status === 'SELECTED') throw badRequest('This agent quote has already been selected');
    const tax = await getSetting('tax');
    const qs = await getSetting('quotation');
    const isInternational = !!aq.enquiry.package?.isInternational;
    const items = [{ type: 'OTHER' as const, description: `${aq.enquiry.package?.name || aq.enquiry.packageInterest || 'Tour package'} – land package${aq.hotelCategory ? ` (${aq.hotelCategory.replace(/_/g, ' ').toLowerCase()})` : ''}${aq.vehicle ? `, ${aq.vehicle}` : ''}`, quantity: 1, unitCost: num(aq.totalAmount), unitSell: null }];
    const calc = calculateQuotation({ items, markupPct: req.body.markupPct, gstPct: tax.gstPct, tcsPct: tax.tcsPct, isInternational, applyTcs: tax.tcsAppliesToInternational });
    const q = await prisma.$transaction(async (tx) => {
      const last = await tx.quotation.findFirst({ where: { enquiryId: e.id }, orderBy: { version: 'desc' } });
      const created = await tx.quotation.create({
        data: {
          code: last?.code ?? (await nextQuotationCode(tx)),
          version: (last?.version ?? 0) + 1,
          enquiryId: e.id,
          packageId: aq.enquiry.packageId,
          title: aq.enquiry.package?.name || aq.enquiry.packageInterest || 'Custom holiday',
          adults: aq.enquiry.adults || aq.enquiry.paxCount || 2,
          children: aq.enquiry.children || 0,
          hotelCategory: aq.hotelCategory,
          departureCity: aq.enquiry.departureCity,
          isInternational,
          markupPct: req.body.markupPct,
          subtotalCost: calc.subtotalCost,
          subtotalSell: calc.subtotalSell,
          taxableAmount: calc.taxableAmount,
          gstPct: tax.gstPct,
          gstAmount: calc.gstAmount,
          tcsPct: calc.tcsPct,
          tcsAmount: calc.tcsAmount,
          grandTotal: calc.grandTotal,
          marginAmount: calc.marginAmount,
          inclusions: aq.inclusions,
          exclusions: aq.exclusions,
          itinerary: aq.itinerary ? (aq.itinerary.split(/\n+/).filter(Boolean).map((line, i) => ({ dayNumber: i + 1, title: line.replace(/^day\s*\d+\s*[:.-]\s*/i, '').slice(0, 200) })) as object) : undefined,
          paymentTerms: qs.paymentTerms,
          terms: qs.terms,
          validUntil: new Date(Date.now() + qs.validityDays * 86_400_000),
          viewToken: randomToken(24),
          createdById: req.user!.id,
          sourceAgentQuoteId: aq.id,
          items: { create: items.map((it, i) => ({ ...it, unitSell: calc.items[i].unitSell, totalCost: calc.items[i].totalCost, totalSell: calc.items[i].totalSell, sortOrder: i })) },
        },
      });
      await tx.agentQuote.update({ where: { id: aq.id }, data: { status: 'SELECTED' } });
      await tx.agentQuote.updateMany({ where: { enquiryId: e.id, id: { not: aq.id }, status: 'SUBMITTED' }, data: { status: 'REJECTED' } });
      return created;
    });
    await logActivity({ type: 'AGENT_QUOTE_SELECTED', title: `Selected ${aq.partnerAgent.companyName}'s quote → ${q.code} v${q.version} (+${req.body.markupPct}% margin)`, enquiryId: e.id, userId: req.user!.id });
    res.status(201).json(serialize(q));
  }),
);

// ───────────── Partner agent portal ─────────────
const portal = Router();
portal.use(requirePermission('agent.portal'));
portal.use((req, _res, next) => (req.user!.partnerAgentId ? next() : next(forbidden('No partner agency linked to this login'))));

/** What an agent may see: the requirement, never the customer's identity or contact details. */
const anonymised = {
  id: true,
  code: true,
  createdAt: true,
  packageInterest: true,
  travelDateText: true,
  travelMonth: true,
  paxCount: true,
  groupSize: true,
  adults: true,
  children: true,
  seniors: true,
  departureCity: true,
  hotelCategory: true,
  packageTypePref: true,
  budget: true,
  specialRequirements: true,
  destination: { select: { name: true } },
  package: { select: { name: true, nights: true, days: true } },
} as const;

portal.get(
  '/enquiries',
  ah(async (req, res) => {
    const shares = await prisma.enquiryShare.findMany({
      where: { partnerAgentId: req.user!.partnerAgentId!, status: { not: 'WITHDRAWN' } },
      include: { enquiry: { select: anonymised } },
      orderBy: { sharedAt: 'desc' },
    });
    const myQuotes = await prisma.agentQuote.findMany({ where: { partnerAgentId: req.user!.partnerAgentId! }, select: { enquiryId: true, status: true, totalAmount: true } });
    res.json(serialize(shares.map((s) => ({ shareStatus: s.status, sharedAt: s.sharedAt, enquiry: s.enquiry, myQuote: myQuotes.find((q) => q.enquiryId === s.enquiryId) ?? null }))));
  }),
);

async function portalShare(req: import('express').Request, enquiryId: string) {
  const s = await prisma.enquiryShare.findUnique({ where: { enquiryId_partnerAgentId: { enquiryId, partnerAgentId: req.user!.partnerAgentId! } } });
  if (!s || s.status === 'WITHDRAWN') throw notFound('Requirement');
  return s;
}

portal.get(
  '/enquiries/:id',
  ah(async (req, res) => {
    const s = await portalShare(req, req.params.id);
    const enquiry = await prisma.enquiry.findUnique({ where: { id: req.params.id }, select: anonymised });
    const myQuote = await prisma.agentQuote.findUnique({ where: { enquiryId_partnerAgentId: { enquiryId: req.params.id, partnerAgentId: req.user!.partnerAgentId! } } });
    res.json(serialize({ shareStatus: s.status, enquiry, myQuote }));
  }),
);

const agentQuoteSchema = z.object({
  totalAmount: z.coerce.number().positive().max(100_000_000),
  hotelCategory: HOTEL.optional().nullable(),
  vehicle: z.string().max(120).optional().nullable(),
  inclusions: z.array(z.string().max(300)).max(40).default([]),
  exclusions: z.array(z.string().max(300)).max(40).default([]),
  itinerary: z.string().max(8000).optional().nullable(),
  validUntil: z.coerce.date().optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
});

portal.post(
  '/enquiries/:id/quote',
  validate(agentQuoteSchema),
  ah(async (req, res) => {
    const s = await portalShare(req, req.params.id);
    const existing = await prisma.agentQuote.findUnique({ where: { enquiryId_partnerAgentId: { enquiryId: req.params.id, partnerAgentId: req.user!.partnerAgentId! } } });
    if (existing && existing.status !== 'SUBMITTED') throw badRequest('This requirement has already been decided');
    const q = await prisma.agentQuote.upsert({
      where: { enquiryId_partnerAgentId: { enquiryId: req.params.id, partnerAgentId: req.user!.partnerAgentId! } },
      create: { ...req.body, enquiryId: req.params.id, partnerAgentId: req.user!.partnerAgentId! },
      update: { ...req.body, submittedAt: new Date() },
    });
    await prisma.enquiryShare.update({ where: { id: s.id }, data: { status: 'QUOTED' } });
    const e = await prisma.enquiry.findUnique({ where: { id: req.params.id }, select: { code: true, assignedToId: true } });
    const agent = await prisma.partnerAgent.findUnique({ where: { id: req.user!.partnerAgentId! } });
    await logActivity({ type: 'AGENT_QUOTE', title: `${agent?.companyName} quoted ₹${num(q.totalAmount).toLocaleString('en-IN')}`, enquiryId: req.params.id });
    if (e?.assignedToId) await notify(e.assignedToId, { type: 'AGENT_QUOTE', title: `Agent quote received on ${e.code}`, body: agent?.companyName, link: `/enquiries/${req.params.id}?tab=agents` });
    res.status(existing ? 200 : 201).json(serialize(q));
  }),
);

portal.post(
  '/enquiries/:id/decline',
  ah(async (req, res) => {
    const s = await portalShare(req, req.params.id);
    await prisma.enquiryShare.update({ where: { id: s.id }, data: { status: 'DECLINED' } });
    res.json({ ok: true });
  }),
);

export { portal as portalRouter };
export default r;
