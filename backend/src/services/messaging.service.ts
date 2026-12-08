/**
 * Outbound/inbound message logging for the unified inbox. Every send is logged
 * with its real status: SENT when the provider accepted it, NOT_SENT (with a
 * wa.me / mailto fallback link) when the integration is not connected.
 */
import type { Channel } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { sendWhatsAppDocument, sendWhatsAppText, type SendResult } from '../integrations/whatsapp';
import { sendEmail } from '../integrations/email';
import { emitToStaff } from '../lib/socket';

export function renderTemplate(body: string, vars: Record<string, string | number | null | undefined>): string {
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
}

export async function getConversation(customerId: string, channel: Channel, externalId?: string | null) {
  return prisma.conversation.upsert({
    where: { customerId_channel: { customerId, channel } },
    create: { customerId, channel, externalId: externalId ?? undefined },
    update: externalId ? { externalId } : {},
  });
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
  result: SendResult | { sent: true; externalId: string } | { sent: false; reason: string; fallbackUrl: string },
  opts: { userId?: string; subject?: string; templateName?: string; externalTo?: string; meta?: Record<string, unknown> },
): Promise<OutboundResult> {
  const conv = await getConversation(customerId, channel, opts.externalTo);
  const msg = await prisma.message.create({
    data: {
      conversationId: conv.id,
      direction: 'OUTBOUND',
      channel,
      body,
      subject: opts.subject,
      templateName: opts.templateName,
      status: result.sent ? 'SENT' : 'NOT_SENT',
      externalId: result.sent ? result.externalId : undefined,
      error: result.sent ? undefined : result.reason,
      fallbackUrl: result.sent ? undefined : result.fallbackUrl,
      sentById: opts.userId,
      meta: (opts.meta as object) ?? undefined,
    },
  });
  await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
  emitToStaff('inbox:message', { conversationId: conv.id, messageId: msg.id });
  return result.sent
    ? { messageId: msg.id, sent: true, status: 'SENT' }
    : { messageId: msg.id, sent: false, status: 'NOT_SENT', reason: result.reason, fallbackUrl: result.fallbackUrl };
}

export async function sendWhatsAppToCustomer(
  customer: { id: string; phone: string | null; whatsapp: string | null },
  text: string,
  opts: { userId?: string; templateName?: string; pdf?: { buffer: Buffer; filename: string } } = {},
): Promise<OutboundResult> {
  const to = customer.whatsapp || customer.phone;
  if (!to) throw new Error('Customer has no phone / WhatsApp number');
  const result = opts.pdf ? await sendWhatsAppDocument(to, opts.pdf.buffer, opts.pdf.filename, text.slice(0, 1000), text) : await sendWhatsAppText(to, text);
  return logOutbound(customer.id, 'WHATSAPP', text, result, { userId: opts.userId, templateName: opts.templateName, externalTo: to, meta: opts.pdf ? { attachment: opts.pdf.filename } : undefined });
}

export async function sendEmailToCustomer(
  customer: { id: string; email: string | null },
  subject: string,
  text: string,
  opts: { userId?: string; templateName?: string; attachments?: { filename: string; content: Buffer }[] } = {},
): Promise<OutboundResult> {
  if (!customer.email) throw new Error('Customer has no email address');
  const result = await sendEmail({ to: customer.email, subject, text, attachments: opts.attachments });
  return logOutbound(customer.id, 'EMAIL', text, result, {
    userId: opts.userId,
    subject,
    templateName: opts.templateName,
    externalTo: customer.email,
    meta: opts.attachments ? { attachments: opts.attachments.map((a) => a.filename) } : undefined,
  });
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
