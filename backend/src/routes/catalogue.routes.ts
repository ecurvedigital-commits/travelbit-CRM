import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, notFound, badRequest } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { serialize } from '../lib/money';
import { audit } from '../lib/audit';

const r = Router();
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);

// ── Lookups (any signed-in staff) ──
r.get(
  '/lookups',
  ah(async (_req, res) => {
    const [destinations, categories, departureCities, packageTypes, users] = await Promise.all([
      prisma.destination.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      prisma.packageCategory.findMany({ orderBy: { name: 'asc' } }),
      prisma.departureCity.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      prisma.packageType.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      prisma.user.findMany({
        where: { isActive: true, deletedAt: null, role: { key: { not: 'PARTNER_AGENT' } } },
        select: { id: true, name: true, role: { select: { key: true } } },
        orderBy: { name: 'asc' },
      }),
    ]);
    res.json({ destinations, categories, departureCities, packageTypes, users: users.map((u) => ({ id: u.id, name: u.name, role: u.role.key })) });
  }),
);

const lookupSchema = z.object({ name: z.string().min(1).max(80), sortOrder: z.coerce.number().int().optional(), isActive: z.boolean().optional() });

for (const [path, model] of [
  ['departure-cities', 'departureCity'],
  ['package-types', 'packageType'],
] as const) {
  r.post(
    `/${path}`,
    requirePermission('package.manage'),
    validate(lookupSchema),
    ah(async (req, res) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      res.status(201).json(await (prisma[model] as any).create({ data: req.body }));
    }),
  );
  r.patch(
    `/${path}/:id`,
    requirePermission('package.manage'),
    validate(lookupSchema.partial()),
    ah(async (req, res) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      res.json(await (prisma[model] as any).update({ where: { id: req.params.id }, data: req.body }));
    }),
  );
}

r.post(
  '/categories',
  requirePermission('package.manage'),
  validate(z.object({ name: z.string().min(1).max(80) })),
  ah(async (req, res) => {
    res.status(201).json(await prisma.packageCategory.create({ data: { name: req.body.name, slug: slugify(req.body.name) } }));
  }),
);

// ── Destinations ──
const REGION = z.enum(['UTTARAKHAND_CHAR_DHAM', 'HIMACHAL_KASHMIR', 'SOUTH_ASIA', 'SOUTH_EAST_ASIA', 'WEST_ASIA', 'AFRICA', 'EUROPE', 'OTHERS']);
const destSchema = z.object({
  name: z.string().min(1).max(80),
  region: REGION,
  description: z.string().max(2000).optional().nullable(),
  coverImage: z.string().max(500).optional().nullable(),
  isActive: z.boolean().optional(),
  sortOrder: z.coerce.number().int().optional(),
});

r.get(
  '/destinations',
  requirePermission('package.read'),
  ah(async (_req, res) => {
    res.json(await prisma.destination.findMany({ include: { _count: { select: { packages: true, enquiries: true } } }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }));
  }),
);
r.post(
  '/destinations',
  requirePermission('package.manage'),
  validate(destSchema),
  ah(async (req, res) => {
    res.status(201).json(await prisma.destination.create({ data: { ...req.body, slug: slugify(req.body.name) } }));
  }),
);
r.patch(
  '/destinations/:id',
  requirePermission('package.manage'),
  validate(destSchema.partial()),
  ah(async (req, res) => {
    res.json(await prisma.destination.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

// ── Packages ──
r.get(
  '/packages',
  requirePermission('package.read'),
  ah(async (req, res) => {
    const where: Prisma.PackageWhereInput = { deletedAt: null };
    if (req.query.destinationId) where.destinationId = String(req.query.destinationId);
    if (req.query.categoryId) where.categoryId = String(req.query.categoryId);
    if (req.query.active === 'true') where.isActive = true;
    if (req.query.q) where.name = { contains: String(req.query.q), mode: 'insensitive' };
    const items = await prisma.package.findMany({
      where,
      include: { destination: { select: { id: true, name: true, slug: true } }, category: true, packageTypes: true, departureCities: true, _count: { select: { enquiries: true, bookings: true } } },
      orderBy: [{ destination: { sortOrder: 'asc' } }, { name: 'asc' }],
    });
    res.json(serialize(items));
  }),
);

r.get(
  '/packages/:id',
  requirePermission('package.read'),
  ah(async (req, res) => {
    const p = await prisma.package.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: {
        destination: true,
        category: true,
        packageTypes: true,
        departureCities: true,
        itineraryDays: { orderBy: { dayNumber: 'asc' } },
        prices: { include: { packageType: true, departureCity: true }, orderBy: [{ packageType: { sortOrder: 'asc' } }] },
      },
    });
    if (!p) throw notFound('Package');
    res.json(serialize(p));
  }),
);

const daySchema = z.object({
  dayNumber: z.coerce.number().int().min(1).max(60),
  title: z.string().min(1).max(200),
  description: z.string().max(4000).optional().nullable(),
  overnightAt: z.string().max(120).optional().nullable(),
  meals: z.string().max(40).optional().nullable(),
});
const priceSchema = z.object({
  packageTypeId: z.string(),
  departureCityId: z.string().optional().nullable(),
  seasonLabel: z.string().max(60).optional().nullable(),
  validFrom: z.coerce.date().optional().nullable(),
  validTo: z.coerce.date().optional().nullable(),
  pricePerPerson: z.coerce.number().min(0),
});
const pkgSchema = z.object({
  name: z.string().min(2).max(200),
  destinationId: z.string(),
  categoryId: z.string().optional().nullable(),
  nights: z.coerce.number().int().min(0).max(60),
  days: z.coerce.number().int().min(1).max(61),
  startingPrice: z.coerce.number().min(0),
  priceConfirmed: z.boolean().optional(),
  description: z.string().max(5000).optional().nullable(),
  tags: z.array(z.string().max(40)).max(20).default([]),
  highlights: z.array(z.string().max(200)).max(30).default([]),
  inclusions: z.array(z.string().max(300)).max(60).default([]),
  exclusions: z.array(z.string().max(300)).max(60).default([]),
  season: z.string().max(100).optional().nullable(),
  coverImage: z.string().max(500).optional().nullable(),
  isInternational: z.boolean().optional(),
  isActive: z.boolean().optional(),
  departureCityIds: z.array(z.string()).default([]),
  packageTypeIds: z.array(z.string()).default([]),
  itineraryDays: z.array(daySchema).max(60).default([]),
  prices: z.array(priceSchema).max(200).default([]),
});

async function uniqueSlug(name: string, excludeId?: string) {
  const base = slugify(name);
  let slug = base;
  for (let i = 2; await prisma.package.findFirst({ where: { slug, ...(excludeId ? { id: { not: excludeId } } : {}) } }); i++) slug = `${base}-${i}`;
  return slug;
}

r.post(
  '/packages',
  requirePermission('package.manage'),
  validate(pkgSchema),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof pkgSchema>;
    const days = new Set(b.itineraryDays.map((d) => d.dayNumber));
    if (days.size !== b.itineraryDays.length) throw badRequest('Day numbers must be unique');
    const { departureCityIds, packageTypeIds, itineraryDays, prices, ...rest } = b;
    const p = await prisma.package.create({
      data: {
        ...rest,
        slug: await uniqueSlug(b.name),
        departureCities: { connect: departureCityIds.map((id) => ({ id })) },
        packageTypes: { connect: packageTypeIds.map((id) => ({ id })) },
        itineraryDays: { create: itineraryDays },
        prices: { create: prices },
      },
    });
    await audit(req, 'CREATE', 'Package', p.id, { name: p.name });
    res.status(201).json(serialize(p));
  }),
);

