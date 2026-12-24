/**
 * Quotation draft planner (Quotation builder → "AI Draft Quote").
 * Gemini plans 1 or 3 tiers from the enquiry and the matching catalogue packages; without
 * Gemini (or when it fails) the catalogue package prices are used directly. The result is
 * only a plan – the route prices it with calculateQuotation() and saves it as a DRAFT.
 */
import type { Enquiry, HotelCategory, ServiceType } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { num, round2 } from '../../../lib/money';
import { badRequest } from '../../../lib/http';
import { matchPackage } from '../../enquiry.service';
import { generateQuotationDraft } from '../gemini';

export interface PlannedItem {
  type: ServiceType;
  description: string;
  dayNumber?: number | null;
  quantity: number;
  unitCost: number;
  unitSell?: number | null;
}
export interface DraftTier {
  name: string;
  hotelCategory?: HotelCategory | null;
  items: PlannedItem[];
}
export interface QuotationPlan {
  source: 'ai' | 'catalogue';
  aiReason: string | null;
  title: string;
  packageId: string | null;
  adults: number;
  children: number;
  isInternational: boolean;
  itinerary: { dayNumber: number; title: string; description?: string | null; overnightAt?: string | null; meals?: string | null }[];
  inclusions: string[];
  exclusions: string[];
  tiers: DraftTier[];
  warnings: string[];
}

const TIER_HOTEL: Record<string, HotelCategory> = { Budget: 'STANDARD', Standard: 'DELUXE_3_STAR', Premium: 'LUXURY_4_STAR' };

async function candidatePackages(enquiry: Enquiry, packageId?: string | null) {
  const include = { itineraryDays: { orderBy: { dayNumber: 'asc' as const } }, prices: { include: { packageType: true, departureCity: true } }, destination: { select: { name: true } } };
  const ids = new Set<string>();
  if (packageId) ids.add(packageId);
  if (enquiry.packageId) ids.add(enquiry.packageId);
  if (!ids.size && enquiry.packageInterest) {
    const m = await matchPackage(enquiry.packageInterest, enquiry.destinationId);
    if (m) ids.add(m.id);
  }
  const chosen = ids.size ? await prisma.package.findMany({ where: { id: { in: [...ids] }, deletedAt: null }, include }) : [];
  const more = enquiry.destinationId
    ? await prisma.package.findMany({ where: { destinationId: enquiry.destinationId, isActive: true, deletedAt: null, id: { notIn: [...ids] } }, include, take: 4, orderBy: { startingPrice: 'asc' } })
    : [];
  return [...chosen, ...more].slice(0, 5);
}

/** Per-person price ladder for one package: real package-type prices first, else an estimate. */
function priceLadder(p: Awaited<ReturnType<typeof candidatePackages>>[number], departureCity: string | null, tiers: boolean) {
  const prices = p.prices.filter((x) => !departureCity || !x.departureCity || x.departureCity.name.toLowerCase() === departureCity.toLowerCase());
  const byType = new Map<string, { label: string; pp: number }>();
  for (const x of prices.length ? prices : p.prices) {
    const pp = num(x.pricePerPerson);
    const cur = byType.get(x.packageTypeId);
    if (!cur || pp < cur.pp) byType.set(x.packageTypeId, { label: x.packageType.name, pp });
  }
  const sorted = [...byType.values()].sort((a, b) => a.pp - b.pp);
  const base = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)].pp : num(p.startingPrice);
  if (!tiers) return { rungs: [{ name: 'Standard', label: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)].label : 'Standard', pp: base, estimated: !sorted.length && !p.priceConfirmed }] };
  if (sorted.length >= 3) return { rungs: [{ name: 'Budget', ...sorted[0], estimated: false }, { name: 'Standard', ...sorted[Math.floor((sorted.length - 1) / 2)], estimated: false }, { name: 'Premium', ...sorted[sorted.length - 1], estimated: false }] };
  if (sorted.length === 2) return { rungs: [{ name: 'Budget', ...sorted[0], estimated: false }, { name: 'Standard', ...sorted[1], estimated: false }, { name: 'Premium', label: 'Premium', pp: round2(sorted[1].pp * 1.3), estimated: true }] };
  return {
    rungs: [
      { name: 'Budget', label: 'Budget', pp: round2(base * 0.85), estimated: true },
      { name: 'Standard', label: sorted[0]?.label ?? 'Standard', pp: base, estimated: !sorted.length && !p.priceConfirmed },
      { name: 'Premium', label: 'Premium', pp: round2(base * 1.35), estimated: true },
    ],
  };
}

