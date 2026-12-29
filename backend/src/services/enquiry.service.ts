import type { Customer, EnquirySource, EnquiryStatus, LostReason, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { nextEnquiryCode } from '../lib/codes';
import { normalizePhone } from '../lib/phone';
import { getSetting } from '../lib/settings';
import { logActivity, notify } from '../lib/audit';
import { emitToStaff } from '../lib/socket';
import { getCredentials } from '../integrations/registry';
import { hmacSha256Hex } from '../lib/crypto';
import { badRequest } from '../lib/http';
import { logger } from '../lib/logger';
import { OPEN_STATUSES, pickAssignee } from './assignment.service';
import type { NormalisedSubmission } from './formMapping';
import { sendWhatsAppText } from '../integrations/whatsapp';
import { builtinLeadFilter, verifyPotentialLead, type LeadCheckInput } from '../integrations/leadVerifier';
import { emitAutomationEvent } from './automation';

export interface Attribution {
  pageUrl?: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  gclid?: string;
  fbclid?: string;
}

/** Website / ad attribution → enquiry source used in reports. */
export function deriveSource(a: Attribution, fallback: EnquirySource = 'WEBSITE_FORM'): EnquirySource {
  const s = (a.utmSource || '').toLowerCase();
  const m = (a.utmMedium || '').toLowerCase();
  if (a.gclid || (s.includes('google') && /cpc|ppc|paid|ads/.test(m))) return 'GOOGLE_ADS';
  if (s.includes('instagram') || s === 'ig') return 'INSTAGRAM';
  if (a.fbclid || s.includes('facebook') || s === 'fb' || s === 'meta') return 'FACEBOOK';
  if (s.includes('referral') || m === 'referral') return 'REFERRAL';
  return fallback;
}

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['tour', 'package', 'yatra', 'trip', 'the', 'and', 'with'].includes(w));

/** Fuzzy match the website's package text to a catalogue package. */
export async function matchPackage(text: string | undefined, destinationId?: string | null) {
  if (!text) return null;
  const pkgs = await prisma.package.findMany({
    where: { isActive: true, deletedAt: null, ...(destinationId ? { destinationId } : {}) },
    select: { id: true, name: true, destinationId: true },
  });
  const t = text.toLowerCase();
  const exact = pkgs.find((p) => t.includes(p.name.toLowerCase()) || p.name.toLowerCase().includes(t));
  if (exact) return exact;
  const tw = new Set(words(text));
  if (!tw.size) return null;
  let best: { p: (typeof pkgs)[number]; score: number } | null = null;
  for (const p of pkgs) {
    const pw = words(p.name);
    if (!pw.length) continue;
    const overlap = pw.filter((w) => tw.has(w)).length;
    const score = overlap / Math.max(pw.length, tw.size);
    if (!best || score > best.score) best = { p, score };
  }
  return best && best.score >= 0.5 ? best.p : null;
}

export async function findOrCreateCustomer(
  data: { name?: string; phone?: string | null; email?: string | null; city?: string; consent?: boolean },
  tx: Prisma.TransactionClient | typeof prisma = prisma,
) {
  let customer = data.phone ? await tx.customer.findUnique({ where: { phone: data.phone } }) : null;
  if (!customer && data.email) customer = await tx.customer.findFirst({ where: { email: data.email, deletedAt: null }, orderBy: { createdAt: 'asc' } });
  if (customer) {
    const patch: Prisma.CustomerUpdateInput = {};
    if (!customer.email && data.email) patch.email = data.email;
    if (!customer.phone && data.phone) patch.phone = data.phone;
    if (!customer.whatsapp && data.phone) patch.whatsapp = data.phone;
    if ((customer.name === 'Website visitor' || customer.name === 'WhatsApp contact') && data.name) patch.name = data.name;
    if (!customer.city && data.city) patch.city = data.city;
    if (data.consent && !customer.marketingOptIn && !customer.optOutAt) {
      patch.marketingOptIn = true;
      patch.optInAt = new Date();
    }
    if (customer.deletedAt) patch.deletedAt = null;
    if (Object.keys(patch).length) customer = await tx.customer.update({ where: { id: customer.id }, data: patch });
    return { customer, created: false };
  }
  customer = await tx.customer.create({
    data: {
      name: data.name || (data.phone ? 'Website visitor' : 'Website visitor'),
      phone: data.phone || undefined,
      whatsapp: data.phone || undefined,
      email: data.email || undefined,
      city: data.city,
      marketingOptIn: !!data.consent,
      optInAt: data.consent ? new Date() : undefined,
    },
  });
  return { customer, created: true };
}

