/**
 * Phase 1 – sales, lead intake and pipeline automations.
 *   welcome / off-hours reply (rules + SEND_TEMPLATE), follow-up tasks on status changes,
 *   quotation drip Day 1/3/7 (auto-cancelled on reply / status change / new version),
 *   quote viewed + expiry reminders, untouched-lead escalation and reassignment,
 *   cold-lead revival + auto-archive, seasonal re-engagement.
 */
import type { Channel, EnquiryStatus } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { getSetting } from '../../../lib/settings';
import { OPEN_STATUSES } from '../../assignment.service';
import { cancelScheduledActions, enqueueScheduledAction } from '../queue';
import { registerJob, registerSystemHandler, registerWorkflow } from '../registry';
import { processEvent, isRuleActive } from '../rulesEngine';
import { loadRefs } from '../context';
import { resolveChannels, sendForCtx } from '../actions';
import { automationActivity, createTask } from '../staff';
import { addDaysToKey, dateKey } from '../time';
import { registerDailyScan } from '../daily';
import { promisedFollowUp } from './followups';
import { ackIn, customerLanguage } from '../language';
import type { ExecCtx, JobOutcome } from '../types';

const TERMINAL: EnquiryStatus[] = ['BOOKED', 'LOST', 'NOT_INTERESTED', 'INVALID'];

// ───────────── invariants: cancel stale jobs ─────────────

/** A customer reply stops every pending quote drip and lost follow-up on their enquiries. */
registerSystemHandler('MESSAGE_RECEIVED', async (ctx) => {
  if (!ctx.customerId) return;
  const open = await prisma.enquiry.findMany({ where: { customerId: ctx.customerId, deletedAt: null, status: { in: [...OPEN_STATUSES] } }, select: { id: true } });
  for (const e of open) await cancelScheduledActions({ entityType: 'Enquiry', entityId: e.id, actionTypes: ['QUOTE_DRIP'], reason: 'Customer replied' });
  const lost = await prisma.enquiry.findMany({ where: { customerId: ctx.customerId, deletedAt: null, status: 'LOST' }, select: { id: true } });
  for (const e of lost) await cancelScheduledActions({ entityType: 'Enquiry', entityId: e.id, actionTypes: ['LOST_FOLLOWUP'], reason: 'Customer replied' });
});

/** A status change stops drips (except the move into QUOTE_SENT that starts them); a closed lead stops everything. */
registerSystemHandler('ENQUIRY_STATUS_CHANGED', async (ctx, facts) => {
  if (!ctx.enquiryId) return;
  const to = String(facts.statusTo ?? '');
  const from = String(facts.statusFrom ?? '');
  if (TERMINAL.includes(to as EnquiryStatus)) {
    await cancelScheduledActions({ entityType: 'Enquiry', entityId: ctx.enquiryId, reason: `Enquiry moved to ${to}` });
    return;
  }
  if (to !== 'QUOTE_SENT') await cancelScheduledActions({ entityType: 'Enquiry', entityId: ctx.enquiryId, actionTypes: ['QUOTE_DRIP'], reason: `Status ${from} → ${to}` });
  if (to !== 'LOST') await cancelScheduledActions({ entityType: 'Enquiry', entityId: ctx.enquiryId, actionTypes: ['LOST_FOLLOWUP'], reason: `Status ${from} → ${to}` });
});

// ───────────── quotation drip ─────────────

function dripTemplate(index: number) {
  return index === 0 ? 'quote_drip_day1' : index === 1 ? 'quote_drip_day3' : 'quote_drip_day7';
}

