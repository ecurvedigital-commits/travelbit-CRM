/** Facts a rule's conditions are evaluated against, gathered once per event. */
import type { Channel, Customer, Enquiry } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { num } from '../../lib/money';
import type { Settings } from '../../lib/settings';
import { isInsideOfficeHours } from './conditions';
import type { Facts } from './conditions';
import type { EventCtx } from './types';
import { redactPII } from './log';

/** The channel the customer reached us on (where a reply belongs). */
export async function originChannel(
  e: Pick<Enquiry, 'source' | 'formName'> | null,
  c: Pick<Customer, 'id' | 'phone' | 'whatsapp' | 'email'> | null,
): Promise<Channel | null> {
  if (e?.source === 'WHATSAPP') return 'WHATSAPP';
  if (e?.formName === 'Instagram DM') return 'INSTAGRAM';
  if (e?.formName === 'Messenger chat') return 'MESSENGER';
  if (e?.source === 'EMAIL' && e.formName === 'Email') return 'EMAIL';
  if (c) {
    const last = await prisma.message.findFirst({ where: { direction: 'INBOUND', conversation: { customerId: c.id }, channel: { in: ['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER'] } }, orderBy: { createdAt: 'desc' }, select: { channel: true } });
    if (last) return last.channel;
    if (c.whatsapp || c.phone) return 'WHATSAPP';
    if (c.email) return 'EMAIL';
  }
  return null;
}

export async function buildFacts(ctx: EventCtx, a: Settings['automation']): Promise<Facts> {
  const facts: Facts = { insideOfficeHours: isInsideOfficeHours(new Date(), a.officeHours), entityType: ctx.entityType };
  const enquiry = ctx.enquiryId ? await prisma.enquiry.findUnique({ where: { id: ctx.enquiryId }, include: { destination: { select: { slug: true, region: true } }, customer: true } }) : null;
  const customerId = ctx.customerId ?? enquiry?.customerId ?? null;
  const customer = enquiry?.customer ?? (customerId ? await prisma.customer.findUnique({ where: { id: customerId } }) : null);
  if (enquiry) {
    Object.assign(facts, {
      source: enquiry.source,
      status: enquiry.status,
      priority: enquiry.priority,
      destinationSlug: enquiry.destination?.slug,
      region: enquiry.destination?.region,
      budget: enquiry.budget ? num(enquiry.budget) : undefined,
      paxCount: enquiry.paxCount ?? undefined,
      leadTier: enquiry.leadTier ?? undefined,
      leadScore: enquiry.leadScore ?? undefined,
      formName: enquiry.formName ?? undefined,
      assigned: !!enquiry.assignedToId,
      hasOpenEnquiry: ['NEW', 'CONTACTED', 'REQUIREMENT_GATHERED', 'QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING'].includes(enquiry.status),
    });
  }
  if (customer) {
    Object.assign(facts, {
      hasPhone: !!(customer.phone || customer.whatsapp),
      hasEmail: !!customer.email,
      marketingOptIn: customer.marketingOptIn,
      optedOut: !!customer.optOutAt,
    });
  }
  if (enquiry || customer) facts.originChannel = (await originChannel(enquiry, customer)) ?? undefined;
  if (facts.channel === undefined) facts.channel = facts.originChannel;
  if (ctx.bookingId) {
    const b = await prisma.booking.findUnique({ where: { id: ctx.bookingId }, include: { package: { include: { destination: { select: { slug: true, region: true } } } } } });
    if (b)
      Object.assign(facts, {
        bookingStatus: b.status,
        paymentStatus: b.paymentStatus,
        totalAmount: num(b.totalAmount),
        balanceAmount: num(b.balanceAmount),
        destinationSlug: facts.destinationSlug ?? b.package?.destination.slug,
        region: facts.region ?? b.package?.destination.region,
      });
  }
  for (const [k, v] of Object.entries(ctx.facts ?? {})) {
    if (k === 'rawText') continue; // never stored: used in memory by system handlers only
    facts[k] = typeof v === 'string' ? redactPII(v).slice(0, 2000) : v;
  }
  if (ctx.facts?.channel) facts.channel = ctx.facts.channel;
  return facts;
}
