/**
 * Phase 4 – AI attachment & voice-note parser (Inbox → message → "Read with AI").
 *
 * Privacy rules:
 *  - the file is read in memory and sent to Gemini only when a person clicks the button;
 *  - an ID proof yields ONLY name / age / gender / ID type / last 4 characters – the full
 *    number is never requested, never stored, and anything number-like is masked;
 *  - a payment screenshot or an ID proof becomes a PENDING suggestion: nothing reaches the
 *    ledger or the traveller list until Accounts / Operations approve it.
 */
import fs from 'fs/promises';
import path from 'path';
import type { AutomationApproval, PaymentMode, Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { getSetting } from '../../../lib/settings';
import { env } from '../../../config/env';
import { badRequest } from '../../../lib/http';
import { num } from '../../../lib/money';
import { fetchWhatsAppMedia } from '../../../integrations/whatsapp';
import { recordPayment } from '../../payment.service';
import { createApproval, registerApprovalHandler } from '../approvals';
import { idLast4, parseAttachmentOrVoice } from '../gemini';
import { redactPII, sanitize } from '../log';
import { automationActivity } from '../staff';

const MAX_BYTES = 15 * 1024 * 1024;
const ALLOWED = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf|audio\/(ogg|mpeg|mp4|aac|amr|wav|webm|x-m4a))/i;
const META_CDN = /^https:\/\/([a-z0-9-]+\.)*(fbcdn\.net|fbsbx\.com|cdninstagram\.com|facebook\.com|whatsapp\.net)\//i;

type Att = { type?: string; url?: string; name?: string; mimeType?: string };

/** The file of an inbound message, from WhatsApp media, the chat-media folder or Meta's CDN. */
async function loadAttachment(m: { meta: Prisma.JsonValue; mediaUrl: string | null; conversation: { account: string | null } }) {
  const atts = (((m.meta ?? {}) as { attachments?: Att[] }).attachments ?? []).filter((a) => a.url);
  const att: Att | undefined = atts[0] ?? (m.mediaUrl ? { url: m.mediaUrl } : undefined);
  if (!att?.url) throw badRequest('This message has no attachment');
  let buffer: Buffer;
  let mimeType = att.mimeType || '';
  const wa = att.url.match(/^\/api\/inbox\/wa-media\/([^?]+)(?:\?line=([^&]+))?/);
  const local = att.url.match(/^\/api\/public\/chat-media\/([A-Za-z0-9._-]+)$/);
  if (wa) {
    const r = await fetchWhatsAppMedia(decodeURIComponent(wa[1]), wa[2] ? decodeURIComponent(wa[2]) : (m.conversation.account ?? undefined));
    buffer = r.buffer;
    mimeType = r.mimeType || mimeType;
  } else if (local) {
    const file = path.resolve(env.UPLOAD_DIR, 'chat-media', local[1]);
    if (!file.startsWith(path.resolve(env.UPLOAD_DIR, 'chat-media'))) throw badRequest('Invalid file');
    buffer = await fs.readFile(file);
  } else if (META_CDN.test(att.url)) {
    const res = await fetch(att.url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw badRequest(`Could not download the attachment (HTTP ${res.status}) – Meta links expire after a while`);
    buffer = Buffer.from(await res.arrayBuffer());
    mimeType = res.headers.get('content-type') || mimeType;
  } else throw badRequest('This attachment cannot be read automatically');
  mimeType = mimeType.split(';')[0].trim().toLowerCase();
  if (!mimeType && /\.pdf$/i.test(att.name ?? '')) mimeType = 'application/pdf';
  if (!ALLOWED.test(mimeType)) throw badRequest(`Only images, PDFs and voice notes can be read (got ${mimeType || 'unknown type'})`);
  if (buffer.length > MAX_BYTES) throw badRequest('The file is larger than 15 MB');
  return { buffer, mimeType, name: att.name };
}

const MODES: Record<string, PaymentMode> = { UPI: 'UPI', BANK_TRANSFER: 'BANK_TRANSFER', CARD: 'CARD', CASH: 'CASH', CHEQUE: 'CHEQUE' };

export async function parseMessageAttachment(messageId: string, userId: string) {
  const a = await getSetting('automation');
  if (!a.ai.attachmentParseEnabled) throw badRequest('Attachment reading is switched off (Settings → Automations → AI)');
  const m = await prisma.message.findUnique({ where: { id: messageId }, include: { conversation: { select: { customerId: true, account: true } } } });
  if (!m) throw badRequest('Message not found');
  if (m.direction !== 'INBOUND') throw badRequest('Only files the customer sent can be read');
  const file = await loadAttachment(m);
  const res = await parseAttachmentOrVoice({ mimeType: file.mimeType, data: file.buffer, caption: m.body });
  if (!res.ok) return { ok: false as const, reason: res.reason };
  const d = res.data;
  const customerId = m.conversation.customerId;
  let approvalId: string | null = null;
  let suggestion: Record<string, unknown> | null = null;

  if (d.docType === 'PAYMENT_SCREENSHOT' && d.payment?.amount) {
    const booking = await prisma.booking.findFirst({ where: { customerId, deletedAt: null, status: { in: ['CONFIRMED', 'VOUCHERED', 'ON_TRIP'] }, balanceAmount: { gt: 0 } }, orderBy: { startDate: 'asc' }, select: { id: true, code: true, balanceAmount: true } });
    const reference = d.payment.reference ? d.payment.reference.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40) : null;
    suggestion = { amount: d.payment.amount, reference, paidOn: d.payment.paidOn ?? null, mode: MODES[d.payment.method ?? ''] ?? 'UPI', payerName: d.payment.payerName ?? null, bookingId: booking?.id ?? null, bookingCode: booking?.code ?? null, balance: booking ? num(booking.balanceAmount) : null, messageId: m.id, customerId };
    const ap = await createApproval({ kind: 'PAYMENT_SUGGESTION', entityType: booking ? 'Booking' : 'Customer', entityId: booking?.id ?? customerId, title: `Payment screenshot: ₹${Math.round(d.payment.amount).toLocaleString('en-IN')}${reference ? ` (ref ${reference})` : ''}${booking ? ` for ${booking.code}` : ' – choose the booking'}`, payload: { ...suggestion, sourceKey: `msg:${m.id}` } });
    approvalId = ap.id;
  } else if (d.docType === 'ID_PROOF' && d.idProof) {
    // never the full number: last 4 only, and only after a person approves
    suggestion = { name: d.idProof.name ?? null, age: d.idProof.age ?? null, gender: d.idProof.gender ?? null, idType: d.idProof.idType ?? 'Other', idLast4: idLast4(d.idProof.last4), messageId: m.id, customerId };
    const ap = await createApproval({ kind: 'TRAVELLER_ID_SUGGESTION', entityType: 'Customer', entityId: customerId, title: `ID proof: ${suggestion.name ?? 'traveller'} (${suggestion.idType}${suggestion.idLast4 ? ` ••••${suggestion.idLast4}` : ''})`, payload: { ...suggestion, sourceKey: `msg:${m.id}` } });
    approvalId = ap.id;
  }

  const summary = redactPII(d.summary || d.docType.replace(/_/g, ' ').toLowerCase()).slice(0, 300);
  const meta = { ...((m.meta ?? {}) as Record<string, unknown>), aiParse: sanitize({ docType: d.docType, summary, approvalId, at: new Date().toISOString(), by: userId }) };
  await prisma.message.update({ where: { id: m.id }, data: { meta: meta as Prisma.InputJsonValue } });
  await automationActivity({ title: `AI read a ${d.docType.replace(/_/g, ' ').toLowerCase()} from the customer${approvalId ? ' – waiting for approval' : ''}`, customerId });
  return {
    ok: true as const,
    docType: d.docType,
    summary,
    transcript: d.transcript ? redactPII(d.transcript) : null,
    requirements: d.requirements ? sanitize(d.requirements) : null,
    suggestion,
    approvalId,
    model: res.model,
  };
}