/** Fast lookup for the Meta 24-hour window (the latest inbound message stays the source of truth). */
async function touchInbound(customerId: string, at = new Date()) {
  await prisma.customer.update({ where: { id: customerId }, data: { lastInboundAt: at } }).catch(() => undefined);
}

export interface CreateEnquiryResult {
  enquiryId: string;
  code: string;
  merged: boolean;
  customerId: string | null;
}

/** Inbound message that opened a chat enquiry: lets the welcome reply use the 24-hour window. */
export type ChatChannel = 'WHATSAPP' | 'EMAIL' | 'INSTAGRAM' | 'MESSENGER';
type InboundHint = { channel: ChatChannel; at: Date };
/** A message older than this came in with a sync: the lead is recorded, but nobody is greeted or alerted. */
const LIVE_MS = 3_600_000;

async function onNewEnquiry(enquiryId: string, inbound?: InboundHint) {
  const e = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    include: { customer: true, destination: true, assignedTo: true },
  });
  if (!e) return;
  // Built-in automations (welcome / off-hours reply, AI enrichment …): async, never blocks or fails this call.
  emitAutomationEvent('ENQUIRY_CREATED', {
    entityType: 'Enquiry',
    entityId: e.id,
    enquiryId: e.id,
    customerId: e.customerId,
    dedupeKey: e.id,
    facts: inbound ? { inboundChannel: inbound.channel, inboundAt: inbound.at.toISOString() } : {},
  });
  emitToStaff('enquiry:new', {
    id: e.id,
    code: e.code,
    customerName: e.customer?.name,
    phone: e.customer?.phone,
    email: e.customer?.email,
    destination: e.destination?.name,
    packageInterest: e.packageInterest,
    travelDateText: e.travelDateText,
    source: e.source,
    formName: e.formName,
    createdAt: e.createdAt,
  });

  // Fire optional FastAPI / n8n outbound webhook (non-blocking).
  getCredentials<{ inboundSecret?: string; outboundUrl?: string }>('automation')
    .then((c) => {
      const url = c?.config.outboundUrl?.trim();
      if (!url || c?.status !== 'CONNECTED') return;
      const payload = JSON.stringify({
        event: 'lead.created',
        enquiry: {
          id: e.id,
          code: e.code,
          customerName: e.customer?.name,
          phone: e.customer?.phone,
          email: e.customer?.email,
          destination: e.destination?.name,
          packageInterest: e.packageInterest,
          travelDateText: e.travelDateText,
          paxCount: e.paxCount,
          source: e.source,
          formName: e.formName,
          createdAt: e.createdAt,
        },
      });
      const sig = c.config.inboundSecret ? hmacSha256Hex(c.config.inboundSecret, payload) : '';
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(sig ? { 'X-TB-Signature': `sha256=${sig}` } : {}) },
        body: payload,
        signal: AbortSignal.timeout(10_000),
      });
    })
    .catch((err) => logger.debug({ err: (err as Error).message }, 'outbound automation webhook failed'));
  if (e.assignedTo) {
    await notify(e.assignedTo.id, {
      type: 'ENQUIRY_ASSIGNED',
      title: `New enquiry ${e.code} – ${e.customer?.name ?? 'Website visitor'}`,
      body: [e.destination?.name, e.packageInterest, e.travelDateText].filter(Boolean).join(' · '),
      link: `/enquiries/${e.id}`,
    });
    const sales = await getSetting('sales');
    const to = e.assignedTo.whatsapp || e.assignedTo.phone;
    const toE164 = to ? normalizePhone(to) : null;
    if (sales.whatsappAlertToConsultant && toE164) {
      // Internal alert to the consultant; failure is non-fatal and never reported as sent.
      const r = await sendWhatsAppText(
        toE164,
        `New enquiry ${e.code}\n${e.customer?.name ?? ''} ${e.customer?.phone ?? ''}\n${[e.destination?.name, e.packageInterest, e.travelDateText].filter(Boolean).join(' · ')}\nReply within ${sales.firstResponseSlaMinutes} min.`,
      );
      if (!r.sent) logger.debug({ reason: r.reason }, 'consultant WhatsApp alert not sent');
    }
  }
}

