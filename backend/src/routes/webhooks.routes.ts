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
import { metaAppSecrets, metaVerifyTokens } from '../integrations/registry';
import { lineForPhoneNumberId, verifyMetaSignature } from '../integrations/whatsapp';
import { graphWithPage, senderProfile } from '../integrations/meta';
import { safeEqual, sha256 } from '../lib/crypto';
import { normalizePhone } from '../lib/phone';
import { handleInboundWhatsApp, handleInboundSocial, createEnquiryFromSubmission } from '../services/enquiry.service';
import { getConversation } from '../services/messaging.service';
import { emitToStaff } from '../lib/socket';
import { notify } from '../lib/audit';
import { normaliseSubmission } from '../services/formMapping';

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
interface WaMessage {
  id: string;
  from: string;
  type: string;
  timestamp?: string;
  text?: { body: string };
  button?: { text: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
  image?: { id?: string; mime_type?: string; caption?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  document?: { id?: string; mime_type?: string; caption?: string; filename?: string };
}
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
  const text =
    m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.image?.caption ?? m.video?.caption ?? m.document?.caption ?? `[${m.type} message]`;
  const waMedia = m.image ?? m.video ?? m.audio ?? m.document;
  const waMediaId = waMedia?.id;
  const waMediaUrl = waMediaId ? `/api/inbox/wa-media/${encodeURIComponent(waMediaId)}${line ? `?line=${encodeURIComponent(line)}` : ''}` : undefined;
  const waAttachment = waMediaId
    ? [{ type: m.type === 'document' ? 'file' : m.type, url: waMediaUrl, name: m.document?.filename, mimeType: waMedia?.mime_type }]
    : undefined;
  const { customer, enquiryId } = await handleInboundWhatsApp(phone, p.profileName as string | undefined, text);
  const conv = await getConversation(customer.id, 'WHATSAPP', phone, line);
  await prisma.message.upsert({
    where: { externalId: m.id },
    create: {
      conversationId: conv.id,
      direction: 'INBOUND',
      channel: 'WHATSAPP',
      body: text,
      mediaUrl: waMediaUrl,
      status: 'RECEIVED',
      externalId: m.id,
      meta: { type: m.type, enquiryId, ...(line ? { account: line } : {}), ...(waAttachment ? { attachments: waAttachment } : {}) } as never,
    },
    update: {},
  });
  await prisma.conversation.update({ where: { id: conv.id }, data: { unreadCount: { increment: 1 }, lastMessageAt: new Date() } });
  emitToStaff('inbox:message', { conversationId: conv.id, customerName: customer.name, preview: text.slice(0, 80) });
  const enquiry = await prisma.enquiry.findUnique({ where: { id: enquiryId }, select: { assignedToId: true, code: true } });
  if (enquiry?.assignedToId) await notify(enquiry.assignedToId, { type: 'WHATSAPP', title: `WhatsApp from ${customer.name}`, body: text.slice(0, 140), link: `/inbox/${conv.id}` });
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

// ───────────── Messenger & Instagram direct messages ─────────────
interface SocialEvent {
  sender: { id: string };
  recipient: { id: string };
  timestamp?: number;
  message?: { mid: string; text?: string; is_echo?: boolean; attachments?: { type?: string; payload?: { url?: string } }[] };
  postback?: { mid?: string; title?: string; payload?: string };
}

function socialText(ev: SocialEvent) {
  const m = ev.message;
  if (m?.text) return m.text;
  if (m?.attachments?.length) return m.attachments.map((a) => `[${a.type ?? 'attachment'}]`).join(' ');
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
  const { customer, enquiryId } = await handleInboundSocial(channel, senderId, profile.name, text);
  const conv = await getConversation(customer.id, channel, senderId);
  await prisma.message.upsert({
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
  const enquiry = await prisma.enquiry.findUnique({ where: { id: enquiryId }, select: { assignedToId: true } });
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
  changes?: { field?: string; value?: { messages?: WaMessage[]; statuses?: WaStatus[]; contacts?: { profile?: { name?: string }; wa_id?: string }[]; metadata?: { phone_number_id?: string }; leadgen_id?: string; form_id?: string } }[];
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
        for (const m of v.messages ?? []) {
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
  whatsapp: (t) => (t === 'message' ? processWhatsAppMessage : t === 'status' ? processWhatsAppStatus : null),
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
