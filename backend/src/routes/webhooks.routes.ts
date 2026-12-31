/**
 * Inbound webhooks. Every call is logged in WebhookEvent, deduplicated by
 * (provider, eventId), signature-checked, and failed events can be retried
 * (automatically by the jobs runner, or manually from Settings → Webhooks).
 */
import crypto from 'crypto';
import { Router, type Request } from 'express';
import { prisma } from '../lib/prisma';
import { ah, HttpError, notFound } from '../lib/http';
import { logger } from '../lib/logger';
import { getCredentials, metaAppSecrets, metaVerifyTokens, setStatus, WHATSAPP_LINES } from '../integrations/registry';
import { lineForPhoneNumberId, verifyMetaSignature } from '../integrations/whatsapp';
import { graphWithPage, senderProfile } from '../integrations/meta';
import { safeEqual, sha256 } from '../lib/crypto';
import { normalizePhone } from '../lib/phone';
import { handleInboundWhatsApp, handleInboundSocial, createEnquiryFromSubmission } from '../services/enquiry.service';
import { onInboundMessage } from '../services/automation';
import { getConversation } from '../services/messaging.service';
import { emitToStaff } from '../lib/socket';
import { notify } from '../lib/audit';
import { normaliseSubmission } from '../services/formMapping';
import { applyChange, fillMedia, settleChanges, waContent, waMeta, type WaMessage } from '../services/waMessages';

const r = Router();

type Processor = (payload: Record<string, unknown>) => Promise<void>;

async function record(provider: string, eventId: string, type: string | undefined, payload: unknown, signatureValid: boolean) {
  // A forged (unsigned) request must never occupy a real event id: if it did, the genuine
  // signed delivery would later be dropped as a "duplicate".
  const id = signatureValid ? eventId : `invalid:${crypto.randomUUID()}:${eventId}`.slice(0, 190);
  try {
    return await prisma.webhookEvent.create({ data: { provider, eventId: id, type, payload: payload as object, signatureValid, status: signatureValid ? 'RECEIVED' : 'IGNORED' } });
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') return null; // duplicate delivery – already handled
    throw e;
  }
}

async function run(eventRowId: string, processor: Processor) {
  const ev = await prisma.webhookEvent.findUniqueOrThrow({ where: { id: eventRowId } });
  try {
    await processor(ev.payload as Record<string, unknown>);
    await prisma.webhookEvent.update({ where: { id: ev.id }, data: { status: 'PROCESSED', processedAt: new Date(), attempts: { increment: 1 }, error: null } });
  } catch (e) {
    logger.error({ err: e, provider: ev.provider, eventId: ev.eventId }, 'webhook processing failed');
    await prisma.webhookEvent.update({ where: { id: ev.id }, data: { status: 'FAILED', attempts: { increment: 1 }, error: (e as Error).message.slice(0, 1000) } });
  }
}

// ───────────── WhatsApp Cloud API ─────────────
interface WaStatus {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  errors?: { title?: string; message?: string }[];
}

const processWhatsAppMessage: Processor = async (p) => {
  const m = p.message as WaMessage;
  const line = (p.line as string | undefined) ?? null;
  const phone = normalizePhone(`+${m.from}`);
  if (!phone) throw new Error(`Unparseable WhatsApp number ${m.from}`);
  const c = waContent(m, line);
  if (m.type === 'edit' || m.type === 'revoke') {
    // A correction of an earlier message: no new lead, unread count or automatic reply.
    if (await applyChange(m, c, 'INBOUND', tsDate(m.timestamp))) {
      const conv = await prisma.conversation.findFirst({ where: { messages: { some: { externalId: c.changeOf } } }, select: { id: true } });
      emitToStaff('inbox:message', { conversationId: conv?.id });
      return;
    }
    if (m.type === 'revoke') return; // it deleted something the CRM never had
  }
  const resWa = await handleInboundWhatsApp(phone, p.profileName as string | undefined, c.trigger);
  if (!resWa) return;
  const { customer, enquiryId } = resWa;
  const conv = await getConversation(customer.id, 'WHATSAPP', phone, line);
  const existingMsg = await prisma.message.findUnique({ where: { externalId: m.id }, select: { id: true } });
  const stored = await prisma.message.upsert({
    where: { externalId: m.id },
    create: {
      conversationId: conv.id,
      direction: 'INBOUND',
      channel: 'WHATSAPP',
      body: c.body,
      mediaUrl: c.mediaUrl,
      status: 'RECEIVED',
      externalId: m.id,
      meta: { type: m.type, enquiryId, ...(line ? { account: line } : {}), ...waMeta(c) } as never,
    },
    update: {},
  });
  await prisma.conversation.update({ where: { id: conv.id }, data: { unreadCount: { increment: 1 }, lastMessageAt: new Date() } });
  emitToStaff('inbox:message', { conversationId: conv.id, customerName: customer.name, preview: c.preview.slice(0, 80) });
  if (!existingMsg) onInboundMessage({ customerId: customer.id, enquiryId, messageId: stored.id, channel: 'WHATSAPP', text: c.trigger });
  const enquiry = enquiryId ? await prisma.enquiry.findUnique({ where: { id: enquiryId }, select: { assignedToId: true, code: true } }) : null;
  if (enquiry?.assignedToId) await notify(enquiry.assignedToId, { type: 'WHATSAPP', title: `WhatsApp from ${customer.name}`, body: c.preview.slice(0, 140), link: `/inbox/${conv.id}` });
};

