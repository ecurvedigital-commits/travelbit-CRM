import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, HttpError, notFound, paging } from '../lib/http';
import { requirePermission, can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { customerScope, assertCustomerAccess } from '../services/scope';
import { normalizePhone } from '../lib/phone';
import { encrypt, decrypt } from '../lib/crypto';
import { audit } from '../lib/audit';
import { serialize } from '../lib/money';
import { sendExport } from '../lib/export';

const r = Router();
r.use(requirePermission('customer.read'));

r.get(
  '/',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = (req.query.q as string | undefined)?.trim();
    const tag = req.query.tag as string | undefined;
    const and: Prisma.CustomerWhereInput[] = [customerScope(req)];
    if (q) {
      const digits = q.replace(/\D/g, '');
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { city: { contains: q, mode: 'insensitive' } },
          ...(digits.length >= 4 ? [{ phone: { contains: digits.slice(-10) } }] : []),
        ],
      });
    }
    if (tag) and.push({ tags: { has: tag } });
    if (req.query.optIn === 'true') and.push({ marketingOptIn: true, optOutAt: null });
    const where = { AND: and };
    const include = { _count: { select: { bookings: true, enquiries: true } } };
    if (req.query.format) {
      if (!can(req, 'enquiry.export')) throw badRequest('Export not permitted for your role');
      const rows = await prisma.customer.findMany({ where, include, orderBy: { createdAt: 'desc' }, take: 20_000 });
      await audit(req, 'EXPORT', 'Customer', null, { count: rows.length });
      return sendExport(res, String(req.query.format), 'customers', rows, [
        { header: 'Name', value: (c) => c.name },
        { header: 'Phone', value: (c) => c.phone },
        { header: 'Email', value: (c) => c.email },
        { header: 'City', value: (c) => c.city },
        { header: 'State', value: (c) => c.state },
        { header: 'Tags', value: (c) => c.tags.join('; ') },
        { header: 'Bookings', value: (c) => c._count.bookings },
        { header: 'Lifetime value', value: (c) => Number(c.lifetimeValue) },
        { header: 'Marketing opt-in', value: (c) => (c.marketingOptIn && !c.optOutAt ? 'Yes' : 'No') },
      ]);
    }
    // Whitelisted: an arbitrary key made Prisma throw (500). Name reads A→Z unless asked otherwise.
    const SORTS = ['createdAt', 'lifetimeValue', 'name'] as const;
    const sort = SORTS.find((s) => s === req.query.sort) ?? 'createdAt';
    const dir = req.query.dir === 'asc' || req.query.dir === 'desc' ? req.query.dir : sort === 'name' ? 'asc' : 'desc';
    const [items, total] = await Promise.all([
      prisma.customer.findMany({ where, include, orderBy: { [sort]: dir }, skip, take }),
      prisma.customer.count({ where }),
    ]);
    res.json(serialize({ items, total, page, pageSize }));
  }),
);