/** Creates (or merges into an open) enquiry from a normalised website submission. */
export async function createEnquiryFromSubmission(
  sub: NormalisedSubmission,
  attribution: Attribution,
  opts: { consent?: boolean; rawPayload?: Record<string, unknown>; sourceOverride?: EnquirySource; createdById?: string; /** when it was really sent, if known */ receivedAt?: Date; /** imported later: no welcome message or alert */ silent?: boolean } = {},
): Promise<CreateEnquiryResult> {
  const phone = normalizePhone(sub.phoneRaw);
  if (!phone && !sub.email) throw badRequest('A valid 10-digit mobile number or email is required');

  const destination = sub.destinationSlug ? await prisma.destination.findUnique({ where: { slug: sub.destinationSlug } }) : null;
  const pkg = await matchPackage(sub.packageInterest, destination?.id);
  const destinationId = destination?.id ?? pkg?.destinationId ?? null;
  const campaign = attribution.utmCampaign ? await prisma.campaign.findUnique({ where: { utmCampaign: attribution.utmCampaign } }) : null;
  const { enquiryMergeWindowDays } = await getSetting('sales');

  const result = await prisma.$transaction(async (tx) => {
    const { customer } = await findOrCreateCustomer({ name: sub.name, phone, email: sub.email, consent: opts.consent }, tx);

    // Duplicate merge: same customer with an open enquiry inside the merge window.
    const since = new Date(Date.now() - enquiryMergeWindowDays * 86_400_000);
    const open = await tx.enquiry.findFirst({
      where: { customerId: customer.id, status: { in: [...OPEN_STATUSES] }, deletedAt: null, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
    });

    const fields = {
      destinationId: destinationId ?? undefined,
      packageId: pkg?.id,
      packageInterest: sub.packageInterest,
      travelDateText: sub.travelDateText,
      travelDate: sub.travelDate,
      travelMonth: sub.travelMonth,
      durationText: sub.durationText,
      paxCount: sub.paxCount,
      groupSize: sub.groupSize,
      adults: sub.adults,
      children: sub.children,
      seniors: sub.seniors,
      departureCity: sub.departureCity,
      hotelCategory: sub.hotelCategory,
      packageTypePref: sub.packageTypePref,
    };

    if (open) {
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined && v !== null && (open as Record<string, unknown>)[k] == null) patch[k] = v;
      }
      if (sub.specialRequirements) {
        patch.specialRequirements = open.specialRequirements
          ? `${open.specialRequirements}\n— ${sub.specialRequirements}`.slice(0, 4000)
          : sub.specialRequirements;
      }
      await tx.enquiry.update({ where: { id: open.id }, data: { ...patch, mergeCount: { increment: 1 }, lastActivityAt: new Date() } });
      await logActivity(
        {
          type: 'MERGED',
          title: `Repeat submission merged from "${sub.formName}"`,
          enquiryId: open.id,
          customerId: customer.id,
          meta: { formId: sub.formKey, pageUrl: attribution.pageUrl, packageInterest: sub.packageInterest, travelDateText: sub.travelDateText },
        },
        tx,
      );
      return { enquiryId: open.id, code: open.code, merged: true, customerId: customer.id, assignedToId: open.assignedToId };
    }

    const code = await nextEnquiryCode(tx);
    const assignedToId = await pickAssignee(destinationId);
    const enquiry = await tx.enquiry.create({
      data: {
        code,
        ...(opts.receivedAt ? { createdAt: opts.receivedAt } : {}),
        customerId: customer.id,
        source: opts.sourceOverride ?? deriveSource(attribution),
        formId: sub.formKey,
        formName: sub.formName,
        sourcePageUrl: attribution.pageUrl,
        referrer: attribution.referrer,
        utmSource: attribution.utmSource,
        utmMedium: attribution.utmMedium,
        utmCampaign: attribution.utmCampaign,
        utmTerm: attribution.utmTerm,
        utmContent: attribution.utmContent,
        gclid: attribution.gclid,
        fbclid: attribution.fbclid,
        campaignId: campaign?.id,
        ...fields,
        specialRequirements: sub.specialRequirements,
        assignedToId,
        assignedAt: assignedToId ? new Date() : undefined,
        consentMarketing: !!opts.consent,
        rawPayload: (opts.rawPayload as object) ?? undefined,
        priority: sub.groupSize === 'LARGE_9_PLUS' || sub.packageTypePref === 'VIP Darshan' ? 'HIGH' : 'MEDIUM',
      },
    });
    await logActivity(
      { type: 'CREATED', title: `Enquiry received via ${sub.formName}`, enquiryId: enquiry.id, customerId: customer.id, userId: opts.createdById, meta: { pageUrl: attribution.pageUrl } },
      tx,
    );
    if (assignedToId) await logActivity({ type: 'ASSIGNED', title: 'Auto-assigned', enquiryId: enquiry.id, meta: { assignedToId } }, tx);
    return { enquiryId: enquiry.id, code, merged: false, customerId: customer.id, assignedToId };
  });

  if (opts.silent) emitToStaff('inbox:message', {}); // refreshes open screens only
  else if (!result.merged) await onNewEnquiry(result.enquiryId).catch((e) => logger.error(e, 'onNewEnquiry failed'));
  else if (result.assignedToId) {
    await notify(result.assignedToId, {
      type: 'ENQUIRY_REPEAT',
      title: `Repeat enquiry on ${result.code}`,
      body: `Customer submitted "${sub.formName}" again`,
      link: `/enquiries/${result.enquiryId}`,
    }).catch(() => undefined);
  }
  return { enquiryId: result.enquiryId, code: result.code, merged: result.merged, customerId: result.customerId };
}