const processWhatsAppStatus: Processor = async (p) => {
  const s = p.status as WaStatus;
  const map = { sent: 'SENT', delivered: 'DELIVERED', read: 'READ', failed: 'FAILED' } as const;
  await prisma.message.updateMany({
    where: { externalId: s.id },
    data: {
      status: map[s.status],
      ...(s.status === 'delivered' ? { deliveredAt: new Date() } : {}),
      ...(s.status === 'read' ? { readAt: new Date() } : {}),
      ...(s.status === 'failed' ? { error: s.errors?.[0]?.message || s.errors?.[0]?.title || 'Delivery failed' } : {}),
    },
  });
};

// ───────────── WhatsApp Business app coexistence ─────────────
/** A chat partner known only from the Business app: a customer without opening a lead. */
async function waContactCustomer(phone: string, name?: string) {
  const found = await prisma.customer.findUnique({ where: { phone } });
  if (found) {
    if (found.deletedAt) return prisma.customer.update({ where: { id: found.id }, data: { deletedAt: null } });
    return found;
  }
  return prisma.customer.create({ data: { name: name || 'WhatsApp contact', phone, whatsapp: phone, tags: ['whatsapp'] } });
}

const tsDate = (ts?: string) => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
};

/** A message the business sent from the WhatsApp Business app (or a linked device) on the phone. */
const processWhatsAppEcho: Processor = async (p) => {
  const m = p.message as WaMessage;
  const line = (p.line as string | undefined) ?? null;
  const phone = m.to ? normalizePhone(`+${m.to}`) : null;
  if (!phone) return; // recipient known only by username: nothing to attach it to
  const c = waContent(m, line);
  const createdAt = tsDate(m.timestamp);
  const changed = await applyChange(m, c, 'OUTBOUND', createdAt);
  if (!changed && m.type === 'revoke') return;
  const customer = await waContactCustomer(phone);
  const conv = await getConversation(customer.id, 'WHATSAPP', phone, line);
  if (changed) return void emitToStaff('inbox:message', { conversationId: conv.id });
  await prisma.message.upsert({
    where: { externalId: m.id },
    create: {
      conversationId: conv.id,
      direction: 'OUTBOUND',
      channel: 'WHATSAPP',
      body: c.body,
      mediaUrl: c.mediaUrl,
      status: 'SENT',
      externalId: m.id,
      createdAt,
      meta: { type: m.type, sentFrom: 'whatsapp_business_app', ...(line ? { account: line } : {}), ...waMeta(c) } as never,
    },
    update: {},
  });
  if (createdAt > conv.lastMessageAt) await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: createdAt } });
  emitToStaff('inbox:message', { conversationId: conv.id, customerName: customer.name, preview: c.preview.slice(0, 80) });
};

interface WaHistoryThread {
  id: string;
  context?: { wa_id?: string };
  messages?: (WaMessage & { history_context?: { status?: string } })[];
}

const HISTORY_STATUS: Record<string, 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = { SENT: 'SENT', DELIVERED: 'DELIVERED', READ: 'READ', PLAYED: 'READ', ERROR: 'FAILED' };

