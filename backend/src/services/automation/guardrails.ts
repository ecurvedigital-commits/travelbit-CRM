/**
 * Outbound safety checks for automated customer messages. The pure functions decide; the
 * async helpers only gather the counts they need. Order of checks in deliver.ts:
 * kill switch → consent/opt-out → quiet hours → rate caps → 24-hour window / template.
 */
import type { Channel } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { IST, addDaysToKey, zonedParts, zonedToUtc } from './time';
import { deferForQuietHours, type QuietHours } from './conditions';

/**
 * TRANSACTIONAL: receipts, vouchers, trip logistics, payment/refund notices, urgent alerts – always allowed.
 * SERVICE: replies and follow-ups about the customer's own enquiry – blocked once they opt out.
 * MARKETING: wishes, referral offers, revival and launch campaigns – need marketing consent.
 */
export type MessageCategory = 'TRANSACTIONAL' | 'SERVICE' | 'MARKETING';

export const WINDOW_MS = 24 * 3_600_000;

export class DeferError extends Error {
  constructor(
    public until: Date,
    public code: string,
  ) {
    super(`Deferred (${code}) until ${until.toISOString()}`);
  }
}

export type Decision = { ok: true } | { ok: false; code: string; reason: string };

export function consentDecision(
  category: MessageCategory,
  customer: { marketingOptIn: boolean; optOutAt: Date | null },
  urgent = false,
): Decision {
  if (category === 'TRANSACTIONAL' || urgent) return { ok: true };
  if (customer.optOutAt) return { ok: false, code: 'OPTED_OUT', reason: 'Customer opted out of messages' };
  if (category === 'MARKETING' && !customer.marketingOptIn) return { ok: false, code: 'NO_MARKETING_CONSENT', reason: 'No marketing consent (marketingOptIn is off)' };
  return { ok: true };
}

/** Meta's customer-service window: 24 hours from the customer's last inbound message. */
export function windowState(lastInboundAt: Date | null | undefined, now = new Date()) {
  if (!lastInboundAt) return { open: false, expiresAt: null as Date | null };
  const expiresAt = new Date(lastInboundAt.getTime() + WINDOW_MS);
  return { open: expiresAt > now, expiresAt };
}

export type SendPlan = { mode: 'FREEFORM' } | { mode: 'TEMPLATE'; templateName: string } | { mode: 'SKIP'; code: string; reason: string };

/** How a message may go out on a channel given the window and the approved template. */
export function planChannelSend(channel: Channel, windowOpen: boolean, waTemplateName?: string | null): SendPlan {
  if (channel === 'EMAIL') return { mode: 'FREEFORM' };
  if (windowOpen) return { mode: 'FREEFORM' };
  if (channel === 'WHATSAPP') {
    if (waTemplateName?.trim()) return { mode: 'TEMPLATE', templateName: waTemplateName.trim() };
    return { mode: 'SKIP', code: 'SKIPPED_OUTSIDE_24H_WINDOW', reason: 'Outside the 24-hour WhatsApp window and no approved template is mapped (waTemplateName)' };
  }
  return { mode: 'SKIP', code: 'SKIPPED_OUTSIDE_24H_WINDOW', reason: `Outside the 24-hour ${channel === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} window: Meta allows no promotional or freeform message` };
}

export interface RateInput {
  category: MessageCategory;
  urgent: boolean;
  channel: Channel;
  customerSentToday: number;
  maxPerCustomerPerDay: number;
  globalWhatsAppLastHour: number;
  maxGlobalWhatsAppPerHour: number;
  now: Date;
  tz?: string;
}

/** Null = send now; otherwise when to retry. Per-customer cap spares transactional messages. */
export function rateDeferral(r: RateInput): { until: Date; code: string } | null {
  if (r.urgent) return null;
  const tz = r.tz || IST;
  if (r.category !== 'TRANSACTIONAL' && r.maxPerCustomerPerDay > 0 && r.customerSentToday >= r.maxPerCustomerPerDay) {
    const tomorrow = addDaysToKey(zonedParts(r.now, tz).dateKey, 1);
    return { until: zonedToUtc(tomorrow, '09:30', tz), code: 'CUSTOMER_DAILY_CAP' };
  }
  if (r.channel === 'WHATSAPP' && r.maxGlobalWhatsAppPerHour > 0 && r.globalWhatsAppLastHour >= r.maxGlobalWhatsAppPerHour) {
    return { until: new Date(r.now.getTime() + 10 * 60_000), code: 'GLOBAL_HOURLY_CAP' };
  }
  return null;
}

export function quietDeferral(now: Date, q: QuietHours, urgent: boolean, respectQuietHours = true, tz = IST) {
  if (urgent || !respectQuietHours) return null;
  return deferForQuietHours(now, q, tz);
}

// ───────────── counts (DB) ─────────────

const automationMeta = { path: ['automation'], equals: true } as const;

export async function customerAutomationSendsToday(customerId: string, now = new Date(), tz = IST) {
  const start = zonedToUtc(zonedParts(now, tz).dateKey, '00:00', tz);
  return prisma.message.count({ where: { direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] }, createdAt: { gte: start }, conversation: { customerId }, meta: automationMeta } });
}

export async function globalWhatsAppAutomationLastHour(now = new Date()) {
  return prisma.message.count({ where: { direction: 'OUTBOUND', channel: 'WHATSAPP', status: { in: ['SENT', 'DELIVERED', 'READ'] }, createdAt: { gte: new Date(now.getTime() - 3_600_000) }, meta: automationMeta } });
}

/** Latest inbound on that channel: Customer.lastInboundAt (any chat channel) is a fast upper bound. */
export async function lastInboundAt(customerId: string, channel: Channel): Promise<Date | null> {
  const m = await prisma.message.findFirst({ where: { direction: 'INBOUND', channel, conversation: { customerId } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  return m?.createdAt ?? null;
}
