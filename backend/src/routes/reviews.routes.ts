import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { round2 } from '../lib/money';
import { audit } from '../lib/audit';
import { requestReview } from '../services/review.service';
import { assertBookingAccess } from '../services/scope';
import { env } from '../config/env';

const r = Router();
r.use(requirePermission('review.read'));

r.get(
  '/',
  ah(async (req, res) => {
    const where = {
      ...(req.query.flagged === 'true' ? { flagged: true, resolvedAt: null } : {}),
      ...(req.query.submitted === 'false' ? { submittedAt: null } : req.query.submitted === 'true' ? { submittedAt: { not: null } } : {}),
      ...(req.user!.role === 'CONSULTANT' ? { consultantId: req.user!.id } : {}),
    };
    const items = await prisma.review.findMany({
      where,
      include: { customer: { select: { name: true, phone: true } }, booking: { select: { id: true, code: true, title: true } }, package: { select: { name: true } }, consultant: { select: { name: true } } },
      orderBy: { requestedAt: 'desc' },
      take: 500,
    });
    const submitted = await prisma.review.findMany({ where: { submittedAt: { not: null }, rating: { not: null } }, select: { rating: true, packageId: true, consultantId: true, package: { select: { name: true } }, consultant: { select: { name: true } } } });
    const avg = (xs: number[]) => (xs.length ? round2(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
    const group = (key: 'package' | 'consultant') => {
      const m = new Map<string, number[]>();
      for (const s of submitted) {
        const k = s[key]?.name ?? 'Unassigned';
        m.set(k, [...(m.get(k) ?? []), s.rating!]);
      }
      return [...m.entries()].map(([name, xs]) => ({ name, count: xs.length, avg: avg(xs) })).sort((a, b) => (b.avg ?? 0) - (a.avg ?? 0));
    };
    const requested = await prisma.review.count();
    res.json({
      items: items.map((i) => ({ ...i, link: `${env.APP_URL}/feedback/${i.token}`, token: undefined })),
      stats: {
        average: avg(submitted.map((s) => s.rating!)),
        count: submitted.length,
        requested,
        responseRatePct: requested ? round2((submitted.length / requested) * 100) : 0,
        byPackage: group('package'),
        byConsultant: group('consultant'),
        distribution: [5, 4, 3, 2, 1].map((n) => ({ rating: n, count: submitted.filter((s) => s.rating === n).length })),
      },
    });
  }),
);

r.post(
  '/request/:bookingId',
  requirePermission('booking.manage', 'booking.operations', 'review.manage'),
  ah(async (req, res) => {
    const b = await assertBookingAccess(req, req.params.bookingId);
    if (b.status !== 'COMPLETED') throw badRequest('Feedback can be requested after the trip is completed');
    res.json(await requestReview(b.id));
  }),
);

r.post(
  '/:id/resolve',
  requirePermission('review.manage'),
  validate(z.object({ resolution: z.string().min(3).max(2000) })),
  ah(async (req, res) => {
    await prisma.review.update({ where: { id: req.params.id }, data: { resolvedAt: new Date(), resolution: req.body.resolution } });
    await audit(req, 'REVIEW_RESOLVED', 'Review', req.params.id);
    res.json({ ok: true });
  }),
);

export default r;