/** One chat from the up-to-6-months history the owner chose to share. Old chats never open leads. */
const processWhatsAppHistory: Processor = async (p) => {
  const t = p.thread as WaHistoryThread;
  const line = (p.line as string | undefined) ?? null;
  const waId = t.context?.wa_id ?? t.id;
  const phone = normalizePhone(`+${waId}`);
  if (!phone || !t.messages?.length) return;
  const customer = await waContactCustomer(phone);
  const conv = await getConversation(customer.id, 'WHATSAPP', phone, line);
  const rows = t.messages.map((m) => {
    const inbound = m.from === waId;
    const c = waContent(m, line);
    return {
      conversationId: conv.id,
      direction: inbound ? ('INBOUND' as const) : ('OUTBOUND' as const),
      channel: 'WHATSAPP' as const,
      body: c.body,
      mediaUrl: c.mediaUrl,
      status: inbound ? ('RECEIVED' as const) : (HISTORY_STATUS[String(m.history_context?.status ?? '').toUpperCase()] ?? 'SENT'),
      externalId: m.id,
      createdAt: tsDate(m.timestamp),
      meta: { type: m.type, history: true, ...(line ? { account: line } : {}), ...waMeta(c) } as never,
    };
  });
  await prisma.message.createMany({ data: rows, skipDuplicates: true });
  const latest = rows.reduce((d, r) => (r.createdAt > d ? r.createdAt : d), conv.lastMessageAt);
  if (latest > conv.lastMessageAt) await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: latest } });
  await settleChanges(conv.id);
};

/** The photo, video or file of a shared old message: Meta sends it apart from the history, under the same message id. */
const processWhatsAppHistoryMedia: Processor = async (p) => {
  const m = p.message as WaMessage;
  const line = (p.line as string | undefined) ?? null;
  if (await fillMedia(m, line)) return;
  const own = String(p.ownNumber ?? '').replace(/\D/g, '');
  const partner = m.to && (!own || m.from === own) ? m.to : m.from !== own ? m.from : undefined;
  // Ours, without saying to whom: the history part that tells may still be on its way, so this is retried.
  if (!partner) throw new Error('The old message this file belongs to has not arrived yet');
  await processWhatsAppHistory({ thread: { id: partner, messages: [m] }, line });
};

interface WaStateSync {
  type?: string;
  action?: string;
  contact?: { full_name?: string; first_name?: string; phone_number?: string };
}

/** Contact names from the phone's address book: only fills placeholder names, never creates customers. */
const processWhatsAppContacts: Processor = async (p) => {
  for (const s of (p.items as WaStateSync[]) ?? []) {
    if (s.type && s.type !== 'contact') continue;
    if (s.action && s.action !== 'add') continue;
    const name = s.contact?.full_name || s.contact?.first_name;
    const phone = s.contact?.phone_number ? normalizePhone(`+${s.contact.phone_number.replace(/^\+/, '')}`) : null;
    if (!name || !phone) continue;
    await prisma.customer.updateMany({ where: { phone, name: { in: ['WhatsApp contact', 'Website visitor'] } }, data: { name } });
  }
};

/** Meta disconnected the CRM from a coexistence number (owner removed it, inactivity, re-registered). */
const processWhatsAppAccountUpdate: Processor = async (p) => {
  const v = p.value as { event?: string; disconnection_info?: { reason?: string } };
  if (v.event !== 'PARTNER_REMOVED') return;
  const wabaId = p.wabaId as string | undefined;
  for (const line of WHATSAPP_LINES) {
    const c = await getCredentials<{ businessAccountId?: string }>(line);
    if (wabaId && c?.config.businessAccountId === wabaId) {
      await setStatus(line, false, `Disconnected by Meta: ${v.disconnection_info?.reason ?? 'partner removed'}. Reconnect from Settings.`);
    }
  }
};

// ───────────── Messenger & Instagram direct messages ─────────────
interface SocialEvent {
  sender: { id: string };
  recipient: { id: string };
  timestamp?: number;
  message?: { mid: string; text?: string; is_echo?: boolean; is_deleted?: boolean; is_unsupported?: boolean; attachments?: { type?: string; payload?: { url?: string } }[] };
  postback?: { mid?: string; title?: string; payload?: string };
}

function socialText(ev: SocialEvent) {
  const m = ev.message;
  if (m?.text) return m.text;
  if (m?.attachments?.length) return m.attachments.map((a) => `[${a.type ?? 'attachment'}]`).join(' ');
  if (m?.is_deleted) return '[revoke message]';
  if (m?.is_unsupported) return '[unsupported message]';
  if (ev.postback?.title) return ev.postback.title;
  return '[message]';
}

