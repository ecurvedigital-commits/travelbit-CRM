/**
 * Phase 2 – AI helpers wired into the CRM: requirement extraction, lead scoring, reply
 * copilot and quotation drafts. Everything here is advisory: extraction only fills empty
 * fields, scoring only nudges priority, replies and drafts always wait for a human.
 */
import type { HotelCategory, Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { getSetting } from '../../../lib/settings';
import { num } from '../../../lib/money';
import { OPEN_STATUSES } from '../../assignment.service';
import { registerAction } from '../registry';
import { automationActivity } from '../staff';
import { sanitize } from '../log';
import { aiLeadScore, extractEnquiryRequirements, suggestInboxReplies, type Requirements } from '../gemini';
import { blendScores, priorityForTier, ruleBasedLeadScore, tierFor } from '../scoring';
import { dateKey, daysBetweenKeys, dbDateKey } from '../time';
import { customerLanguage, inScript } from '../language';

const OPEN = [...OPEN_STATUSES] as string[];

/** Text the customer wrote for this enquiry: form fields plus the latest inbound messages. */
async function enquiryText(enquiryId: string, extraText?: string) {
  const e = await prisma.enquiry.findUnique({ where: { id: enquiryId }, select: { packageInterest: true, travelDateText: true, durationText: true, specialRequirements: true, departureCity: true, rawPayload: true, customerId: true } });
  if (!e) return '';
  const raw = (e.rawPayload ?? {}) as Record<string, unknown>;
  const formBits = ['message', 'requirement', 'requirements', 'comments', 'notes', 'query']
    .map((k) => raw[k])
    .filter((v): v is string => typeof v === 'string' && !!v.trim());
  const msgs = e.customerId
    ? await prisma.message.findMany({ where: { direction: 'INBOUND', conversation: { customerId: e.customerId } }, orderBy: { createdAt: 'desc' }, take: 6, select: { body: true } })
    : [];
  return [
    e.packageInterest && `Package: ${e.packageInterest}`,
    e.travelDateText && `Travel date: ${e.travelDateText}`,
    e.durationText && `Duration: ${e.durationText}`,
    e.departureCity && `From: ${e.departureCity}`,
    e.specialRequirements && `Notes: ${e.specialRequirements}`,
    ...formBits,
    ...msgs.reverse().map((m) => m.body),
    extraText,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000);
}

/** Fill only empty enquiry fields from AI output. Returns the fields that changed. */
async function applyRequirements(enquiryId: string, r: Requirements) {
  const e = await prisma.enquiry.findUniqueOrThrow({ where: { id: enquiryId } });
  const data: Prisma.EnquiryUncheckedUpdateInput = {};
  const set = <K extends keyof typeof e>(k: K, v: unknown) => {
    if ((e[k] === null || e[k] === undefined || e[k] === '') && v !== null && v !== undefined && v !== '') (data as Record<string, unknown>)[k as string] = v;
  };
  if (r.destination && !e.destinationId) {
    const d = await prisma.destination.findFirst({ where: { OR: [{ name: { equals: r.destination, mode: 'insensitive' } }, { slug: r.destination.toLowerCase().replace(/[^a-z0-9]+/g, '-') }, { name: { contains: r.destination.split(/[ ,]/)[0], mode: 'insensitive' } }] }, select: { id: true } });
    if (d) data.destinationId = d.id;
  }
  set('packageInterest', r.packageInterest ?? r.destination);
  set('travelDateText', r.travelDateText);
  set('travelMonth', r.travelMonth);
  set('durationText', r.durationNights ? `${r.durationNights} nights` : null);
  set('adults', r.adults);
  set('children', r.children);
  set('seniors', r.seniors);
  const pax = (r.adults ?? 0) + (r.children ?? 0) + (r.seniors ?? 0);
  set('paxCount', pax || null);
  set('budget', r.budget);
  set('departureCity', r.departureCity);
  set('hotelCategory', r.hotelCategory as HotelCategory | null);
  set('specialRequirements', r.specialRequirements);
  data.aiExtractedJson = sanitize(r) as Prisma.InputJsonValue; // already ID-free by schema; sanitise masks any stray numbers
  data.aiExtractedAt = new Date();
  await prisma.enquiry.update({ where: { id: enquiryId }, data });
  return Object.keys(data).filter((k) => k !== 'aiExtractedJson' && k !== 'aiExtractedAt');
}

export async function computeLeadScore(enquiryId: string, opts: { useAi: boolean }) {
  const e = await prisma.enquiry.findUniqueOrThrow({ where: { id: enquiryId }, include: { customer: true } });
  const today = dateKey(new Date());
  const travelKey = e.travelDate ? dbDateKey(e.travelDate) : e.travelMonth ? `${e.travelMonth}-15` : null;
  const extracted = (e.aiExtractedJson ?? {}) as Partial<Requirements>;
  const [pastBookings, recentInbound] = await Promise.all([
    e.customerId ? prisma.booking.count({ where: { customerId: e.customerId, deletedAt: null, status: { not: 'CANCELLED' } } }) : 0,
    e.customerId ? prisma.message.count({ where: { direction: 'INBOUND', conversation: { customerId: e.customerId }, createdAt: { gte: new Date(Date.now() - 48 * 3_600_000) } } }) : 0,
  ]);
  const input = {
    hasPhone: !!(e.customer?.phone || e.customer?.whatsapp),
    hasEmail: !!e.customer?.email,
    source: e.source,
    hasDestinationOrPackage: !!(e.destinationId || e.packageId || e.packageInterest),
    daysToTravel: travelKey ? daysBetweenKeys(today, travelKey) : null,
    budget: e.budget ? num(e.budget) : null,
    pax: e.paxCount ?? null,
    pastBookings,
    recentInbound,
    status: e.status,
    intent: extracted.intent ?? null,
    urgency: extracted.urgency ?? null,
  };
  const rule = ruleBasedLeadScore(input);
  let score = rule.score;
  let reason = rule.reasons.join(', ') || 'Basic details only';
  let via: 'rules' | 'ai' = 'rules';
  if (opts.useAi) {
    const ai = await aiLeadScore({ ...input, summary: extracted.summary, packageInterest: e.packageInterest, travelDateText: e.travelDateText });
    if (ai.ok) {
      score = blendScores(rule.score, ai.data.score);
      reason = ai.data.reason;
      via = 'ai';
    }
  }
  return { score, tier: tierFor(score), reason: reason.slice(0, 300), via, priority: e.priority };
}

async function persistScore(enquiryId: string, s: Awaited<ReturnType<typeof computeLeadScore>>) {
  const priority = priorityForTier(s.priority, s.tier);
  await prisma.enquiry.update({ where: { id: enquiryId }, data: { leadScore: s.score, leadTier: s.tier, leadScoreReason: s.reason, ...(priority !== s.priority ? { priority } : {}) } });
  return priority;
}

/** Enquiry that an event is about: the given one, or the customer's latest open enquiry. */
async function targetEnquiry(ctx: { enquiryId?: string | null; customerId?: string | null }) {
  if (ctx.enquiryId) {
    const e = await prisma.enquiry.findFirst({ where: { id: ctx.enquiryId, deletedAt: null }, select: { id: true, status: true } });
    if (e) return e;
  }
  if (!ctx.customerId) return null;
  return prisma.enquiry.findFirst({ where: { customerId: ctx.customerId, deletedAt: null, status: { in: OPEN as never[] } }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true } });
}

