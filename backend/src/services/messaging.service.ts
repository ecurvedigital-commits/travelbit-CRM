/**
 * Outbound/inbound message logging for the unified inbox. Every send is logged
 * with its real status: SENT when the provider accepted it, NOT_SENT (with a
 * wa.me / mailto fallback link) when the integration is not connected.
 */
import fs from 'fs';
import path from 'path';
import type { Channel } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { sendWhatsAppDocument, sendWhatsAppMedia, sendWhatsAppTemplate, sendWhatsAppText, type SendResult } from '../integrations/whatsapp';
import { sendEmail } from '../integrations/email';
import { sendSocialAttachment, sendSocialText } from '../integrations/meta';
import { getSetting } from '../lib/settings';
import { brandedEmailHtml, type EmailCta, type EmailHighlight } from '../lib/emailHtml';
import { emitToStaff } from '../lib/socket';
import { logger } from '../lib/logger';
import { storeChatFile } from './chatFiles';

const EMAIL_LOGO_CID = 'travelbit-logo';
const EMAIL_LOGO_PATH = path.resolve(__dirname, '../../assets/travelbit-logo.png');
let cachedLogo: Buffer | null | undefined;
function getEmailLogo(): Buffer | null {
  if (cachedLogo !== undefined) return cachedLogo;
  try {
    cachedLogo = fs.existsSync(EMAIL_LOGO_PATH) ? fs.readFileSync(EMAIL_LOGO_PATH) : null;
  } catch {
    cachedLogo = null;
  }
  return cachedLogo;
}

export function renderTemplate(body: string, vars: Record<string, string | number | null | undefined>): string {
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
}

export async function getConversation(customerId: string, channel: Channel, externalId?: string | null, account?: string | null) {
  return prisma.conversation.upsert({
    where: { customerId_channel: { customerId, channel } },
    create: { customerId, channel, externalId: externalId ?? undefined, account: account ?? undefined },
    update: { ...(externalId ? { externalId } : {}), ...(account ? { account } : {}) },
  });
}

/** The line (WhatsApp number / email account) a customer's chat is on, so replies go out from it. */
async function conversationAccount(customerId: string, channel: Channel) {
  const c = await prisma.conversation.findUnique({ where: { customerId_channel: { customerId, channel } }, select: { account: true } });
  return c?.account ?? null;
}

export interface OutboundResult {
  messageId: string;
  sent: boolean;
  status: string;
  reason?: string;
  fallbackUrl?: string;
}

async function logOutbound(
  customerId: string,
  channel: Channel,
  body: string,
  result: SendResult | { sent: true; externalId: string; account?: string } | { sent: false; reason: string; fallbackUrl: string; account?: string },
  opts: { userId?: string; subject?: string; templateName?: string; externalTo?: string; mediaUrl?: string; meta?: Record<string, unknown> },
): Promise<OutboundResult> {
  const conv = await getConversation(customerId, channel, opts.externalTo, result.account);
  const meta = result.account ? { ...(opts.meta ?? {}), account: result.account } : opts.meta;
  const data = {
    conversationId: conv.id,
    direction: 'OUTBOUND' as const,
    channel,
    body,
    subject: opts.subject,
    mediaUrl: opts.mediaUrl,
    templateName: opts.templateName,
    status: result.sent ? ('SENT' as const) : ('NOT_SENT' as const),
    externalId: result.sent ? result.externalId : undefined,
    error: result.sent ? undefined : result.reason,
    fallbackUrl: result.sent ? undefined : result.fallbackUrl,
    sentById: opts.userId,
    meta: (meta as object) ?? undefined,
  };
  // Messenger / Instagram echo the CRM's own sends back through the webhook; whichever
  // arrives first, the message is stored once (and keeps who sent it).
  const msg = result.sent
    ? await prisma.message.upsert({ where: { externalId: result.externalId }, create: data, update: { sentById: opts.userId, templateName: opts.templateName, subject: opts.subject } })
    : await prisma.message.create({ data });
  await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
  emitToStaff('inbox:message', { conversationId: conv.id, messageId: msg.id });
  return result.sent
    ? { messageId: msg.id, sent: true, status: 'SENT' }
    : { messageId: msg.id, sent: false, status: 'NOT_SENT', reason: result.reason, fallbackUrl: result.fallbackUrl };
}

export interface ChatAttachment {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  localUrl: string;
  publicUrl: string;
}

/** Keeps a copy of a file the CRM made and sent (quotation, voucher, receipt), so the chat shows what the customer got. */
async function keepSent(name: string, content: Buffer) {
  try {
    const f = await storeChatFile({ originalname: name, mimetype: '', buffer: content });
    return { type: socialMediaKind(f.mimeType), url: f.url, name: f.name, mimeType: f.mimeType, size: f.size };
  } catch (e) {
    logger.warn({ err: e }, 'copy of a sent file not stored');
    return name; // the message was sent: never fail it because of the copy
  }
}

function socialMediaKind(mimeType: string): 'image' | 'video' | 'audio' | 'file' {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'file';
}