const processSocialMessage: Processor = async (p) => {
  const channel = p.channel as 'MESSENGER' | 'INSTAGRAM';
  const ev = p.event as SocialEvent;
  const mid = ev.message?.mid ?? ev.postback?.mid;
  if (!mid) return;
  const text = socialText(ev);
  const attachments = (ev.message?.attachments ?? [])
    .filter((a) => a.payload?.url)
    .map((a) => ({ type: a.type ?? 'file', url: a.payload!.url! }));
  const mediaUrl = attachments[0]?.url;

  // Echo: a reply sent from the Page / Instagram app (or by the CRM itself). Show it in the
  // thread so the CRM has the whole conversation; the CRM's own sends are already logged.
  if (ev.message?.is_echo) {
    const conv = await prisma.conversation.findFirst({ where: { channel, externalId: ev.recipient.id } });
    if (!conv) return;
    await prisma.message.upsert({
      where: { externalId: mid },
      create: { conversationId: conv.id, direction: 'OUTBOUND', channel, body: text, mediaUrl, status: 'SENT', externalId: mid, meta: { via: 'meta_app', ...(attachments.length ? { attachments } : {}) } as never },
      update: {},
    });
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
    emitToStaff('inbox:message', { conversationId: conv.id });
    return;
  }

  const senderId = ev.sender.id;
  const known = await prisma.conversation.findFirst({ where: { channel, externalId: senderId }, select: { id: true } });
  const profile = known ? {} : await senderProfile(channel, senderId);
  const resSocial = await handleInboundSocial(channel, senderId, profile.name, text);
  if (!resSocial) return;
  const { customer, enquiryId } = resSocial;
  const conv = await getConversation(customer.id, channel, senderId);
  const existingMsg = await prisma.message.findUnique({ where: { externalId: mid }, select: { id: true } });
  const stored = await prisma.message.upsert({
    where: { externalId: mid },
    create: {
      conversationId: conv.id,
      direction: 'INBOUND',
      channel,
      body: text,
      mediaUrl,
      status: 'RECEIVED',
      externalId: mid,
      meta: { enquiryId, ...(profile.username ? { username: profile.username } : {}), ...(attachments.length ? { attachments } : {}) } as never,
    },
    update: {},
  });
  await prisma.conversation.update({ where: { id: conv.id }, data: { unreadCount: { increment: 1 }, lastMessageAt: new Date() } });
  emitToStaff('inbox:message', { conversationId: conv.id, customerName: customer.name, preview: text.slice(0, 80) });
  if (!existingMsg) onInboundMessage({ customerId: customer.id, enquiryId, messageId: stored.id, channel, text });
  const enquiry = enquiryId ? await prisma.enquiry.findUnique({ where: { id: enquiryId }, select: { assignedToId: true } }) : null;
  const label = channel === 'INSTAGRAM' ? 'Instagram' : 'Messenger';
  if (enquiry?.assignedToId) await notify(enquiry.assignedToId, { type: channel, title: `${label} message from ${customer.name}`, body: text.slice(0, 140), link: `/inbox/${conv.id}` });
};

// ───────────── Meta Lead Ads (Facebook + Instagram) ─────────────
const processMetaLead: Processor = async (p) => {
  const lead = await graphWithPage<{ field_data?: { name: string; values: string[] }[]; campaign_name?: string; ad_name?: string; platform?: string }>(
    `/${p.leadgenId}?fields=field_data,campaign_name,ad_name,platform,form_id`,
  );
  if (!lead.field_data) throw new Error('Could not fetch lead');
  const instagram = String(lead.platform ?? '').toLowerCase() === 'ig' || String(lead.platform ?? '').toLowerCase() === 'instagram';
  const payload = Object.fromEntries(lead.field_data.map((f) => [f.name, f.values?.[0]]));
  const sub = normaliseSubmission(payload, { formKey: `meta_${p.formId ?? 'lead'}`, formName: instagram ? 'Instagram Lead Ad' : 'Facebook Lead Ad', kind: 'ENQUIRY' });
  await createEnquiryFromSubmission(
    sub,
    { utmSource: instagram ? 'instagram' : 'facebook', utmMedium: 'lead_ad', utmCampaign: lead.campaign_name },
    { sourceOverride: instagram ? 'INSTAGRAM' : 'META_LEAD_AD', rawPayload: payload },
  );
};

