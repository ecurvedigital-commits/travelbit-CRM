/** Notifications, global search and documents (ID proofs encrypted at rest). */
import { Router, type Request } from 'express';
import { pipeline } from 'stream/promises';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { can } from '../middleware/auth';
import { documentUpload } from '../middleware/upload';
import { validate } from '../middleware/validate';
import { enquiryScope, bookingScope, customerScope, assertEnquiryAccess, assertBookingAccess, assertCustomerAccess } from '../services/scope';
import { encryptBuffer } from '../lib/crypto';
import { assertDocumentAccess, materialise, resolveFile } from '../services/files/resolve';
import { dropCache, headOf, streamRange } from '../services/files/store';
import { assertUploadable, cleanName, contentDisposition, uniqueName } from '../services/files/types';
import { assertClean } from '../services/files/scan';
import { env } from '../config/env';
import { audit } from '../lib/audit';

const r = Router();

// ── Notifications ──
r.get(
  '/notifications',
  ah(async (req, res) => {
    const [items, unread] = await Promise.all([
      prisma.notification.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.notification.count({ where: { userId: req.user!.id, readAt: null } }),
    ]);
    res.json({ items, unread });
  }),
);
r.post(
  '/notifications/read',
  ah(async (req, res) => {
    const ids = (req.body?.ids as string[] | undefined) ?? null;
    await prisma.notification.updateMany({ where: { userId: req.user!.id, readAt: null, ...(ids ? { id: { in: ids } } : {}) }, data: { readAt: new Date() } });
    res.json({ ok: true });
  }),
);

// ── Global search: enquiry code, booking code, phone, name ──
r.get(
  '/search',
  ah(async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ enquiries: [], bookings: [], customers: [] });
    const digits = q.replace(/\D/g, '');
    const phoneFilter = digits.length >= 4 ? [{ phone: { contains: digits.slice(-10) } }] : [];
    const canEnq = can(req, 'enquiry.read.all') || can(req, 'enquiry.read.own');
    const [enquiries, bookings, customers] = await Promise.all([
      canEnq
        ? prisma.enquiry.findMany({
            where: { AND: [enquiryScope(req), { isStub: false }, { OR: [{ code: { contains: q, mode: 'insensitive' } }, { customer: { OR: [{ name: { contains: q, mode: 'insensitive' } }, ...phoneFilter] } }] }] },
            select: { id: true, code: true, status: true, packageInterest: true, customer: { select: { name: true, phone: true } } },
            take: 8,
            orderBy: { createdAt: 'desc' },
          })
        : [],
      can(req, 'booking.read')
        ? prisma.booking.findMany({
            where: { AND: [bookingScope(req), { OR: [{ code: { contains: q, mode: 'insensitive' } }, { customer: { OR: [{ name: { contains: q, mode: 'insensitive' } }, ...phoneFilter] } }] }] },
            select: { id: true, code: true, title: true, status: true, customer: { select: { name: true } } },
            take: 6,
          })
        : [],
      can(req, 'customer.read')
        ? prisma.customer.findMany({
            where: { AND: [customerScope(req), { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }, ...phoneFilter] }] },
            select: { id: true, name: true, phone: true, city: true },
            take: 6,
          })
        : [],
    ]);
    res.json({ enquiries, bookings, customers });
  }),
);

// ── Documents ──
const SENSITIVE = new Set(['ID_PROOF']);
const KIND = z.enum(['ID_PROOF', 'TICKET', 'VOUCHER', 'OTHER']);

/** Documents shown together may not share a name: the second "Ticket.pdf" becomes "Ticket (2).pdf". */
async function freeName(name: string, link: { enquiryId?: string | null; bookingId?: string | null; customerId?: string | null }, exceptId?: string) {
  const scope = link.enquiryId ? { enquiryId: link.enquiryId } : link.bookingId ? { bookingId: link.bookingId } : { customerId: link.customerId };
  const taken = await prisma.document.findMany({ where: { ...scope, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } });
  return uniqueName(name, taken.map((d) => d.name));
}