r.put(
  '/packages/:id',
  requirePermission('package.manage'),
  validate(pkgSchema),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof pkgSchema>;
    const existing = await prisma.package.findFirst({ where: { id: req.params.id, deletedAt: null } });
    if (!existing) throw notFound('Package');
    const days = new Set(b.itineraryDays.map((d) => d.dayNumber));
    if (days.size !== b.itineraryDays.length) throw badRequest('Day numbers must be unique');
    const { departureCityIds, packageTypeIds, itineraryDays, prices, ...rest } = b;
    const p = await prisma.$transaction(async (tx) => {
      await tx.packageDay.deleteMany({ where: { packageId: existing.id } });
      await tx.packagePrice.deleteMany({ where: { packageId: existing.id } });
      return tx.package.update({
        where: { id: existing.id },
        data: {
          ...rest,
          slug: existing.name === b.name ? existing.slug : await uniqueSlug(b.name, existing.id),
          departureCities: { set: departureCityIds.map((id) => ({ id })) },
          packageTypes: { set: packageTypeIds.map((id) => ({ id })) },
          itineraryDays: { create: itineraryDays },
          prices: { create: prices },
        },
      });
    });
    await audit(req, 'UPDATE', 'Package', p.id, { name: p.name, startingPrice: b.startingPrice });
    res.json(serialize(p));
  }),
);

r.patch(
  '/packages/:id/active',
  requirePermission('package.manage'),
  validate(z.object({ isActive: z.boolean() })),
  ah(async (req, res) => {
    res.json(serialize(await prisma.package.update({ where: { id: req.params.id }, data: { isActive: req.body.isActive } })));
  }),
);

r.delete(
  '/packages/:id',
  requirePermission('package.manage'),
  ah(async (req, res) => {
    const p = await prisma.package.update({ where: { id: req.params.id }, data: { deletedAt: new Date(), isActive: false } });
    await audit(req, 'DELETE', 'Package', p.id, { name: p.name });
    res.json({ ok: true });
  }),
);

// ── Char Dham seasons ──
const SHRINE = z.enum(['KEDARNATH', 'BADRINATH', 'GANGOTRI', 'YAMUNOTRI', 'HEMKUND_SAHIB']);
r.get(
  '/yatra-seasons',
  ah(async (_req, res) => {
    res.json(await prisma.yatraSeason.findMany({ orderBy: [{ year: 'desc' }, { shrine: 'asc' }] }));
  }),
);
r.put(
  '/yatra-seasons',
  requirePermission('settings.manage'),
  validate(z.object({ year: z.coerce.number().int().min(2020).max(2100), shrine: SHRINE, openingDate: z.coerce.date(), closingDate: z.coerce.date(), notes: z.string().max(500).optional().nullable() })),
  ah(async (req, res) => {
    const { year, shrine, ...rest } = req.body;
    if (rest.closingDate <= rest.openingDate) throw badRequest('Closing date must be after opening date');
    res.json(await prisma.yatraSeason.upsert({ where: { year_shrine: { year, shrine } }, create: { year, shrine, ...rest }, update: rest }));
  }),
);
r.delete(
  '/yatra-seasons/:id',
  requirePermission('settings.manage'),
  ah(async (req, res) => {
    await prisma.yatraSeason.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  }),
);

export default r;