// ───────────── One endpoint for the whole Meta app ─────────────
/**
 * GET: Meta's subscription handshake (any configured verify token is accepted).
 * POST: WhatsApp, Page (Messenger + Lead Ads) and Instagram deliveries. /meta is the URL to
 * use for a single Meta app; /whatsapp and /meta-leads are kept so older setups keep working.
 */
const handshake = ah(async (req, res) => {
  const tokens = await metaVerifyTokens();
  const given = String(req.query['hub.verify_token'] ?? '');
  if (req.query['hub.mode'] === 'subscribe' && given && tokens.some((t) => safeEqual(t, given))) return res.status(200).type('text/plain').send(String(req.query['hub.challenge']));
  res.sendStatus(403);
});

type MetaEntry = {
  id?: string;
  changes?: {
    field?: string;
    value?: {
      messages?: WaMessage[];
      statuses?: WaStatus[];
      contacts?: { profile?: { name?: string }; wa_id?: string }[];
      metadata?: { phone_number_id?: string; display_phone_number?: string };
      leadgen_id?: string;
      form_id?: string;
      message_echoes?: WaMessage[];
      history?: { metadata?: { chunk_order?: number }; threads?: WaHistoryThread[] }[];
      state_sync?: WaStateSync[];
      event?: string;
    };
  }[];
  messaging?: SocialEvent[];
};

const receive = (fallbackProvider: string) =>
  ah(async (req: Request, res) => {
    const secrets = await metaAppSecrets();
    const header = req.headers['x-hub-signature-256'] as string | undefined;
    const valid = secrets.some((secret) => verifyMetaSignature(req.rawBody, header, secret));
    if (!valid) {
      await record(fallbackProvider, sha256(req.rawBody?.toString() || ''), 'invalid_signature', req.body, false);
      throw new HttpError(401, 'Invalid signature');
    }
    // Acknowledge quickly; Meta retries on non-2xx.
    res.sendStatus(200);
    const object = String(req.body?.object ?? '');
    for (const entry of (req.body?.entry ?? []) as MetaEntry[]) {
      for (const change of entry.changes ?? []) {
        const v = change.value ?? {};
        if (v.leadgen_id) {
          const ev = await record('meta_leads', v.leadgen_id, 'leadgen', { leadgenId: v.leadgen_id, formId: v.form_id }, true);
          if (ev) await run(ev.id, processMetaLead);
          continue;
        }
        const line = await lineForPhoneNumberId(v.metadata?.phone_number_id);
        if (change.field === 'account_update') {
          const ev = await record('whatsapp', `account:${entry.id}:${sha256(JSON.stringify(v))}`, 'account', { value: v, wabaId: entry.id }, true);
          if (ev) await run(ev.id, processWhatsAppAccountUpdate);
          continue;
        }
        if (change.field === 'history') {
          for (const m of [...(v.messages ?? []), ...(v.message_echoes ?? [])]) {
            const ev = await record('whatsapp', `media:${m.id}`, 'history_media', { message: m, line, ownNumber: v.metadata?.display_phone_number }, true);
            if (ev) await run(ev.id, processWhatsAppHistoryMedia);
          }
        }
        for (const m of change.field === 'history' ? [] : (v.message_echoes ?? [])) {
          const ev = await record('whatsapp', `echo:${m.id}`, 'echo', { message: m, line }, true);
          if (ev) await run(ev.id, processWhatsAppEcho);
        }
        for (const h of v.history ?? []) {
          for (const thread of h.threads ?? []) {
            const first = thread.messages?.[0]?.id ?? '';
            const ev = await record('whatsapp', `history:${thread.id}:${h.metadata?.chunk_order ?? 0}:${first}`.slice(0, 190), 'history', { thread, line }, true);
            if (ev) await run(ev.id, processWhatsAppHistory);
          }
        }
        if (v.state_sync?.length) {
          const ev = await record('whatsapp', `contacts:${sha256(JSON.stringify(v.state_sync))}`, 'contacts', { items: v.state_sync }, true);
          if (ev) await run(ev.id, processWhatsAppContacts);
        }
        for (const m of change.field === 'history' ? [] : (v.messages ?? [])) {
          const profileName = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
          const ev = await record('whatsapp', `msg:${m.id}`, 'message', { message: m, profileName, line }, true);
          if (ev) await run(ev.id, processWhatsAppMessage);
        }
        for (const s of v.statuses ?? []) {
          const ev = await record('whatsapp', `status:${s.id}:${s.status}`, 'status', { status: s }, true);
          if (ev) await run(ev.id, processWhatsAppStatus);
        }
      }
      const channel = object === 'instagram' ? 'INSTAGRAM' : 'MESSENGER';
      for (const e of entry.messaging ?? []) {
        const mid = e.message?.mid ?? e.postback?.mid;
        if (!mid) continue; // delivery / read receipts
        const provider = channel === 'INSTAGRAM' ? 'instagram' : 'messenger';
        const ev = await record(provider, `${e.message?.is_echo ? 'echo' : 'msg'}:${mid}`, 'message', { channel, event: e }, true);
        if (ev) await run(ev.id, processSocialMessage);
      }
    }
  });

