import { prisma } from '../lib/prisma';
import { nextQuotationCode } from '../lib/codes';
import { randomToken } from '../lib/crypto';
import { num } from '../lib/money';
import { logActivity } from '../lib/audit';
import { getSetting } from '../lib/settings';

function parseTravelDate(text?: string | null): Date | null {
  if (!text) return null;
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/**
 * Ensures an enquiry marked QUOTE_SENT with a budget has at least one SENT quotation
 * built from its client details, destination/package, travel date, pax, and budget.
 */
export async function ensureQuotationForQuoteSent(enquiryId: string, actorUserId?: string | null) {
  const enquiry = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    include: {
      destination: { select: { name: true } },
      package: { select: { id: true, name: true, isInternational: true, inclusions: true, exclusions: true } },
      quotations: { where: { deletedAt: null }, select: { id: true }, take: 1 },
    },
  });
  if (!enquiry || enquiry.deletedAt || enquiry.status !== 'QUOTE_SENT' || enquiry.quotations.length > 0) return null;
  const budget = num(enquiry.budget);
  if (budget <= 0) return null;

  let createdById = enquiry.assignedToId ?? actorUserId ?? null;
  if (!createdById) {
    const fallback = await prisma.user.findFirst({ where: { isActive: true, deletedAt: null }, select: { id: true } });
    createdById = fallback?.id ?? null;
  }
  if (!createdById) return null;

  const qs = await getSetting('quotation');
  const adults = (enquiry.adults || 0) + (enquiry.seniors || 0) || enquiry.paxCount || 2;
  const children = enquiry.children || 0;
  const travelStart = enquiry.travelDate ?? parseTravelDate(enquiry.travelDateText);
  const title = enquiry.package?.name || enquiry.packageInterest || (enquiry.destination ? `${enquiry.destination.name} holiday package` : 'Custom holiday');
  const desc = [title, enquiry.departureCity, enquiry.hotelCategory].filter(Boolean).join(' · ') || title;
  const code = await nextQuotationCode();

  const q = await prisma.quotation.create({
    data: {
      code,
      enquiryId: enquiry.id,
      version: 1,
      packageId: enquiry.packageId,
      title,
      travelStart,
      adults,
      children,
      hotelCategory: enquiry.hotelCategory,
      departureCity: enquiry.departureCity,
      isInternational: enquiry.package?.isInternational ?? false,
      subtotalCost: 0,
      subtotalSell: budget,
      taxableAmount: budget,
      gstPct: 0,
      gstAmount: 0,
      grandTotal: budget,
      marginAmount: budget,
      inclusions: enquiry.package?.inclusions ?? [],
      exclusions: enquiry.package?.exclusions ?? [],
      paymentTerms: qs.paymentTerms,
      terms: qs.terms,
      validUntil: new Date(Date.now() + 15 * 86_400_000),
      status: 'SENT',
      approvalStatus: 'NOT_REQUIRED',
      sentAt: enquiry.updatedAt,
      sentVia: [],
      viewToken: randomToken(18),
      createdById,
      items: {
        create: [{ type: 'OTHER', description: desc, quantity: 1, unitCost: 0, unitSell: budget, sortOrder: 0 }],
      },
    },
  });

  await logActivity({
    type: 'QUOTE_CREATED',
    title: `Quotation ${q.code} v1 auto-built from enquiry budget`,
    enquiryId: enquiry.id,
    customerId: enquiry.customerId,
    userId: createdById,
  });

  return q;
}

/** Backfills SENT quotations for existing QUOTE_SENT enquiries that have a budget but no quotation yet. */
export async function backfillQuoteSentQuotations(actorUserId?: string | null) {
  const missing = await prisma.enquiry.findMany({
    where: {
      status: 'QUOTE_SENT',
      deletedAt: null,
      budget: { gt: 0 },
      quotations: { none: { deletedAt: null } },
    },
    select: { id: true },
    take: 100,
  });
  for (const e of missing) {
    await ensureQuotationForQuoteSent(e.id, actorUserId).catch(() => null);
  }
}
