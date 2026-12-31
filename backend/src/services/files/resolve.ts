/**
 * One way to name any file in the CRM, wherever it is stored:
 *   doc:<documentId>  msg:<messageId>:<n>  followup:<followUpId>:<n>  quote:<quotationId>
 * Resolving a reference applies the same record-level rules as the page the file is shown on.
 */
import type { Request } from 'express';
import path from 'path';
import { prisma } from '../../lib/prisma';
import { badRequest, forbidden, HttpError, notFound } from '../../lib/http';
import { can } from '../../middleware/auth';
import { fetchWhatsAppMedia } from '../../integrations/whatsapp';
import { assertBookingAccess, assertCustomerAccess, assertEnquiryAccess, customerScope, enquiryScope } from '../scope';
import { storedFiles } from '../chatFiles';
import { cached, openDisk, putCache, storagePath, type DiskFile } from './store';
import { detectType } from './types';

type Source = { at: 'disk'; path: string; encrypted: boolean } | { at: 'whatsapp'; id: string; line?: string } | { at: 'meta'; url: string };
export interface ResolvedFile {
  ref: string;
  name: string;
  mime?: string;
  source: Source;
  sensitive: boolean;
  audit: { entity: string; id: string };
}

export const META_CDN = /^https:\/\/([a-z0-9-]+\.)*(fbcdn\.net|fbsbx\.com|cdninstagram\.com|facebook\.com|whatsapp\.net)\//i;
const MAX_REMOTE = 100 * 1024 * 1024;

type Doc = { enquiryId: string | null; bookingId: string | null; customerId: string | null; encrypted: boolean };
export async function assertDocumentAccess(req: Request, doc: Doc) {
  if (doc.enquiryId) await assertEnquiryAccess(req, doc.enquiryId);
  else if (doc.bookingId) await assertBookingAccess(req, doc.bookingId);
  else if (doc.customerId) await assertCustomerAccess(req, doc.customerId);
  else if (!can(req, 'settings.manage')) throw forbidden();
  if (doc.encrypted && !can(req, 'document.read_sensitive') && !can(req, 'booking.operations') && !can(req, 'settings.manage'))
    throw forbidden('ID proofs can only be opened by authorised roles');
}

const chatFile = (url: string): Source => ({ at: 'disk', path: path.join('chat-media', path.basename(url)), encrypted: false });

function attachmentSource(url: string, account: string | null): Source {
  if (/^\/api\/public\/chat-media\/[A-Za-z0-9._-]+$/.test(url)) return chatFile(url);
  const wa = /^\/api\/inbox\/wa-media\/([^?]+)(?:\?line=([^&]+))?/.exec(url);
  if (wa) return { at: 'whatsapp', id: decodeURIComponent(wa[1]), line: wa[2] ? decodeURIComponent(wa[2]) : (account ?? undefined) };
  if (META_CDN.test(url)) return { at: 'meta', url };
  throw new HttpError(415, 'This attachment is a link to another website and cannot be shown here');
}