r.get('/meta', handshake);
r.post('/meta', receive('meta'));
r.get('/whatsapp', handshake);
r.post('/whatsapp', receive('whatsapp'));
r.get('/meta-leads', handshake);
r.post('/meta-leads', receive('meta_leads'));

const PROCESSORS: Record<string, (type: string | null) => Processor | null> = {
  whatsapp: (t) =>
    ({
      message: processWhatsAppMessage,
      status: processWhatsAppStatus,
      echo: processWhatsAppEcho,
      history: processWhatsAppHistory,
      history_media: processWhatsAppHistoryMedia,
      contacts: processWhatsAppContacts,
      account: processWhatsAppAccountUpdate,
    })[t ?? ''] ?? null,
  meta_leads: () => processMetaLead,
  messenger: () => processSocialMessage,
  instagram: () => processSocialMessage,
};

export async function retryWebhook(id: string) {
  const ev = await prisma.webhookEvent.findUnique({ where: { id } });
  if (!ev) throw notFound('Webhook event');
  if (!ev.signatureValid) return { ok: false, detail: 'Events with an invalid signature are never processed' };
  const proc = PROCESSORS[ev.provider]?.(ev.type);
  if (!proc) return { ok: false, detail: 'No processor for this event type' };
  await run(ev.id, proc);
  const after = await prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
  return { ok: after.status === 'PROCESSED', status: after.status, error: after.error };
}

// ───────────── FastAPI / n8n Inbound Potential Lead Webhook ─────────────
const automationLeadHandler = ah(async (req: Request, res) => {
  const creds = await getCredentials<{ inboundSecret?: string }>('automation');
  const expected = creds?.config.inboundSecret;
  const auth = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : '';
  const given = String(req.headers['x-tb-webhook-secret'] || auth || req.body?.secret || '');
  if (!expected || !given || !safeEqual(expected, given)) throw new HttpError(401, 'Invalid webhook secret');

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const sub = normaliseSubmission(body, {
    formKey: String(body.formKey || body.form_key || 'automation_webhook'),
    formName: String(body.formName || body.form_name || 'FastAPI / n8n Lead'),
    kind: 'ENQUIRY',
  });
  const result = await createEnquiryFromSubmission(
    sub,
    {
      utmSource: body.utmSource ? String(body.utmSource) : body.utm_source ? String(body.utm_source) : 'automation',
      utmMedium: body.utmMedium ? String(body.utmMedium) : body.utm_medium ? String(body.utm_medium) : 'webhook',
      utmCampaign: body.utmCampaign ? String(body.utmCampaign) : body.utm_campaign ? String(body.utm_campaign) : undefined,
      pageUrl: body.pageUrl ? String(body.pageUrl) : undefined,
    },
    { rawPayload: body },
  );
  res.status(201).json({ ok: true, id: result.enquiryId, code: result.code, merged: result.merged });
});

r.post('/leads', automationLeadHandler);
r.post('/n8n', automationLeadHandler);

/** Called by the jobs runner: retry failed events with back-off, up to 5 attempts. */
export async function retryFailedWebhooks() {
  const failed = await prisma.webhookEvent.findMany({ where: { status: 'FAILED', attempts: { lt: 5 } }, take: 20, orderBy: { createdAt: 'asc' } });
  for (const ev of failed) {
    const waitMs = 2 ** ev.attempts * 60_000;
    if (Date.now() - ev.createdAt.getTime() < waitMs) continue;
    await retryWebhook(ev.id);
  }
}

export default r;