registerWorkflow('scheduleQuoteDrip', async (_p, ctx) => {
  if (!ctx.quotationId) return { status: 'SKIPPED', summary: 'No quotation' };
  const q = await prisma.quotation.findUnique({ where: { id: ctx.quotationId } });
  if (!q || q.deletedAt || !['SENT', 'VIEWED'].includes(q.status)) return { status: 'SKIPPED', summary: 'Quotation is not open' };
  // a new version replaces the previous version's drip
  const replaced = await cancelScheduledActions({ entityType: 'Enquiry', entityId: q.enquiryId, actionTypes: ['QUOTE_DRIP'], exceptKeyPrefix: `drip:quote:${q.id}:`, reason: `Superseded by ${q.code} v${q.version}` });
  const { drip } = await getSetting('automation');
  const base = q.sentAt ?? new Date();
  const days = [...new Set(drip.quoteFollowUpDays.map(Number).filter((d) => d > 0 && d < 90))].sort((a, b) => a - b);
  let n = 0;
  for (const [i, d] of days.entries()) {
    const { created } = await enqueueScheduledAction({
      key: `drip:quote:${q.id}:day${d}`,
      actionType: 'QUOTE_DRIP',
      entityType: 'Enquiry',
      entityId: q.enquiryId,
      ruleId: ctx.rule?.id,
      runAt: new Date(base.getTime() + d * 86_400_000),
      payload: { trigger: 'QUOTATION_SENT', quotationId: q.id, day: d, template: dripTemplate(i) },
    });
    if (created) n++;
  }
  return { status: n || replaced ? 'DONE' : 'SKIPPED', summary: `Drip scheduled: day ${days.join(', ')}${replaced ? ` (replaced ${replaced} from an older version)` : ''}` };
});

registerJob('QUOTE_DRIP', async (sa, opts): Promise<JobOutcome> => {
  const p = sa.payload as { quotationId: string; day: number; template: string };
  const q = await prisma.quotation.findUnique({ where: { id: p.quotationId }, include: { enquiry: true } });
  const skip = (summary: string): JobOutcome => ({ status: 'SKIPPED', summary: `Drip day ${p.day}: ${summary}`, trigger: 'QUOTATION_SENT' });
  if (!q || q.deletedAt) return skip('quotation deleted');
  if (!['SENT', 'VIEWED'].includes(q.status)) return skip(`quotation is ${q.status.toLowerCase()}`);
  if (q.validUntil && q.validUntil < new Date()) return skip('quotation expired');
  if (!['QUOTE_SENT', 'NEGOTIATION'].includes(q.enquiry.status)) return skip(`enquiry is ${q.enquiry.status.toLowerCase().replace(/_/g, ' ')}`);
  const newer = await prisma.quotation.findFirst({ where: { enquiryId: q.enquiryId, version: { gt: q.version }, deletedAt: null, status: { not: 'DRAFT' } } });
  if (newer) return skip(`a newer version (v${newer.version}) was sent`);
  if (q.enquiry.customerId && q.sentAt) {
    const replied = await prisma.message.findFirst({ where: { direction: 'INBOUND', createdAt: { gt: q.sentAt }, conversation: { customerId: q.enquiry.customerId } }, select: { id: true } });
    if (replied) return skip('customer replied');
  }
  const ctx: ExecCtx = { entityType: 'Enquiry', entityId: q.enquiryId, enquiryId: q.enquiryId, quotationId: q.id, customerId: q.enquiry.customerId, trigger: 'QUOTATION_SENT', rule: null, dryRun: opts.dryRun, facts: {}, scheduledActionId: sa.id, idempotencyKey: sa.idempotencyKey };
  const l = await loadRefs({ quotationId: q.id });
  const { originChannel } = await import('../facts');
  const channels = resolveChannels('ORIGIN', await originChannel(l.enquiry, l.customer));
  const out = await sendForCtx(ctx, { template: p.template, channels, category: 'SERVICE' }, l);
  const status = out.status === 'DONE' ? 'SUCCESS' : out.status === 'DRY_RUN' ? 'DRY_RUN' : out.status === 'NOT_SENT' ? 'FAILED' : 'SKIPPED';
  return { status, summary: `Drip day ${p.day}: ${out.summary}`, details: out.details, trigger: 'QUOTATION_SENT' };
});

// ───────────── missing phone: ask once, capture the reply ─────────────