export async function sendWhatsAppToCustomer(
  customer: { id: string; phone: string | null; whatsapp: string | null },
  text: string,
  opts: { userId?: string; templateName?: string; pdf?: { buffer: Buffer; filename: string }; attachment?: ChatAttachment; account?: string | null; meta?: Record<string, unknown> } = {},
): Promise<OutboundResult> {
  const to = customer.whatsapp || customer.phone;
  if (!to) throw new Error('Customer has no phone / WhatsApp number');
  const line = opts.account || (await conversationAccount(customer.id, 'WHATSAPP'));
  const att = opts.attachment;
  const result = att
    ? await sendWhatsAppMedia(to, att.buffer, att.mimeType, att.filename, text.slice(0, 1000), text || att.filename, line)
    : opts.pdf
      ? await sendWhatsAppDocument(to, opts.pdf.buffer, opts.pdf.filename, text.slice(0, 1000), text, line)
      : await sendWhatsAppText(to, text, line);
  const body = text || (att ? `[${socialMediaKind(att.mimeType)}: ${att.filename}]` : '');
  const fileMeta = att
    ? { attachments: [{ type: socialMediaKind(att.mimeType), url: att.localUrl, name: att.filename, mimeType: att.mimeType }] }
    : opts.pdf
      ? { attachment: opts.pdf.filename, attachments: [await keepSent(opts.pdf.filename, opts.pdf.buffer)] }
      : undefined;
  const meta = fileMeta || opts.meta ? { ...(opts.meta ?? {}), ...(fileMeta ?? {}) } : undefined;
  return logOutbound(customer.id, 'WHATSAPP', body, result, { userId: opts.userId, templateName: opts.templateName, externalTo: to, mediaUrl: att?.localUrl, meta });
}

/**
 * Approved WhatsApp template (the only kind Meta delivers outside the 24-hour window).
 * `params` fill the template body variables in order; `text` is what the inbox shows.
 */
export async function sendWhatsAppTemplateToCustomer(
  customer: { id: string; phone: string | null; whatsapp: string | null },
  waTemplateName: string,
  language: string,
  params: string[],
  text: string,
  opts: { userId?: string; templateName?: string; account?: string | null; meta?: Record<string, unknown> } = {},
): Promise<OutboundResult> {
  const to = customer.whatsapp || customer.phone;
  if (!to) throw new Error('Customer has no phone / WhatsApp number');
  const line = opts.account || (await conversationAccount(customer.id, 'WHATSAPP'));
  const result = await sendWhatsAppTemplate(to, waTemplateName, language, params, text, line);
  return logOutbound(customer.id, 'WHATSAPP', text, result, { userId: opts.userId, templateName: opts.templateName ?? waTemplateName, externalTo: to, meta: { ...(opts.meta ?? {}), waTemplate: waTemplateName } });
}

const EMAIL_BADGE: Record<string, string> = {
  quotation: 'Tour Quotation',
  quote_drip_day1: 'Quotation Follow-up',
  quote_drip_day3: 'Quotation Follow-up',
  quote_drip_day7: 'Quotation Follow-up',
  quote_viewed_followup: 'Quotation Update',
  quote_expiry_reminder: 'Expiry Reminder',
  welcome_enquiry: 'Welcome',
  off_hours_reply: 'Enquiry Received',
  booking_documents: 'Booking Voucher',
  pretrip_t7: 'Trip Reminder',
  pretrip_t3: 'Final Voucher',
  pretrip_t1: 'Driver Details',
  midtrip_checkin: 'Trip Check-in',
  payment_reminder: 'Payment Reminder',
  payment_receipt: 'Payment Receipt',
  gst_invoice: 'GST Invoice',
  refund_processed: 'Refund Processed',
  weather_route_alert: 'Travel Alert',
  feedback_request: 'Trip Feedback',
  review_google_invite: 'Thank You',
  referral_offer: 'Special Offer',
  wish_birthday: 'Happy Birthday',
  wish_anniversary: 'Happy Anniversary',
  yatra_launch: 'Yatra Opening',
};

export interface EmailTemplateMeta {
  badge?: string;
  heading?: string;
  highlights?: EmailHighlight[];
  cta?: EmailCta;
  attachmentNote?: string;
  footerNote?: string;
  compact?: boolean;
}