/** Records a WhatsApp click (no phone yet) so it can be matched when the chat arrives. */
export async function createWhatsAppClickStub(sub: NormalisedSubmission, attribution: Attribution, raw: Record<string, unknown>) {
  const destination = sub.destinationSlug ? await prisma.destination.findUnique({ where: { slug: sub.destinationSlug } }) : null;
  const pkg = await matchPackage(sub.packageInterest, destination?.id);
  const code = await nextEnquiryCode();
  const e = await prisma.enquiry.create({
    data: {
      code,
      isStub: true,
      source: 'WHATSAPP_CLICK',
      formId: sub.formKey,
      formName: sub.formName,
      sourcePageUrl: attribution.pageUrl,
      referrer: attribution.referrer,
      utmSource: attribution.utmSource,
      utmMedium: attribution.utmMedium,
      utmCampaign: attribution.utmCampaign,
      gclid: attribution.gclid,
      fbclid: attribution.fbclid,
      destinationId: destination?.id ?? pkg?.destinationId,
      packageId: pkg?.id,
      packageInterest: sub.packageInterest,
      rawPayload: raw as object,
    },
  });
  return { enquiryId: e.id, code };
}

/**
 * Inbound WhatsApp message: match to a recent click stub (pre-filled text names the
 * package), else to an open enquiry, else create a new WhatsApp enquiry.
 */
type InboundResult<C> = { customer: C; /** null: shown and answered in Chat, but not (yet) a lead */ enquiryId: string | null; createdEnquiry: boolean };

/**
 * What to do with a chat message: 'lead' opens an enquiry, 'chat' only shows it (e.g. a plain "Hi"),
 * 'drop' ignores certain spam from a stranger. Someone with an earlier enquiry is always a lead.
 */