/** Extract + score one enquiry now (Enquiry → "AI analyse" button, and the AI rules). */
export async function analyzeEnquiry(enquiryId: string, opts: { extract?: boolean; score?: boolean; extraText?: string; dryRun?: boolean } = {}) {
  const out: { extracted: Requirements | null; applied: string[]; score: Awaited<ReturnType<typeof computeLeadScore>> | null; priority?: string; ai: { ok: boolean; reason: string | null } } = { extracted: null, applied: [], score: null, ai: { ok: false, reason: null } };
  if (opts.extract !== false) {
    const text = await enquiryText(enquiryId, opts.extraText);
    if (text.trim().length >= 3) {
      const e = await prisma.enquiry.findUniqueOrThrow({ where: { id: enquiryId }, select: { packageInterest: true, travelDateText: true, adults: true, children: true, budget: true, departureCity: true } });
      const res = await extractEnquiryRequirements(text, { today: dateKey(new Date()), known: { ...e, budget: e.budget ? num(e.budget) : null } });
      out.ai = { ok: res.ok, reason: res.ok ? null : res.reason };
      if (res.ok) {
        out.extracted = res.data;
        if (!opts.dryRun) out.applied = await applyRequirements(enquiryId, res.data);
      }
    } else out.ai = { ok: false, reason: 'No customer text to analyse yet' };
  }
  if (opts.score !== false) {
    out.score = await computeLeadScore(enquiryId, { useAi: out.ai.ok || opts.extract === false });
    if (!opts.dryRun) out.priority = await persistScore(enquiryId, out.score);
  }
  return out;
}