registerWorkflow('askPhone', async (_p, ctx) => {
  const l = await loadRefs({ enquiryId: ctx.enquiryId, customerId: ctx.customerId });
  if (!l.customer || !l.enquiry) return { status: 'SKIPPED', summary: 'No enquiry / customer' };
  if (l.customer.phone || l.customer.whatsapp) return { status: 'SKIPPED', summary: 'Customer already has a phone number' };
  if (l.enquiry.phoneRequestedAt) return { status: 'SKIPPED', summary: 'Phone number already requested' };
  const origin = String(ctx.facts.originChannel ?? '');
  if (!['INSTAGRAM', 'MESSENGER', 'EMAIL'].includes(origin)) return { status: 'SKIPPED', summary: 'Not a social / email enquiry' };
  const out = await sendForCtx(ctx, { template: 'ask_phone', channels: [origin as 'INSTAGRAM'], category: 'SERVICE', respectQuietHours: false }, l);
  if (out.status === 'DONE') await prisma.enquiry.update({ where: { id: l.enquiry.id }, data: { phoneRequestedAt: new Date() } });
  return out;
});

const PHONE_IN_TEXT = /(?:\+?\d[\d\s().-]{8,16}\d)/g;

/** Finds a phone number in a reply, normalises it, and attaches / merges it safely. */
export async function capturePhoneFromText(customerId: string, text: string) {
  const { normalizePhone } = await import('../../../lib/phone');
  const candidates = text.match(PHONE_IN_TEXT) ?? [];
  const phone = candidates.map((c) => normalizePhone(c)).find((x): x is string => !!x);
  if (!phone) return null;
  const me = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!me || me.phone || me.whatsapp) return null;
  const existing = await prisma.customer.findFirst({ where: { OR: [{ phone }, { whatsapp: phone }], id: { not: customerId } } });
  if (!existing) {
    await prisma.customer.update({ where: { id: customerId }, data: { phone, whatsapp: phone } });
    await automationActivity({ title: `Phone number ${phone} captured from the customer's reply`, customerId });
    return { phone, mergedInto: null as string | null };
  }
  const { mergeCustomerInto } = await import('../merge');
  await mergeCustomerInto(customerId, existing.id);
  return { phone, mergedInto: existing.id };
}

registerSystemHandler('MESSAGE_RECEIVED', async (ctx, facts) => {
  // raw text lives only in memory (ctx.facts); stored facts are PII-redacted
  const raw = ctx.facts?.rawText;
  if (!ctx.customerId || typeof raw !== 'string' || facts.hasPhone) return;
  if (!(await isRuleActive('sales.ask_phone'))) return;
  const r = await capturePhoneFromText(ctx.customerId, raw);
  if (r) facts.hasPhone = true;
});

// ───────────── cold leads ─────────────

registerWorkflow('archiveLead', async (_p, ctx) => {
  if (!ctx.enquiryId) return { status: 'SKIPPED', summary: 'No enquiry' };
  const e = await prisma.enquiry.findUnique({ where: { id: ctx.enquiryId } });
  if (!e || !OPEN_STATUSES.includes(e.status as (typeof OPEN_STATUSES)[number])) return { status: 'SKIPPED', summary: 'Enquiry is no longer open' };
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: `Dry run: would archive ${e.code} as lost (not reachable)` };
  const { changeStatus } = await import('../../enquiry.service');
  await changeStatus(e.id, 'LOST', null, { lostReason: 'NOT_REACHABLE', lostNote: 'Auto-archived: no response after the revival message' });
  return { status: 'DONE', summary: `${e.code} archived as lost (no response)` };
});

// ───────────── scanners (called from jobs/index.ts) ─────────────