async function triageChat(input: LeadCheckInput, existingCustomerId?: string): Promise<'lead' | 'chat' | 'drop'> {
  if (existingCustomerId && (await prisma.enquiry.count({ where: { customerId: existingCustomerId } }))) return 'lead';
  const check = await verifyPotentialLead(input);
  if (check.valid) return 'lead';
  return !existingCustomerId && builtinLeadFilter(input).spam ? 'drop' : 'chat';
}

export async function handleInboundWhatsApp(phoneE164: string, profileName: string | undefined, text: string): Promise<InboundResult<Customer> | null> {
  const existingCustomer = await prisma.customer.findFirst({ where: { OR: [{ phone: phoneE164 }, { whatsapp: phoneE164 }], deletedAt: null } });
  const kind = await triageChat({ channel: 'WHATSAPP', senderName: profileName, phone: phoneE164, text }, existingCustomer?.id);
  if (kind === 'drop') return null;
  const { customer, created } = await findOrCreateCustomer({ name: profileName || 'WhatsApp contact', phone: phoneE164 });
  await touchInbound(customer.id);
  const open = await prisma.enquiry.findFirst({
    where: { customerId: customer.id, status: { in: [...OPEN_STATUSES] }, deletedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (open) return { customer, enquiryId: open.id, createdEnquiry: false };

  const { whatsappClickStubMatchHours } = await getSetting('sales');
  const stubs = await prisma.enquiry.findMany({
    where: { isStub: true, customerId: null, deletedAt: null, createdAt: { gte: new Date(Date.now() - whatsappClickStubMatchHours * 3_600_000) } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const lower = text.toLowerCase();
  const stub = stubs.find((s) => s.packageInterest && lower.includes(s.packageInterest.toLowerCase()));
  if (stub) {
    const assignedToId = await pickAssignee(stub.destinationId);
    await prisma.enquiry.update({
      where: { id: stub.id },
      data: { isStub: false, customerId: customer.id, assignedToId, assignedAt: assignedToId ? new Date() : undefined, createdAt: new Date() },
    });
    await logActivity({ type: 'STUB_MATCHED', title: 'WhatsApp chat matched to website click', enquiryId: stub.id, customerId: customer.id });
    await onNewEnquiry(stub.id, { channel: 'WHATSAPP', at: new Date() });
    return { customer, enquiryId: stub.id, createdEnquiry: true };
  }

  if (kind === 'chat') return { customer, enquiryId: null, createdEnquiry: false };
  return createChatEnquiry(customer, created, text, { source: 'WHATSAPP', formName: 'WhatsApp chat', via: 'WhatsApp', channel: 'WHATSAPP' });
}

/** A new enquiry from the first message of a chat (WhatsApp, Messenger or Instagram). */
async function createChatEnquiry<C extends { id: string }>(
  customer: C,
  created: boolean,
  text: string,
  opts: { source: EnquirySource; formName: string; via: string; channel: ChatChannel; /** when the customer wrote (default: now) */ at?: Date },
) {
  const destinationSlug = (await import('./formMapping')).detectDestination(text);
  const destination = destinationSlug ? await prisma.destination.findUnique({ where: { slug: destinationSlug } }) : null;
  const pkg = await matchPackage(text.match(/booking the (.+?) package/i)?.[1], destination?.id);
  const code = await nextEnquiryCode();
  const assignedToId = await pickAssignee(destination?.id);
  const at = opts.at ?? new Date();
  const old = Date.now() - at.getTime() > LIVE_MS;
  const e = await prisma.enquiry.create({
    data: {
      code,
      customerId: customer.id,
      ...(old ? { createdAt: at } : {}),
      source: opts.source,
      formName: opts.formName,
      destinationId: destination?.id ?? pkg?.destinationId,
      packageId: pkg?.id,
      packageInterest: pkg?.name,
      specialRequirements: text.slice(0, 1000),
      assignedToId,
      assignedAt: assignedToId ? new Date() : undefined,
    },
  });
  await logActivity({ type: 'CREATED', title: created ? `New contact messaged on ${opts.via}` : `Customer messaged on ${opts.via}`, enquiryId: e.id, customerId: customer.id });
  if (old) emitToStaff('inbox:message', {}); // refreshes open screens only
  else await onNewEnquiry(e.id, { channel: opts.channel, at });
  return { customer, enquiryId: e.id, createdEnquiry: true };
}

const CHAT_LEAD: Record<ChatChannel, { source: EnquirySource; formName: string; via: string }> = {
  WHATSAPP: { source: 'WHATSAPP', formName: 'WhatsApp chat', via: 'WhatsApp' },
  EMAIL: { source: 'EMAIL', formName: 'Email', via: 'email' },
  INSTAGRAM: { source: 'INSTAGRAM', formName: 'Instagram DM', via: 'Instagram' },
  MESSENGER: { source: 'FACEBOOK', formName: 'Messenger chat', via: 'Facebook Messenger' },
};
/** A lead for a chat that is already in the CRM. Always silent: the customer wrote before now. */
export async function openLeadFromHistory(customerId: string, channel: ChatChannel, text: string, at: Date) {
  return createChatEnquiry({ id: customerId }, false, text, { ...CHAT_LEAD[channel], channel, at: new Date(Math.min(at.getTime(), Date.now() - LIVE_MS - 1000)) });
}

/**
 * A Messenger / Instagram DM. The sender is known by their page-scoped id (stored on the
 * conversation), so the same person always lands on the same customer; they have no phone
 * number until staff add one.
 */
export async function handleInboundSocial(channel: 'MESSENGER' | 'INSTAGRAM', senderId: string, name: string | undefined, text: string, at?: Date): Promise<InboundResult<Customer> | null> {
  const via = channel === 'INSTAGRAM' ? 'Instagram' : 'Facebook Messenger';
  const existing = await prisma.conversation.findFirst({ where: { channel, externalId: senderId }, include: { customer: true }, orderBy: { createdAt: 'asc' } });
  let customer = existing?.customer ?? null;
  let created = false;
  if (customer?.deletedAt) customer = await prisma.customer.update({ where: { id: customer.id }, data: { deletedAt: null } });
  if (customer && name && /^(Instagram|Facebook) contact$/.test(customer.name)) customer = await prisma.customer.update({ where: { id: customer.id }, data: { name } });
  const kind = await triageChat({ channel, senderName: name, text }, customer?.id);
  if (kind === 'drop') return null;
  if (!customer) {
    customer = await prisma.customer.create({ data: { name: name || `${channel === 'INSTAGRAM' ? 'Instagram' : 'Facebook'} contact`, tags: [channel === 'INSTAGRAM' ? 'instagram' : 'facebook'] } });
    created = true;
  }
  await touchInbound(customer.id, at);
  const open = await prisma.enquiry.findFirst({
    where: { customerId: customer.id, status: { in: [...OPEN_STATUSES] }, deletedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (open) return { customer, enquiryId: open.id, createdEnquiry: false };
  if (kind === 'chat') return { customer, enquiryId: null, createdEnquiry: false };
  return createChatEnquiry(customer, created, text, { source: channel === 'INSTAGRAM' ? 'INSTAGRAM' : 'FACEBOOK', formName: channel === 'INSTAGRAM' ? 'Instagram DM' : 'Messenger chat', via, channel, at });
}

/**
 * An email that reached one of the connected mailboxes. The sender is matched on email
 * (live customers only); a lead is opened only when they have no open enquiry, and goes
 * through the same assignment and notifications as every other channel.
 */
export async function handleInboundEmail(fromEmail: string, name: string | undefined, subject: string, text: string, opts: { /** carries a mass-mailing footer */ bulk?: boolean } = {}): Promise<InboundResult<Customer> | null> {
  const verify = async () => (opts.bulk ? { valid: false } : verifyPotentialLead({ channel: 'EMAIL', senderName: name, email: fromEmail, subject, text }));
  const byEmail = { email: { equals: fromEmail, mode: 'insensitive' as const } };
  let customer =
    (await prisma.customer.findFirst({ where: { ...byEmail, deletedAt: null }, orderBy: { createdAt: 'asc' } })) ??
    (await prisma.customer.findFirst({ where: byEmail, orderBy: { createdAt: 'asc' } }));
  if (customer?.deletedAt) customer = await prisma.customer.update({ where: { id: customer.id }, data: { deletedAt: null } });
  let created = false;
  if (!customer) {
    if (!(await verify()).valid) return null;
    customer = await prisma.customer.create({ data: { name: name || fromEmail.split('@')[0], email: fromEmail, tags: ['email'] } });
    created = true;
  }
  const open = await prisma.enquiry.findFirst({
    where: { customerId: customer.id, status: { in: [...OPEN_STATUSES] }, deletedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (open) {
    await touchInbound(customer.id);
    return { customer, enquiryId: open.id, createdEnquiry: false };
  }
  if (!created) {
    if (!(await verify()).valid) {
      // a real customer's mail is always kept; more mail from a sender already marked Invalid is not
      const [invalid, all] = await Promise.all([prisma.enquiry.count({ where: { customerId: customer.id, status: 'INVALID' } }), prisma.enquiry.count({ where: { customerId: customer.id } })]);
      return all > 0 && invalid === all ? null : { customer, enquiryId: null, createdEnquiry: false };
    }
  }
  await touchInbound(customer.id);
  return createChatEnquiry(customer, created, `${subject}\n\n${text}`.trim(), { source: 'EMAIL', formName: 'Email', via: 'email', channel: 'EMAIL' });
}

const TERMINAL: EnquiryStatus[] = ['LOST', 'NOT_INTERESTED', 'INVALID'];

export async function changeStatus(
  enquiryId: string,
  status: EnquiryStatus,
  userId: string | null,
  extra: { lostReason?: LostReason; lostNote?: string; lostFollowUpDays?: number; lostFollowUpAt?: Date } = {},
) {
  const e = await prisma.enquiry.findUniqueOrThrow({ where: { id: enquiryId } });
  if (e.status === status) return e;
  if (status === 'LOST' && !extra.lostReason) throw badRequest('A lost reason is required');
  const updated = await prisma.enquiry.update({
    where: { id: enquiryId },
    data: {
      status,
      lostReason: TERMINAL.includes(status) ? (extra.lostReason ?? (status === 'LOST' ? undefined : 'OTHER')) : null,
      lostNote: TERMINAL.includes(status) ? extra.lostNote : null,
      firstResponseAt: e.firstResponseAt ?? (e.status === 'NEW' && status !== 'INVALID' ? new Date() : undefined),
      isStub: false,
    },
  });
  await logActivity({
    type: 'STATUS_CHANGE',
    title: `Status: ${e.status.replace(/_/g, ' ')} → ${status.replace(/_/g, ' ')}`,
    enquiryId,
    customerId: e.customerId,
    userId,
    meta: { from: e.status, to: status, lostReason: extra.lostReason, lostNote: extra.lostNote },
  });
  emitToStaff('enquiry:updated', { id: enquiryId, status });
  emitAutomationEvent('ENQUIRY_STATUS_CHANGED', {
    entityType: 'Enquiry',
    entityId: enquiryId,
    enquiryId,
    customerId: e.customerId,
    actorUserId: userId,
    dedupeKey: `${enquiryId}:${e.status}>${status}:${Math.floor(Date.now() / 60_000)}`,
    facts: {
      statusFrom: e.status,
      statusTo: status,
      statusLabel: status.replace(/_/g, ' ').toLowerCase(),
      ...(status === 'LOST' && extra.lostFollowUpDays !== undefined ? { lostFollowUpDays: extra.lostFollowUpDays } : {}),
      ...(status === 'LOST' && extra.lostFollowUpAt ? { lostFollowUpAt: extra.lostFollowUpAt.toISOString() } : {}),
    },
  });
  if (status === 'QUOTE_SENT') await (await import('./quotation.service')).ensureQuotationForQuoteSent(enquiryId, userId);
  if (status === 'BOOKED') await (await import('./booking.service')).ensureBookingForEnquiry(enquiryId, userId);
  return updated;
}