export async function sendEmailToCustomer(
  customer: { id: string; email: string | null },
  subject: string,
  text: string,
  opts: { userId?: string; templateName?: string; attachments?: { filename: string; content: Buffer }[]; chatAttachment?: ChatAttachment; meta?: Record<string, unknown>; emailMeta?: EmailTemplateMeta } = {},
): Promise<OutboundResult> {
  if (!customer.email) throw new Error('Customer has no email address');
  // "Re: …" answers the customer's latest email, so it threads under it in their mailbox
  const isReply = /^re:/i.test(subject);
  const answered = isReply
    ? await prisma.message.findFirst({ where: { direction: 'INBOUND', channel: 'EMAIL', externalId: { startsWith: '<' }, conversation: { customerId: customer.id } }, orderBy: { createdAt: 'desc' }, select: { externalId: true } })
    : null;
  const mailAtts = opts.chatAttachment
    ? [...(opts.attachments ?? []), { filename: opts.chatAttachment.filename, content: opts.chatAttachment.buffer }]
    : opts.attachments;
  const body = text || (opts.chatAttachment ? `[file: ${opts.chatAttachment.filename}]` : '');
  const company = await getSetting('company');
  const em = opts.emailMeta ?? {};
  const badge = em.badge ?? (opts.templateName ? EMAIL_BADGE[opts.templateName] : undefined);
  const compact = em.compact ?? (isReply && !em.highlights?.length && !em.cta && !mailAtts?.length);
  const attachmentNote = em.attachmentNote ?? (mailAtts?.length ? `Attached: ${mailAtts.map((a) => a.filename).join(', ')}` : undefined);
  const logoBuf = getEmailLogo();
  const logoSrc = logoBuf ? `cid:${EMAIL_LOGO_CID}` : undefined;
  const html = brandedEmailHtml({ subject, text: body, company, logoSrc, badge, heading: em.heading, highlights: em.highlights, cta: em.cta, attachmentNote, footerNote: em.footerNote, compact });
  const emailAtts = logoBuf
    ? [...(mailAtts ?? []), { filename: 'travelbit-logo.png', content: logoBuf, cid: EMAIL_LOGO_CID, contentDisposition: 'inline' as const }]
    : mailAtts;
  const result = await sendEmail({ to: customer.email, subject, text: body, html, attachments: emailAtts, inReplyTo: answered?.externalId ?? undefined, automated: opts.meta?.automation === true });
  const fileMeta = opts.chatAttachment
    ? { attachments: [{ type: socialMediaKind(opts.chatAttachment.mimeType), url: opts.chatAttachment.localUrl, name: opts.chatAttachment.filename, mimeType: opts.chatAttachment.mimeType }] }
    : opts.attachments
      ? { attachments: await Promise.all(opts.attachments.map((a) => keepSent(a.filename, a.content))) }
      : undefined;
  const meta = fileMeta || opts.meta ? { ...(opts.meta ?? {}), ...(fileMeta ?? {}) } : undefined;
  return logOutbound(customer.id, 'EMAIL', body, result, {
    userId: opts.userId,
    subject,
    templateName: opts.templateName,
    externalTo: customer.email,
    mediaUrl: opts.chatAttachment?.localUrl,
    meta,
  });
}

/** Reply on Messenger / Instagram to the customer's page-scoped id from their conversation. */
export async function sendSocialToCustomer(
  customerId: string,
  channel: 'MESSENGER' | 'INSTAGRAM',
  text: string,
  opts: { userId?: string; templateName?: string; attachment?: ChatAttachment; meta?: Record<string, unknown> } = {},
): Promise<OutboundResult> {
  const conv = await prisma.conversation.findUnique({ where: { customerId_channel: { customerId, channel } } });
  if (!conv?.externalId) throw new Error(`This customer has not messaged you on ${channel === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} yet`);
  const att = opts.attachment;
  let result: { sent: true; externalId: string } | { sent: false; reason: string; fallbackUrl: string };
  if (att) {
    result = await sendSocialAttachment(channel, conv.externalId, socialMediaKind(att.mimeType), att.publicUrl);
    if (result.sent && text.trim()) {
      await sendSocialText(channel, conv.externalId, text.trim());
    }
  } else {
    result = await sendSocialText(channel, conv.externalId, text);
  }
  const body = text || (att ? `[${socialMediaKind(att.mimeType)}: ${att.filename}]` : '');
  const fileMeta = att ? { attachments: [{ type: socialMediaKind(att.mimeType), url: att.localUrl, name: att.filename, mimeType: att.mimeType }] } : undefined;
  const meta = fileMeta || opts.meta ? { ...(opts.meta ?? {}), ...(fileMeta ?? {}) } : undefined;
  return logOutbound(customerId, channel, body, result, { userId: opts.userId, templateName: opts.templateName, externalTo: conv.externalId, mediaUrl: att?.localUrl, meta });
}

/** Call logs and internal notes are records, not sends: status LOGGED. */
export async function logCallOrNote(customerId: string, channel: 'CALL' | 'NOTE', body: string, userId?: string, meta?: Record<string, unknown>) {
  const conv = await getConversation(customerId, channel);
  const msg = await prisma.message.create({
    data: { conversationId: conv.id, direction: channel === 'NOTE' ? 'INTERNAL' : 'OUTBOUND', channel, body, status: 'LOGGED', sentById: userId, meta: (meta as object) ?? undefined },
  });
  await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
  emitToStaff('inbox:message', { conversationId: conv.id, messageId: msg.id });
  return msg;
}

/** Marks the enquiry's first response time (SLA) when staff first reach out. */
export async function markFirstResponse(customerId: string) {
  await prisma.enquiry.updateMany({
    where: { customerId, firstResponseAt: null, deletedAt: null },
    data: { firstResponseAt: new Date() },
  });
}
