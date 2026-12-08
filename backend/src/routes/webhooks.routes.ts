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
import { getCredentials, setStatus } from '../integrations/registry';
import { verifyMetaSignature, type WaConfig } from '../integrations/whatsapp';
import { sha256 } from '../lib/crypto';
import { normalizePhone } from '../lib/phone';
import { handleInboundWhatsApp, createEnquiryFromSubmission } from '../services/enquiry.service';
import { getConversation } from '../services/messaging.service';
import { emitToStaff } from '../lib/socket';
import { notify } from '../lib/audit';
import { env } from '../config/env';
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
  image?: { caption?: string };
  document?: { caption?: string; filename?: string };
}
interface WaStatus {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  errors?: { title?: string; message?: string }[];
}

const processWhatsAppMessage: Processor = async (p) => {
  const m = p.message as WaMessage;
  const phone = normalizePhone(`+${m.from}`);
  if (!phone) throw new Error(`Unparseable WhatsApp number ${m.from}`);
  const text =
    m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.image?.caption ?? m.document?.caption ?? `[${m.type} message]`;
  const { customer, enquiryId } = await handleInboundWhatsApp(phone, p.profileName as string | undefined, text);
  const conv = await getConversation(customer.id, 'WHATSAPP', phone);
  await prisma.message.upsert({
    where: { externalId: m.id },
    create: { conversationId: conv.id, direction: 'INBOUND', channel: 'WHATSAPP', body: text, status: 'RECEIVED', externalId: m.id, meta: { type: m.type, enquiryId } },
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

r.get(
  '/whatsapp',
  ah(async (req, res) => {
    const creds = await getCredentials<WaConfig>('whatsapp');
    const expected = creds?.config.verifyToken || env.WHATSAPP_VERIFY_TOKEN;
    if (req.query['hub.mode'] === 'subscribe' && expected && req.query['hub.verify_token'] === expected) return res.status(200).type('text/plain').send(String(req.query['hub.challenge']));
    res.sendStatus(403);
  }),
);

r.post(
  '/whatsapp',
  ah(async (req, res) => {
    const creds = await getCredentials<WaConfig>('whatsapp');
    const valid = verifyMetaSignature(req.rawBody, req.headers['x-hub-signature-256'] as string, creds?.config.appSecret || '');
    if (!valid) {
      await record('whatsapp', sha256(req.rawBody?.toString() || ''), 'invalid_signature', req.body, false);
      throw new HttpError(401, 'Invalid signature');
    }
    // Acknowledge quickly; Meta retries on non-2xx.
    res.sendStatus(200);
    const entries = (req.body?.entry ?? []) as { changes?: { value?: { messages?: WaMessage[]; statuses?: WaStatus[]; contacts?: { profile?: { name?: string }; wa_id?: string }[] } }[] }[];
    for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        const v = change.value ?? {};
        for (const m of v.messages ?? []) {
          const profileName = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
          const ev = await record('whatsapp', `msg:${m.id}`, 'message', { message: m, profileName }, true);
          if (ev) await run(ev.id, processWhatsAppMessage);
        }
        for (const s of v.statuses ?? []) {
          const ev = await record('whatsapp', `status:${s.id}:${s.status}`, 'status', { status: s }, true);
          if (ev) await run(ev.id, processWhatsAppStatus);
        }
      }
    }
  }),
);

// ───────────── Meta Lead Ads (optional) ─────────────
const processMetaLead: Processor = async (p) => {
  const creds = await getCredentials<{ pageAccessToken: string }>('meta_leads');
  if (!creds) throw new Error('Meta Lead Ads not configured');
  const res = await fetch(`https://graph.facebook.com/v21.0/${p.leadgenId}?access_token=${encodeURIComponent(creds.config.pageAccessToken)}`, { signal: AbortSignal.timeout(15_000) });
  const lead = (await res.json()) as { field_data?: { name: string; values: string[] }[]; campaign_name?: string; error?: { message: string } };
  if (!res.ok || !lead.field_data) throw new Error(lead.error?.message || 'Could not fetch lead');
  const payload = Object.fromEntries(lead.field_data.map((f) => [f.name, f.values?.[0]]));
  const sub = normaliseSubmission(payload, { formKey: `meta_${p.formId ?? 'lead'}`, formName: 'Meta Lead Ad', kind: 'ENQUIRY' });
  await createEnquiryFromSubmission(sub, { utmSource: 'facebook', utmMedium: 'lead_ad', utmCampaign: lead.campaign_name }, { sourceOverride: 'META_LEAD_AD', rawPayload: payload });
};

r.get(
  '/meta-leads',
  ah(async (req, res) => {
    const creds = await getCredentials<{ verifyToken: string }>('meta_leads');
    if (req.query['hub.mode'] === 'subscribe' && creds?.config.verifyToken && req.query['hub.verify_token'] === creds.config.verifyToken) {
      await setStatus('meta_leads', true);
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge']));
    }
    res.sendStatus(403);
  }),
);

r.post(
  '/meta-leads',
  ah(async (req: Request, res) => {
    const creds = await getCredentials<{ appSecret: string }>('meta_leads');
    const valid = verifyMetaSignature(req.rawBody, req.headers['x-hub-signature-256'] as string, creds?.config.appSecret || '');
    if (!valid) throw new HttpError(401, 'Invalid signature');
    res.sendStatus(200);
    for (const entry of (req.body?.entry ?? []) as { changes?: { value?: { leadgen_id?: string; form_id?: string } }[] }[]) {
      for (const ch of entry.changes ?? []) {
        if (!ch.value?.leadgen_id) continue;
        const ev = await record('meta_leads', ch.value.leadgen_id, 'leadgen', { leadgenId: ch.value.leadgen_id, formId: ch.value.form_id }, true);
        if (ev) await run(ev.id, processMetaLead);
      }
    }
  }),
);

const PROCESSORS: Record<string, (type: string | null) => Processor | null> = {
  whatsapp: (t) => (t === 'message' ? processWhatsAppMessage : t === 'status' ? processWhatsAppStatus : null),
  meta_leads: () => processMetaLead,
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