// ───────────── approvals ─────────────

registerApprovalHandler('PAYMENT_SUGGESTION', async (ap: AutomationApproval, reviewerId, edits) => {
  const p = ap.payload as { amount?: number; reference?: string | null; paidOn?: string | null; mode?: PaymentMode; bookingId?: string | null };
  const bookingId = (edits?.bookingId as string | undefined) ?? p.bookingId;
  if (!bookingId) throw badRequest('Choose the booking this payment belongs to');
  const amount = Number(edits?.amount ?? p.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('Enter the amount');
  const reference = ((edits?.reference as string | undefined) ?? p.reference ?? '').trim() || null;
  const mode = ((edits?.mode as PaymentMode | undefined) ?? p.mode ?? 'UPI') as PaymentMode;
  const paidRaw = (edits?.paidAt as string | undefined) ?? p.paidOn;
  const paidAt = paidRaw && !Number.isNaN(new Date(paidRaw).getTime()) ? new Date(paidRaw) : new Date();
  const pay = await recordPayment({ bookingId, amount, mode, reference, paidAt, notes: 'Recorded from a payment screenshot (AI-read, verified by staff)' }, reviewerId, { rejectDuplicateReference: true });
  return { summary: `Payment ₹${amount.toLocaleString('en-IN')} recorded (receipt ${pay.receiptNo})`, result: { paymentId: pay.id } };
});

registerApprovalHandler('TRAVELLER_ID_SUGGESTION', async (ap: AutomationApproval, _reviewerId, edits) => {
  const p = ap.payload as { customerId?: string; name?: string | null; age?: number | null; gender?: string | null; idType?: string | null; idLast4?: string | null };
  const customerId = p.customerId ?? ap.entityId;
  const name = String(edits?.name ?? p.name ?? '').trim();
  if (!name) throw badRequest('Enter the traveller name');
  const age = edits?.age !== undefined ? Number(edits.age) : (p.age ?? null);
  const data = {
    name: name.slice(0, 120),
    age: age !== null && Number.isFinite(age) ? Math.max(0, Math.min(120, Math.round(age))) : null,
    gender: (String(edits?.gender ?? p.gender ?? '') || null)?.slice(0, 20) ?? null,
    idType: (String(edits?.idType ?? p.idType ?? '') || null)?.slice(0, 40) ?? null,
    idNumberLast4: idLast4(edits?.idLast4 ?? p.idLast4),
  };
  const existing = await prisma.traveller.findFirst({ where: { customerId, name: { equals: data.name, mode: 'insensitive' } } });
  const t = existing ? await prisma.traveller.update({ where: { id: existing.id }, data: { age: data.age ?? existing.age, gender: data.gender ?? existing.gender, idType: data.idType ?? existing.idType, idNumberLast4: data.idNumberLast4 ?? existing.idNumberLast4 } }) : await prisma.traveller.create({ data: { ...data, customerId } });
  return { summary: `Traveller ${t.name} ${existing ? 'updated' : 'added'}${t.idNumberLast4 ? ` (ID ••••${t.idNumberLast4})` : ''}`, result: { travellerId: t.id } };
});