r.post(
  '/documents',
  documentUpload.single('file'),
  ah(async (req, res) => {
    const file = req.file;
    try {
      const meta = z
        .object({ kind: KIND, enquiryId: z.string().optional(), bookingId: z.string().optional(), customerId: z.string().optional(), travellerId: z.string().optional() })
        .parse(req.body);
      if (!file) throw badRequest('No file uploaded');
      if (meta.enquiryId) await assertEnquiryAccess(req, meta.enquiryId);
      if (meta.bookingId) await assertBookingAccess(req, meta.bookingId);
      if (meta.customerId) await assertCustomerAccess(req, meta.customerId);
      if (!meta.enquiryId && !meta.bookingId && !meta.customerId) throw badRequest('Attach the document to an enquiry, booking or customer');
      const type = assertUploadable(file.originalname, await headOf(file.path));
      await assertClean(file.path, file.originalname);

      const encrypted = SENSITIVE.has(meta.kind);
      const folder = encrypted ? 'secure' : 'docs';
      await fs.mkdir(path.resolve(env.UPLOAD_DIR, folder), { recursive: true });
      const storedPath = path.join(folder, `${crypto.randomUUID()}.${encrypted ? 'bin' : type.ext}`);
      const target = path.resolve(env.UPLOAD_DIR, storedPath);
      if (encrypted) await fs.writeFile(target, encryptBuffer(await fs.readFile(file.path)), { mode: 0o600 });
      else await fs.rename(file.path, target);

      const doc = await prisma.document
        .create({
          data: { ...meta, name: await freeName(file.originalname, meta), mimeType: type.mime, sizeBytes: file.size, storagePath: storedPath, encrypted, uploadedById: req.user!.id },
        })
        .catch(async (e) => {
          await fs.rm(target, { force: true });
          throw e;
        });
      await audit(req, 'FILE_UPLOAD', 'Document', doc.id, { name: doc.name, kind: doc.kind, size: doc.sizeBytes });
      // Written directly: a stored file is not contact with the customer, so it must not count as activity on the lead.
      await prisma.activity.create({
        data: { type: 'DOCUMENT', title: `${doc.encrypted ? 'ID proof' : 'Document'} uploaded: ${doc.name}`, enquiryId: doc.enquiryId, bookingId: doc.bookingId, customerId: doc.customerId, userId: req.user!.id, meta: { documentId: doc.id, name: doc.name } },
      });
      res.status(201).json(doc);
    } finally {
      if (file) await fs.rm(file.path, { force: true });
    }
  }),
);

r.get(
  '/documents/:id/download',
  ah(async (req, res) => {
    const file = await resolveFile(req, `doc:${req.params.id}`);
    const disk = await materialise(file);
    await audit(req, file.sensitive ? 'DOWNLOAD_ID_PROOF' : 'FILE_DOWNLOAD', 'Document', req.params.id, { name: file.name });
    res.setHeader('Content-Type', file.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition('attachment', file.name));
    res.setHeader('Content-Length', disk.size);
    res.setHeader('Cache-Control', 'no-store');
    if (!disk.size) return res.end();
    await pipeline(await streamRange(disk, 0, disk.size - 1), res);
  }),
);

/** Only the person who uploaded a document, or an administrator, may rename or delete it. */
async function ownDocument(req: Request) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc) throw notFound('Document');
  await assertDocumentAccess(req, doc);
  if (doc.uploadedById !== req.user!.id && !can(req, 'settings.manage')) throw forbidden();
  return doc;
}

/** Rename, or change the kind. An ID proof is stored encrypted, so that kind is chosen at upload only. */
r.patch(
  '/documents/:id',
  validate(z.object({ name: z.string().trim().min(1).max(200).optional(), kind: KIND.optional() })),
  ah(async (req, res) => {
    const doc = await ownDocument(req);
    const b = req.body as { name?: string; kind?: string };
    if (b.kind && b.kind !== doc.kind && (SENSITIVE.has(b.kind) || SENSITIVE.has(doc.kind))) throw badRequest('Upload the file again to change it to or from an ID proof');
    let name: string | undefined;
    if (b.name) {
      const ext = path.extname(doc.name);
      const typed = cleanName(b.name);
      name = await freeName(typed.toLowerCase().endsWith(ext.toLowerCase()) ? typed : cleanName(typed + ext), doc, doc.id);
    }
    const u = await prisma.document.update({ where: { id: doc.id }, data: { name, kind: b.kind } });
    await audit(req, 'UPDATE', 'Document', doc.id, { from: { name: doc.name, kind: doc.kind }, to: { name: u.name, kind: u.kind } });
    res.json(u);
  }),
);

r.delete(
  '/documents/:id',
  ah(async (req, res) => {
    const doc = await ownDocument(req);
    await fs.rm(path.resolve(env.UPLOAD_DIR, doc.storagePath), { force: true });
    await dropCache(`doc:${doc.id}`);
    await prisma.document.delete({ where: { id: doc.id } });
    await audit(req, 'DELETE', 'Document', doc.id, { name: doc.name });
    res.json({ ok: true });
  }),
);

export default r;