export async function planQuotationDraft(enquiry: Enquiry, opts: { tiers: boolean; packageId?: string | null; instructions?: string }): Promise<QuotationPlan> {
  const adults = (enquiry.adults || 0) + (enquiry.seniors || 0) || enquiry.paxCount || 2;
  const children = enquiry.children || 0;
  const pax = adults + children;
  const packages = await candidatePackages(enquiry, opts.packageId);
  const primary = packages[0] ?? null;
  const warnings: string[] = [];

  const catalogue = packages.map((p) => ({
    id: p.id,
    name: p.name,
    destination: p.destination.name,
    nights: p.nights,
    days: p.days,
    startingPricePerPerson: num(p.startingPrice),
    priceConfirmed: p.priceConfirmed,
    prices: p.prices.slice(0, 12).map((x) => ({ type: x.packageType.name, departureCity: x.departureCity?.name ?? null, season: x.seasonLabel, pricePerPerson: num(x.pricePerPerson) })),
    inclusions: p.inclusions.slice(0, 15),
    itinerary: p.itineraryDays.slice(0, 15).map((d) => `${d.dayNumber}. ${d.title}`),
  }));

  let aiReason: string | null = null;
  {
    const res = await generateQuotationDraft({
      enquiry: {
        packageInterest: enquiry.packageInterest,
        travelDateText: enquiry.travelDateText,
        duration: enquiry.durationText,
        adults,
        children,
        seniors: enquiry.seniors,
        departureCity: enquiry.departureCity,
        budgetTotal: enquiry.budget ? num(enquiry.budget) : null,
        hotelCategory: enquiry.hotelCategory,
        specialRequirements: enquiry.specialRequirements,
      },
      catalogue,
      tiers: opts.tiers,
      instructions: opts.instructions,
    });
    if (res.ok) {
      const d = res.data;
      const wanted = opts.tiers ? ['Budget', 'Standard', 'Premium'] : ['Standard'];
      const tiers = d.tiers.slice(0, wanted.length).map((t, i) => ({ name: wanted[i] ?? t.name, hotelCategory: t.hotelCategory ?? TIER_HOTEL[wanted[i]] ?? null, items: t.items.map((it) => ({ ...it, quantity: it.quantity || 1 })) }));
      if (tiers.length === wanted.length) {
        warnings.push('AI draft – check every rate, hotel and date before sending.');
        return {
          source: 'ai',
          aiReason: null,
          title: d.title,
          packageId: primary?.id ?? null,
          adults,
          children,
          isInternational: primary?.isInternational ?? false,
          itinerary: d.itinerary.length ? d.itinerary : (primary?.itineraryDays ?? []).map(({ dayNumber, title, description, overnightAt, meals }) => ({ dayNumber, title, description, overnightAt, meals })),
          inclusions: d.inclusions.length ? d.inclusions : (primary?.inclusions ?? []),
          exclusions: d.exclusions.length ? d.exclusions : (primary?.exclusions ?? []),
          tiers,
          warnings,
        };
      }
      aiReason = 'Gemini returned fewer tiers than requested';
    } else aiReason = res.reason;
  }

  // Catalogue fallback
  if (!primary) throw badRequest(`No matching package in the catalogue${aiReason ? ` and AI is unavailable (${aiReason})` : ''} – build this quotation manually`);
  const ladder = priceLadder(primary, enquiry.departureCity, opts.tiers);
  if (ladder.rungs.some((r) => r.estimated)) warnings.push('Some tier prices are estimates from the website "starts from" price – confirm with suppliers.');
  if (aiReason) warnings.push(`AI not used: ${aiReason}`);
  return {
    source: 'catalogue',
    aiReason,
    title: primary.name,
    packageId: primary.id,
    adults,
    children,
    isInternational: primary.isInternational,
    itinerary: primary.itineraryDays.map(({ dayNumber, title, description, overnightAt, meals }) => ({ dayNumber, title, description, overnightAt, meals })),
    inclusions: primary.inclusions,
    exclusions: primary.exclusions,
    tiers: ladder.rungs.map((r) => ({
      name: r.name,
      hotelCategory: opts.tiers ? TIER_HOTEL[r.name] : (enquiry.hotelCategory ?? null),
      items: [{ type: 'OTHER' as ServiceType, description: `${primary.name} – ${r.label} package (per person)${r.estimated ? ' [estimate]' : ''}`, quantity: pax, unitCost: 0, unitSell: r.pp }],
    })),
    warnings,
  };
}