export async function scanQuotationExpiry() {
  const a = await getSetting('automation');
  if (!a.enabled) return;
  const until = new Date(Date.now() + a.quoteExpiryReminderHours * 3_600_000);
  const quotes = await prisma.quotation.findMany({
    where: { deletedAt: null, status: { in: ['SENT', 'VIEWED'] }, validUntil: { gt: new Date(), lte: until }, enquiry: { deletedAt: null, status: { in: ['QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING'] } } },
    select: { id: true, enquiryId: true, validUntil: true, enquiry: { select: { customerId: true } } },
    take: 100,
  });
  for (const q of quotes) {
    await processEvent('QUOTATION_EXPIRING', { entityType: 'Quotation', entityId: q.id, quotationId: q.id, enquiryId: q.enquiryId, customerId: q.enquiry.customerId, dedupeKey: `${q.id}:${q.validUntil!.toISOString()}` });
  }
}

export async function scanUntouchedEscalations() {
  const a = await getSetting('automation');
  if (!a.enabled) return;
  const h = Math.max(1, a.drip.untouchedEscalateHours);
  const now = Date.now();
  const leads = await prisma.enquiry.findMany({
    where: {
      deletedAt: null,
      isStub: false,
      status: { in: [...OPEN_STATUSES] },
      assignedToId: { not: null },
      lastActivityAt: { lt: new Date(now - h * 3_600_000) },
      createdAt: { gt: new Date(now - 30 * 86_400_000) },
      OR: [{ nextFollowUpAt: null }, { nextFollowUpAt: { lt: new Date() } }],
    },
    select: { id: true, customerId: true, lastActivityAt: true },
    orderBy: { lastActivityAt: 'asc' },
    take: 50,
  });
  for (const e of leads) {
    const hours = (now - e.lastActivityAt.getTime()) / 3_600_000;
    const stage = hours >= 2 * h ? 'reassign' : 'escalate';
    await processEvent('ENQUIRY_UNTOUCHED', { entityType: 'Enquiry', entityId: e.id, enquiryId: e.id, customerId: e.customerId, dedupeKey: `${e.id}:${e.lastActivityAt.getTime()}:${stage}`, facts: { stage, hoursUntouched: Math.round(hours) } });
  }
}

/** Daily: revival message for leads gone quiet, archive the ones still silent, seasonal re-engagement. */
export async function scanColdLeads() {
  const a = await getSetting('automation');
  const days = Math.max(3, a.drip.coldLeadArchiveDays);
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const cold = await prisma.enquiry.findMany({
    where: { deletedAt: null, isStub: false, status: { in: ['CONTACTED', 'REQUIREMENT_GATHERED', 'QUOTE_SENT', 'NEGOTIATION'] }, lastActivityAt: { lt: cutoff }, customerId: { not: null }, OR: [{ nextFollowUpAt: null }, { nextFollowUpAt: { lt: new Date() } }] },
    select: { id: true, customerId: true, lastActivityAt: true },
    take: 200,
  });
  for (const e of cold) {
    const revival = await prisma.scheduledAction.findFirst({ where: { idempotencyKey: { startsWith: `rule:sales.cold_revival:cold:${e.id}:` }, status: 'COMPLETED' }, orderBy: { completedAt: 'desc' } });
    if (!revival) {
      await processEvent('SCHEDULED_DAILY', { entityType: 'Enquiry', entityId: e.id, enquiryId: e.id, customerId: e.customerId, dedupeKey: `cold:${e.id}:${e.lastActivityAt.getTime()}`, facts: { scan: 'cold_revival' } });
    } else if (revival.completedAt && revival.completedAt < new Date(Date.now() - 7 * 86_400_000) && e.lastActivityAt < revival.completedAt) {
      await processEvent('SCHEDULED_DAILY', { entityType: 'Enquiry', entityId: e.id, enquiryId: e.id, customerId: e.customerId, dedupeKey: `archive:${e.id}`, facts: { scan: 'cold_archive' } });
    }
  }
  // seasonal re-engagement: plans postponed to next month
  const nextMonth = addDaysToKey(`${dateKey(new Date()).slice(0, 7)}-01`, 32).slice(0, 7);
  const postponed = await prisma.enquiry.findMany({ where: { deletedAt: null, status: 'LOST', lostReason: 'PLAN_POSTPONED', travelMonth: nextMonth, customerId: { not: null } }, select: { id: true, customerId: true }, take: 200 });
  for (const e of postponed) {
    await processEvent('SCHEDULED_DAILY', { entityType: 'Enquiry', entityId: e.id, enquiryId: e.id, customerId: e.customerId, dedupeKey: `reengage:${e.id}:${nextMonth}`, facts: { scan: 'seasonal_reengage', travelMonth: nextMonth } });
  }
}