registerAction('AI_EXTRACT', async (_p, ctx) => {
  const ai = (await getSetting('automation')).ai;
  if (!ai.autoExtract) return { status: 'SKIPPED', summary: 'AI extraction is switched off (Settings → Automations → AI)' };
  const e = await targetEnquiry(ctx);
  if (!e) return { status: 'SKIPPED', summary: 'No open enquiry to update' };
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: `Would extract requirements for the enquiry with Gemini` };
  const r = await analyzeEnquiry(e.id, { score: false }); // the new message is already stored and read with the latest inbound ones
  if (!r.ai.ok) return { status: 'SKIPPED', summary: `AI extraction skipped: ${r.ai.reason}` };
  if (r.applied.length) await automationActivity({ title: `AI filled ${r.applied.join(', ')} from the customer's messages`, enquiryId: e.id, customerId: ctx.customerId });
  return { status: 'DONE', summary: r.applied.length ? `AI filled ${r.applied.join(', ')}` : 'AI found nothing new', details: { applied: r.applied } };
});

registerAction('AI_SCORE', async (_p, ctx) => {
  const ai = (await getSetting('automation')).ai;
  const e = await targetEnquiry(ctx);
  if (!e) return { status: 'SKIPPED', summary: 'No open enquiry to score' };
  if (!OPEN.includes(e.status)) return { status: 'SKIPPED', summary: `Enquiry is ${e.status}` };
  const s = await computeLeadScore(e.id, { useAi: ai.autoScore });
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: `Would score the lead ${s.score} (${s.tier})`, details: s };
  const before = await prisma.enquiry.findUnique({ where: { id: e.id }, select: { leadTier: true } });
  const priority = await persistScore(e.id, s);
  if (before?.leadTier !== s.tier) await automationActivity({ title: `Lead scored ${s.score}/100 – ${s.tier}${priority !== s.priority ? ` (priority ${priority})` : ''}`, enquiryId: e.id, customerId: ctx.customerId, meta: { via: s.via } });
  return { status: 'DONE', summary: `Lead score ${s.score} (${s.tier}, ${s.via})`, details: { score: s.score, tier: s.tier, via: s.via } };
});

/** Inbox copilot: up to 3 drafts for the consultant to edit and send themselves. */
export async function replySuggestions(target: { conversationId?: string; customerId?: string }, user: { name: string }, extra: Record<string, unknown> = {}) {
  const a = await getSetting('automation');
  if (!a.ai.copilotEnabled) return { ok: false as const, reason: 'The reply copilot is switched off (Settings → Automations → AI)' };
  const where: Prisma.MessageWhereInput = target.conversationId ? { conversationId: target.conversationId } : { conversation: { customerId: target.customerId, channel: { not: 'NOTE' } } };
  const messages = await prisma.message.findMany({ where, orderBy: { createdAt: 'desc' }, take: 12, select: { direction: true, body: true, channel: true, conversation: { select: { customerId: true, channel: true } } } });
  const lastIn = messages.find((m) => m.direction === 'INBOUND');
  if (!lastIn) return { ok: false as const, reason: 'No customer message to reply to yet' };
  const customerId = lastIn.conversation.customerId;
  const customer = await prisma.customer.findUniqueOrThrow({ where: { id: customerId }, select: { name: true } });
  const e = await prisma.enquiry.findFirst({
    where: { customerId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    include: { quotations: { where: { deletedAt: null }, orderBy: { version: 'desc' }, take: 1, select: { title: true, grandTotal: true, status: true, validUntil: true } }, package: { select: { name: true, nights: true, days: true } } },
  });
  const q = e?.quotations[0];
  const context = {
    customerFirstName: customer.name.split(' ')[0],
    channel: lastIn.channel,
    enquiry: e ? { status: e.status, packageInterest: e.packageInterest ?? e.package?.name, travelDateText: e.travelDateText, pax: e.paxCount, departureCity: e.departureCity, budget: e.budget ? num(e.budget) : null } : null,
    latestQuotation: q ? { title: q.title, total: num(q.grandTotal), status: q.status, validUntil: q.validUntil?.toISOString().slice(0, 10) } : null,
    company: (await getSetting('company')).name,
    ...extra,
  };
  const lang = await customerLanguage(customerId, lastIn.channel);
  const res = await suggestInboxReplies({ history: messages.reverse().map((m) => ({ from: m.direction === 'INBOUND' ? 'customer' : 'agent', text: m.body })), context, language: a.ai.defaultLanguage, customerLanguage: lang?.name, agentName: user.name.split(' ')[0] });
  if (!res.ok) return { ok: false as const, reason: res.reason };
  const replies = res.data.replies.filter((r) => inScript(r.text, lang));
  if (!replies.length) return { ok: false as const, reason: `The AI did not answer in the customer's language (${lang?.name}) – please try again` };
  return { ok: true as const, channel: lastIn.channel, ...res.data, replies, model: res.model };
}
