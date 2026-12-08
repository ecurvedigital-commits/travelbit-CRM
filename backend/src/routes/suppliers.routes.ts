import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, notFound } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { encrypt } from '../lib/crypto';
import { normalizePhone } from '../lib/phone';
import { serialize } from '../lib/money';
import { audit } from '../lib/audit';

const r = Router();
r.use(requirePermission('supplier.read'));

const TYPE = z.enum(['HOTEL', 'TRANSPORT', 'HELICOPTER', 'GUIDE', 'HOUSEBOAT', 'DMC_PARTNER', 'OTHER']);
const schema = z.object({
  name: z.string().min(1).max(160),
  type: TYPE,
  contactPerson: z.string().max(120).optional().nullable(),
  phone: z.string().max(30).optional().nullable(),
  email: z.string().email().max(200).optional().nullable().or(z.literal('')),
  city: z.string().max(100).optional().nullable(),
  gstin: z.string().max(20).optional().nullable(),
  rateNotes: z.string().max(5000).optional().nullable(),
  bankDetails: z.string().max(1000).optional().nullable(),
  isActive: z.boolean().optional(),
});

function data(b: Partial<z.infer<typeof schema>>) {
  const { bankDetails, ...rest } = b;
  return {
    ...rest,
    email: rest.email === '' ? null : rest.email,
    phone: rest.phone ? normalizePhone(rest.phone) ?? rest.phone : rest.phone,
    ...(bankDetails !== undefined ? { bankDetailsEnc: bankDetails ? encrypt(bankDetails) : null } : {}),
  };
}

r.get(
  '/',
  ah(async (req, res) => {
    const items = await prisma.supplier.findMany({
      where: { deletedAt: null, ...(req.query.type ? { type: String(req.query.type) as never } : {}), ...(req.query.q ? { name: { contains: String(req.query.q), mode: 'insensitive' as const } } : {}) },
      include: { _count: { select: { services: true } }, payables: { where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] } }, select: { amount: true, paidAmount: true } } },
      orderBy: { name: 'asc' },
    });
    res.json(
      serialize(
        items.map(({ bankDetailsEnc, payables, ...s }) => ({
          ...s,
          hasBankDetails: !!bankDetailsEnc,
          outstanding: payables.reduce((sum, p) => sum + Number(p.amount) - Number(p.paidAmount), 0),
        })),
      ),
    );
  }),
);

r.get(
  '/:id',
  ah(async (req, res) => {
    const s = await prisma.supplier.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: { services: { take: 100, orderBy: { serviceDate: 'desc' }, include: { booking: { select: { id: true, code: true, title: true } } } }, payables: { orderBy: { dueDate: 'asc' } } },
    });
    if (!s) throw notFound('Supplier');
    const { bankDetailsEnc, ...safe } = s;
    res.json(serialize({ ...safe, hasBankDetails: !!bankDetailsEnc }));
  }),
);

r.post(
  '/',
  requirePermission('supplier.manage'),
  validate(schema),
  ah(async (req, res) => {
    const s = await prisma.supplier.create({ data: data(req.body) as never });
    res.status(201).json(serialize({ ...s, bankDetailsEnc: undefined }));
  }),
);

r.patch(
  '/:id',
  requirePermission('supplier.manage'),
  validate(schema.partial()),
  ah(async (req, res) => {
    const s = await prisma.supplier.update({ where: { id: req.params.id }, data: data(req.body) });
    if (req.body.bankDetails !== undefined) await audit(req, 'SUPPLIER_BANK_CHANGED', 'Supplier', s.id);
    res.json(serialize({ ...s, bankDetailsEnc: undefined }));
  }),
);

r.delete(
  '/:id',
  requirePermission('supplier.manage'),
  ah(async (req, res) => {
    await prisma.supplier.update({ where: { id: req.params.id }, data: { deletedAt: new Date(), isActive: false } });
    await audit(req, 'DELETE', 'Supplier', req.params.id);
    res.json({ ok: true });
  }),
);

export default r;