export async function resolveFile(req: Request, ref: string): Promise<ResolvedFile> {
  const [kind, id, nth, extra] = ref.split(':');
  const n = nth === undefined ? 0 : Number(nth);
  if (!id || extra !== undefined || !Number.isInteger(n) || n < 0) throw badRequest('Unknown file');

  if (kind === 'doc') {
    const d = await prisma.document.findUnique({ where: { id } });
    if (!d) throw notFound('Document');
    await assertDocumentAccess(req, d);
    return { ref, name: d.name, mime: d.mimeType, source: { at: 'disk', path: d.storagePath, encrypted: d.encrypted }, sensitive: d.encrypted, audit: { entity: 'Document', id } };
  }

  if (kind === 'msg') {
    if (!can(req, 'inbox.use') && !can(req, 'enquiry.read.all') && !can(req, 'enquiry.read.own')) throw forbidden();
    const m = await prisma.message.findFirst({
      where: { id, conversation: { customer: customerScope(req) } },
      select: { meta: true, mediaUrl: true, conversation: { select: { account: true } } },
    });
    if (!m) throw notFound('Message');
    const meta = (m.meta ?? {}) as { attachments?: unknown; type?: string; attachment?: string };
    const list = Array.isArray(meta.attachments) ? (meta.attachments as ({ url?: string; name?: string; mimeType?: string; type?: string } | string)[]) : [];
    const item = list[n];
    const att = item && typeof item === 'object' ? item : n === 0 && m.mediaUrl ? { url: m.mediaUrl, name: meta.attachment, type: meta.type, mimeType: undefined } : null;
    if (!att?.url) throw notFound('Attachment');
    // Voice notes and photos arrive without a name.
    const t = detectType(att.name ?? '', att.mimeType);
    const name = att.name || `${att.type && att.type !== 'file' ? att.type : 'attachment'}${t.ext ? `.${t.ext}` : ''}`;
    return { ref, name, mime: att.mimeType, source: attachmentSource(att.url, m.conversation.account), sensitive: false, audit: { entity: 'Message', id } };
  }

  if (kind === 'followup') {
    if (!can(req, 'followup.manage')) throw forbidden();
    const f = await prisma.followUp.findUnique({ where: { id } });
    if (!f) throw notFound('Follow-up');
    if (f.assignedToId !== req.user!.id && !can(req, 'enquiry.read.all')) {
      if (!f.enquiryId) throw notFound('Follow-up');
      await assertEnquiryAccess(req, f.enquiryId); // shown on the enquiry page to whoever may open it
    }
    const s = storedFiles(f.attachments)[n];
    if (!s) throw notFound('Attachment');
    return { ref, name: s.name, mime: s.mimeType, source: chatFile(s.url), sensitive: false, audit: { entity: 'FollowUp', id } };
  }

  if (kind === 'quote') {
    if (!can(req, 'quotation.read')) throw forbidden();
    const q = await prisma.quotation.findFirst({ where: { id, deletedAt: null, enquiry: enquiryScope(req) }, select: { itinerary: true } });
    const up = (q?.itinerary as { uploadedFile?: { filename: string; mimeType: string; storagePath: string } } | null)?.uploadedFile;
    if (!up?.storagePath) throw notFound('Quotation file');
    return { ref, name: up.filename, mime: up.mimeType, source: { at: 'disk', path: up.storagePath, encrypted: false }, sensitive: false, audit: { entity: 'Quotation', id } };
  }
  throw badRequest('Unknown file');
}

const fetching = new Map<string, Promise<DiskFile>>();

/** The file on disk. WhatsApp and Meta media are downloaded once and kept in the private cache. */
export async function materialise(f: ResolvedFile): Promise<DiskFile> {
  const s = f.source;
  if (s.at === 'disk') return openDisk(storagePath(s.path), s.encrypted);
  const hit = await cached(f.ref, 'source', false);
  if (hit) return hit;
  let job = fetching.get(f.ref);
  if (!job) {
    job = (async () => putCache(f.ref, 'source', false, await download(s)))().finally(() => fetching.delete(f.ref));
    fetching.set(f.ref, job);
  }
  return job;
}

async function download(s: Exclude<Source, { at: 'disk' }>): Promise<Buffer> {
  const gone = 'This file is no longer available from WhatsApp / Meta. They delete media after a while.';
  if (s.at === 'whatsapp') {
    try {
      return (await fetchWhatsAppMedia(s.id, s.line)).buffer;
    } catch (e) {
      throw new HttpError(502, /not connected/i.test((e as Error).message) ? 'WhatsApp is not connected, so this file cannot be loaded' : gone);
    }
  }
  const res = await fetch(s.url, { signal: AbortSignal.timeout(60_000), redirect: 'follow' }).catch(() => null);
  if (!res?.ok || !res.body || !META_CDN.test(res.url)) throw new HttpError(502, gone);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_REMOTE) throw new HttpError(413, 'This file is too large to open in the CRM');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
