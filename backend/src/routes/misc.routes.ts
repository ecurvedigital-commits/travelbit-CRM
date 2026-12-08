/** Notifications, global search and documents (ID proofs encrypted at rest). */
import { Router } from 'express';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { can } from '../middleware/auth';
import { upload } from '../middleware/upload';
import { enquiryScope, bookingScope, customerScope, assertEnquiryAccess, assertBookingAccess, assertCustomerAccess } from '../services/scope';
import { encryptBuffer, decryptBuffer } from '../lib/crypto';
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

r.post(
  '/documents',
  upload.single('file'),
  ah(async (req, res) => {
    const meta = z
      .object({
        kind: z.enum(['ID_PROOF', 'TICKET', 'VOUCHER', 'OTHER']),
        enquiryId: z.string().optional(),
        bookingId: z.string().optional(),
        customerId: z.string().optional(),
        travellerId: z.string().optional(),
      })
      .parse(req.body);
    if (!req.file) throw badRequest('No file uploaded');
    if (meta.enquiryId) await assertEnquiryAccess(req, meta.enquiryId);
    if (meta.bookingId) await assertBookingAccess(req, meta.bookingId);
    if (meta.customerId) await assertCustomerAccess(req, meta.customerId);
    if (!meta.enquiryId && !meta.bookingId && !meta.customerId) throw badRequest('Attach the document to an enquiry, booking or customer');
    const encrypted = SENSITIVE.has(meta.kind);
    const dir = path.resolve(env.UPLOAD_DIR, encrypted ? 'secure' : 'docs');
    await fs.mkdir(dir, { recursive: true });
    const name = `${crypto.randomUUID()}${encrypted ? '.bin' : path.extname(req.file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '')}`;
    await fs.writeFile(path.join(dir, name), encrypted ? encryptBuffer(req.file.buffer) : req.file.buffer);
    const doc = await prisma.document.create({
      data: {
        ...meta,
        name: req.file.originalname.slice(0, 200),
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        storagePath: path.join(encrypted ? 'secure' : 'docs', name),
        encrypted,
        uploadedById: req.user!.id,
      },
    });
    res.status(201).json(doc);
  }),
);

r.get(
  '/documents/:id/download',
  ah(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc) throw notFound('Document');
    if (doc.enquiryId) await assertEnquiryAccess(req, doc.enquiryId);
    else if (doc.bookingId) await assertBookingAccess(req, doc.bookingId);
    else if (doc.customerId) await assertCustomerAccess(req, doc.customerId);
    if (doc.encrypted && !can(req, 'document.read_sensitive') && !can(req, 'booking.operations') && !can(req, 'settings.manage')) throw forbidden('ID proofs can only be downloaded by authorised roles');
    const buf = await fs.readFile(path.resolve(env.UPLOAD_DIR, doc.storagePath));
    if (doc.encrypted) await audit(req, 'DOWNLOAD_ID_PROOF', 'Document', doc.id);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.name)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(doc.encrypted ? decryptBuffer(buf) : buf);
  }),
);

r.delete(
  '/documents/:id',
  ah(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc) throw notFound('Document');
    if (doc.uploadedById !== req.user!.id && !can(req, 'settings.manage')) throw forbidden();
    await fs.rm(path.resolve(env.UPLOAD_DIR, doc.storagePath), { force: true });
    await prisma.document.delete({ where: { id: doc.id } });
    await audit(req, 'DELETE', 'Document', doc.id, { name: doc.name });
    res.json({ ok: true });
  }),
);

export default r;