r.get(
  '/:id',
  ah(async (req, res) => {
    await assertCustomerAccess(req, req.params.id);
    const c = await prisma.customer.findUnique({
      where: { id: req.params.id },
      include: {
        travellers: { orderBy: { createdAt: 'asc' } },
        enquiries: { where: { deletedAt: null, isStub: false }, orderBy: { createdAt: 'desc' }, include: { destination: { select: { name: true } }, assignedTo: { select: { name: true } } } },
        bookings: { where: { deletedAt: null }, orderBy: { startDate: 'desc' }, include: { review: true } },
        reviews: true,
        documents: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!c) throw notFound('Customer');
    res.json(serialize({ ...c, travellers: c.travellers.map(({ idNumberEnc: _e, ...t }) => t) }));
  }),
);

const customerSchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().max(30).optional().nullable(),
  whatsapp: z.string().max(30).optional().nullable(),
  email: z.string().email().max(200).optional().nullable().or(z.literal('')),
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  country: z.string().max(100).optional(),
  language: z.string().max(50).optional().nullable(),
  dob: z.coerce.date().optional().nullable(),
  anniversary: z.coerce.date().optional().nullable(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  gstin: z.string().max(20).optional().nullable(),
  notes: z.string().max(4000).optional().nullable(),
  marketingOptIn: z.boolean().optional(),
});

r.patch(
  '/:id',
  requirePermission('customer.update'),
  validate(customerSchema.partial()),
  ah(async (req, res) => {
    const c = await assertCustomerAccess(req, req.params.id);
    const b = req.body as Partial<z.infer<typeof customerSchema>>;
    const data: Prisma.CustomerUpdateInput = { ...b, email: b.email === '' ? null : b.email?.toLowerCase() };
    if (b.phone !== undefined) {
      const p = b.phone ? normalizePhone(b.phone) : null;
      if (b.phone && !p) throw badRequest('Invalid phone number');
      if (p && p !== c.phone) {
        const dup = await prisma.customer.findUnique({ where: { phone: p }, select: { id: true, name: true } });
        if (dup && dup.id !== c.id) throw new HttpError(409, `Another customer (${dup.name}) already uses phone number ${p}`);
      }
      data.phone = p;
    }
    if (b.whatsapp !== undefined) data.whatsapp = b.whatsapp ? normalizePhone(b.whatsapp) : null;
    if (b.marketingOptIn !== undefined && b.marketingOptIn !== c.marketingOptIn) {
      data.optInAt = b.marketingOptIn ? new Date() : c.optInAt;
      data.optOutAt = b.marketingOptIn ? null : new Date();
    }
    const updated = await prisma.customer.update({ where: { id: c.id }, data });
    res.json(serialize(updated));
  }),
);

r.delete(
  '/:id',
  requirePermission('customer.delete'),
  ah(async (req, res) => {
    const c = await assertCustomerAccess(req, req.params.id);
    await prisma.customer.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
    await audit(req, 'DELETE', 'Customer', c.id, { name: c.name });
    res.json({ ok: true });
  }),
);

const travellerSchema = z.object({
  name: z.string().min(1).max(120),
  age: z.coerce.number().int().min(0).max(120).optional().nullable(),
  gender: z.string().max(20).optional().nullable(),
  idType: z.string().max(40).optional().nullable(),
  idNumber: z.string().max(40).optional().nullable(),
  medicalNotes: z.string().max(1000).optional().nullable(),
  mealPreference: z.string().max(40).optional().nullable(),
});

function travellerData(b: Partial<z.infer<typeof travellerSchema>>) {
  const { idNumber, ...rest } = b;
  return {
    ...rest,
    ...(idNumber !== undefined ? { idNumberEnc: idNumber ? encrypt(idNumber) : null, idNumberLast4: idNumber ? idNumber.slice(-4) : null } : {}),
  };
}

r.post(
  '/:id/travellers',
  requirePermission('customer.update'),
  validate(travellerSchema),
  ah(async (req, res) => {
    await assertCustomerAccess(req, req.params.id);
    const t = await prisma.traveller.create({ data: { customerId: req.params.id, ...travellerData(req.body), name: req.body.name as string } });
    const { idNumberEnc: _e, ...safe } = t;
    res.status(201).json(safe);
  }),
);

r.patch(
  '/:id/travellers/:tid',
  requirePermission('customer.update'),
  validate(travellerSchema.partial()),
  ah(async (req, res) => {
    await assertCustomerAccess(req, req.params.id);
    const t = await prisma.traveller.update({ where: { id: req.params.tid, customerId: req.params.id }, data: travellerData(req.body) });
    const { idNumberEnc: _e, ...safe } = t;
    res.json(safe);
  }),
);

r.delete(
  '/:id/travellers/:tid',
  requirePermission('customer.update'),
  ah(async (req, res) => {
    await assertCustomerAccess(req, req.params.id);
    await prisma.traveller.delete({ where: { id: req.params.tid, customerId: req.params.id } });
    res.json({ ok: true });
  }),
);

/** Full ID number, for authorised roles only; every reveal is audited. */
r.get(
  '/:id/travellers/:tid/id-number',
  requirePermission('document.read_sensitive', 'booking.operations'),
  ah(async (req, res) => {
    const t = await prisma.traveller.findFirst({ where: { id: req.params.tid, customerId: req.params.id } });
    if (!t?.idNumberEnc) throw notFound('ID number');
    await audit(req, 'REVEAL_ID', 'Traveller', t.id);
    res.json({ idType: t.idType, idNumber: decrypt(t.idNumberEnc) });
  }),
);

export default r;