registerDailyScan({ name: 'cold_leads', time: '10:00', run: async () => void (await scanColdLeads()) });

// ───────────── auto-reply to every customer message (no approval) ─────────────

const AUTO_REPLY_RULE = 'sales.auto_reply';

/**
 * Replies to an inbound customer message on the same channel, ~1 minute later (rule delay), so a
 * burst of messages gets ONE reply to the latest. Skips when anyone – a consultant, the welcome
 * message or another automation – already answered, when a newer customer message is waiting
 * (that one gets the reply), for spam leads, and above the per-conversation daily cap.
 * Text comes from the Gemini reply copilot; without AI a short acknowledgement is sent instead.
 * Either way it is in the language the customer writes in.
 * It never tells the customer that the office is closed or the team is offline.
 */
const SAYS_OFFLINE = /\b(offline|office\s+(hours?|is\s+closed|band|time)|(abhi|currently|right now)\s+(closed|band|unavailable)|(team|office|consultants?)\s+(is|are)\s+(currently\s+|not\s+)?(closed|unavailable|away|available|online))\b/i;

const PURE_GREETING = /^\s*(?:hi+|hello+|hey+|hlo+|helo+|hii+|namaste|namaskar|pranam|radhe\s+radhe|jai\s+(?:shree|shri|sri)?\s*\w+|good\s+(?:morning|afternoon|evening|night)|assalam\s*alaikum|salam)(?:\s+(?:sir|madam|mam|ma'am|ji|bhai|bhaiya|didi|bro|team|dear|all|mr\.?|mrs\.?|ms\.?|[a-zA-Z]{2,24})){0,3}\s*[!.🙏👋🙂😊,]*\s*$/i;
const BUSINESS_WORD = /\b(visa|passport|tour|package|trip|yatra|kedarnath|badrinath|char\s*dham|booking|book|price|cost|rate|rates|quote|quotation|hotel|resort|flight|ticket|train|cab|taxi|darshan|heli|helicopter|itinerary|offer|details?|plan|budget|honeymoon|family|group|help|query|enquiry|inquiry)\b|\?/i;

/**
 * True when a message is just a greeting or greeting + person's name (e.g. "Hi", "Hi Rahul",
 * "Hello Amit ji", "Namaste Deepak bhai") with no business/travel query – left for admin to reply.
 */
export function isPersonalGreeting(text?: string | null): boolean {
  const clean = (text ?? '').trim();
  if (!clean || clean.length > 60) return false;
  if (BUSINESS_WORD.test(clean)) return false;
  return PURE_GREETING.test(clean);
}

/** Detect what the customer is actually asking for so fallback replies never send a wrong questionnaire. */
export function detectQueryTopic(text?: string | null): 'visa' | 'flight' | 'hotel' | 'cab' | 'package' | 'general' {
  const t = (text ?? '').toLowerCase();
  if (/\b(visa|e-?visa|embassy|vfs|passport\s+stamp|schengen|sticker\s+visa|tourist\s+visa|business\s+visa)\b/.test(t)) return 'visa';
  if (/\b(flight|flights|air\s*ticket|airfare|pnr|airline|boarding)\b/.test(t) && !/\b(package|tour|yatra|itinerary)\b/.test(t)) return 'flight';
  if (/\b(hotel|resort|room|rooms|stay|check-?in|check-?out)\b/.test(t) && !/\b(package|tour|yatra|itinerary|cab)\b/.test(t)) return 'hotel';
  if (/\b(cab|taxi|tempo\s*traveller|car\s*rental|innova|ertiga|pickup|drop)\b/.test(t) && !/\b(package|tour|yatra|hotel)\b/.test(t)) return 'cab';
  if (/\b(tour|package|yatra|char\s*dham|kedarnath|badrinath|trip|holiday|vacation|honeymoon|itinerary|darshan|heli)\b/.test(t)) return 'package';
  return 'general';
}

/** Reply without AI: topic-aware so visa/flight/hotel queries never get asked for unrelated trip details. */
async function ackText(customerId: string, first: boolean, brand: string, channel?: Channel | null, messageText?: string | null) {
  const e = await prisma.enquiry.findFirst({ where: { customerId, deletedAt: null }, orderBy: { createdAt: 'desc' }, select: { travelDateText: true, travelDate: true, paxCount: true, departureCity: true, packageInterest: true, specialRequirements: true } });
  const topic = detectQueryTopic(`${messageText ?? ''}\n${e?.packageInterest ?? ''}\n${e?.specialRequirements ?? ''}`);
  if (topic === 'visa') {
    return `Thank you for contacting ${brand} for visa assistance! 🙏 Please share the destination country, visa type (tourist / business / e-visa), travel month, and number of applicants so our team can guide you properly.`;
  }
  if (topic === 'flight') {
    return `Thank you for contacting ${brand}! 🙏 Please share your origin city, destination, travel date(s), and number of passengers for flight options.`;
  }
  if (topic === 'hotel') {
    return `Thank you for contacting ${brand}! 🙏 Please share your city/location, check-in & check-out dates, number of rooms, and guests.`;
  }
  if (topic === 'cab') {
    return `Thank you for contacting ${brand}! 🙏 Please share your pickup location, drop location, travel date, and number of passengers.`;
  }
  if (topic === 'general') {
    return `Thank you for your message! 🙏 We have noted it, and our team will reply to you right here. – ${brand}`;
  }
  const own = ackIn(await customerLanguage(customerId, channel));
  const missing = [!(e?.travelDateText || e?.travelDate) && 'travel date', !e?.paxCount && 'number of travellers', !e?.departureCity && 'departure city'].filter((x): x is string => !!x);
  if (own) return `${first && missing.length ? own.ask : own.noted} – ${brand}`;
  if (first && missing.length) return `Thank you for your message! To share the best package and price, please tell us your ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')}. – ${brand}`;
  return `Thank you for your message! We have noted it, and our travel expert will reply to you here. – ${brand}`;
}

registerWorkflow('autoReply', async (_p, ctx) => {
  const a = await getSetting('automation');
  if (!a.autoReply.enabled) return { status: 'SKIPPED', summary: 'Auto-reply is off in settings' };
  if (!ctx.messageId) return { status: 'SKIPPED', summary: 'No message on the event' };
  const msg = await prisma.message.findUnique({ where: { id: ctx.messageId }, select: { id: true, body: true, createdAt: true, direction: true, conversationId: true, meta: true, conversation: { select: { channel: true, customerId: true } } } });
  if (!msg || msg.direction !== 'INBOUND') return { status: 'SKIPPED', summary: 'Message not found' };
  if (isPersonalGreeting(msg.body)) return { status: 'SKIPPED', summary: 'Personal greeting (Hi / greeting + name) – left for admin to reply' };
  const ch = msg.conversation.channel;
  if (!['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER'].includes(ch)) return { status: 'SKIPPED', summary: `No auto-reply on ${ch.toLowerCase()}` };
  if (ch === 'MESSENGER' && !a.messenger.autoSend) return { status: 'SKIPPED', summary: 'Automatic Facebook messages are switched off' };
  if (ch === 'EMAIL') {
    const c = await prisma.customer.findUnique({ where: { id: msg.conversation.customerId }, select: { email: true } });
    if (c?.email && /(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce|notifications?@)/i.test(c.email)) return { status: 'SKIPPED', summary: 'Automated sender – no auto-reply (avoids reply loops)' };
  }
  const after = await prisma.message.findFirst({ where: { conversationId: msg.conversationId, createdAt: { gt: msg.createdAt }, id: { not: msg.id }, status: { notIn: ['NOT_SENT', 'FAILED'] } }, orderBy: { createdAt: 'desc' }, select: { direction: true } });
  if (after?.direction === 'OUTBOUND') return { status: 'SKIPPED', summary: 'Already answered' };
  if (after?.direction === 'INBOUND') return { status: 'SKIPPED', summary: 'A newer customer message will get the reply' };
  const open = await prisma.enquiry.findFirst({ where: { customerId: msg.conversation.customerId, deletedAt: null }, orderBy: { createdAt: 'desc' }, select: { status: true } });
  if (open?.status === 'INVALID') return { status: 'SKIPPED', summary: 'Lead is marked invalid / spam' };
  const since = new Date(Date.now() - 86_400_000);
  const sentToday = await prisma.message.count({ where: { conversationId: msg.conversationId, direction: 'OUTBOUND', createdAt: { gte: since }, meta: { path: ['rule'], equals: AUTO_REPLY_RULE } } });
  if (sentToday >= a.autoReply.maxPerConversationPerDay) return { status: 'SKIPPED', summary: `Daily auto-reply limit reached (${a.autoReply.maxPerConversationPerDay}) – a consultant should take over` };

  const company = await getSetting('company');
  const promised = await promisedFollowUp(msg.id); // the customer just asked to be contacted later
  let text: string | null = null;
  let how = 'AI reply';
  if (a.autoReply.useAi) {
    const { replySuggestions } = await import('./ai');
    const s = await replySuggestions({ conversationId: msg.conversationId }, { name: company.shortName }, promised ? { promisedFollowUp: promised.when } : undefined).catch(() => null);
    if (s?.ok) text = s.replies?.map((r) => r.text?.trim()).find((t) => t && !/\{\{\s*\w+\s*\}\}/.test(t) && !SAYS_OFFLINE.test(t)) ?? null;
  }
  if (!text && promised) {
    text = promised.text;
    how = 'follow-up confirmed';
  }
  if (!text) {
    // staff's own fixed text is in one language, so use it only when the customer's language is unknown
    const detected = await customerLanguage(msg.conversation.customerId, ch);
    const topic = detectQueryTopic(msg.body);
    text = (!detected && topic === 'package' && a.autoReply.fallbackText.trim()) || (await ackText(msg.conversation.customerId, !sentToday, company.shortName, ch, msg.body));
    how = 'acknowledgement';
  }
  const asked = (msg.meta as { subject?: string } | null)?.subject?.replace(/^(\s*re:)+\s*/i, '').trim();
  const out = await sendForCtx(ctx, { text, reply: true, subject: ch === 'EMAIL' ? `Re: ${asked || `your enquiry – ${company.shortName}`}` : undefined, channels: [ch as 'WHATSAPP'], category: 'SERVICE', respectQuietHours: false });
  return { ...out, summary: `Auto-reply (${how}): ${out.summary}` };
});

// ───────────── lost enquiry re-engagement (default 7 days / configurable) ─────────────

registerWorkflow('scheduleLostFollowUp', async (_p, ctx) => {
  if (!ctx.enquiryId) return { status: 'SKIPPED', summary: 'No enquiry' };
  const e = await prisma.enquiry.findUnique({ where: { id: ctx.enquiryId }, select: { id: true, code: true, status: true, deletedAt: true, customerId: true, assignedToId: true } });
  if (!e || e.deletedAt || e.status !== 'LOST') return { status: 'SKIPPED', summary: 'Enquiry is not marked lost' };

  await cancelScheduledActions({ entityType: 'Enquiry', entityId: e.id, actionTypes: ['LOST_FOLLOWUP'], reason: 'Replaced by new lost follow-up schedule' });

  const { drip } = await getSetting('automation');
  const rawDays = typeof ctx.facts.lostFollowUpDays === 'number' ? ctx.facts.lostFollowUpDays : undefined;
  const rawAt = typeof ctx.facts.lostFollowUpAt === 'string' ? new Date(ctx.facts.lostFollowUpAt) : null;

  let runAt: Date | null = null;
  let label = '';
  if (rawAt && !Number.isNaN(rawAt.getTime()) && rawAt.getTime() > Date.now()) {
    runAt = rawAt;
    label = rawAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
  } else {
    const days = rawDays !== undefined ? rawDays : (drip.lostFollowUpDays ?? 7);
    if (days <= 0) return { status: 'SKIPPED', summary: 'Lost follow-up disabled for this enquiry (0 days)' };
    runAt = new Date(Date.now() + days * 86_400_000);
    label = `in ${days} day${days === 1 ? '' : 's'}`;
  }

  const key = `lost:followup:${e.id}:${dateKey(runAt)}`;
  const { created } = await enqueueScheduledAction({
    key,
    actionType: 'LOST_FOLLOWUP',
    entityType: 'Enquiry',
    entityId: e.id,
    ruleId: ctx.rule?.id,
    runAt,
    payload: { trigger: 'ENQUIRY_STATUS_CHANGED', enquiryId: e.id, customerId: e.customerId, markedAt: new Date().toISOString() },
  });
  // Also create a consultant follow-up task due at the same time so it appears on the Follow-ups page.
  if (created && e.assignedToId && !ctx.dryRun) {
    await createTask({
      assignedToId: e.assignedToId,
      title: `Lost lead follow-up: ${e.code}`,
      notes: `Re-engage lost enquiry (${label}). Auto message is also scheduled.`,
      dueAt: runAt,
      type: 'WHATSAPP',
      enquiryId: e.id,
      customerId: e.customerId,
    });
  }
  return { status: created ? 'DONE' : 'SKIPPED', summary: created ? `Lost follow-up scheduled ${label}` : `Lost follow-up already scheduled for ${label}` };
});

registerJob('LOST_FOLLOWUP', async (sa, opts): Promise<JobOutcome> => {
  const p = sa.payload as { enquiryId: string; customerId: string | null; markedAt?: string };
  const e = await prisma.enquiry.findUnique({ where: { id: p.enquiryId }, include: { customer: true } });
  const skip = (summary: string): JobOutcome => ({ status: 'SKIPPED', summary: `Lost follow-up: ${summary}`, trigger: 'ENQUIRY_STATUS_CHANGED' });
  if (!e || e.deletedAt) return skip('enquiry deleted');
  if (e.status !== 'LOST') return skip(`enquiry is now ${e.status.toLowerCase().replace(/_/g, ' ')}`);
  if (e.customerId && p.markedAt) {
    const replied = await prisma.message.findFirst({ where: { direction: 'INBOUND', createdAt: { gt: new Date(p.markedAt) }, conversation: { customerId: e.customerId } }, select: { id: true } });
    if (replied) return skip('customer already replied');
  }
  const ctx: ExecCtx = { entityType: 'Enquiry', entityId: e.id, enquiryId: e.id, customerId: e.customerId, trigger: 'ENQUIRY_STATUS_CHANGED', rule: null, dryRun: opts.dryRun, facts: {}, scheduledActionId: sa.id, idempotencyKey: sa.idempotencyKey };
  const l = await loadRefs({ enquiryId: e.id, customerId: e.customerId });
  const { originChannel } = await import('../facts');
  const channels = resolveChannels('ORIGIN', await originChannel(l.enquiry, l.customer));
  const out = await sendForCtx(ctx, { template: 'cold_lead_revival', channels, category: 'SERVICE' }, l);
  const status = out.status === 'DONE' ? 'SUCCESS' : out.status === 'DRY_RUN' ? 'DRY_RUN' : out.status === 'NOT_SENT' ? 'FAILED' : 'SKIPPED';
  return { status, summary: `Lost follow-up: ${out.summary}`, details: out.details, trigger: 'ENQUIRY_STATUS_CHANGED' };
});
