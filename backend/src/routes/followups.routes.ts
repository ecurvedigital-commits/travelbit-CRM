import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound } from '../lib/http';
import { requirePermission, can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { assertEnquiryAccess, assertBookingAccess } from '../services/scope';
import { logActivity, notify } from '../lib/audit';

const r = Router();
r.use(requirePermission('followup.manage'));

const TYPE = z.enum(['CALL', 'WHATSAPP', 'EMAIL', 'MEETING']);

/** Keeps Enquiry.nextFollowUpAt equal to its earliest pending follow-up. */
async function syncNext(enquiryId?: string | null) {
  if (!enquiryId) return;
  const next = await prisma.followUp.findFirst({ where: { enquiryId, status: 'PENDING' }, orderBy: { dueAt: 'asc' } });
  await prisma.enquiry.update({ where: { id: enquiryId }, data: { nextFollowUpAt: next?.dueAt ?? null } });
}

r.get(
  '/',
  ah(async (req, res) => {
    const tab = (req.query.tab as string) || 'today';
    const now = new Date();
    const sod = new Date(now);
    sod.setHours(0, 0, 0, 0);
    const eod = new Date(now);
    eod.setHours(23, 59, 59, 999);
    const mine = !can(req, 'enquiry.read.all') || req.query.mine === 'true';
    const base: Prisma.FollowUpWhereInput = {
      ...(mine ? { assignedToId: req.user!.id } : req.query.assignedToId ? { assignedToId: String(req.query.assignedToId) } : {}),
    };
    const tabs: Record<string, Prisma.FollowUpWhereInput> = {
      today: { status: 'PENDING', dueAt: { gte: sod, lte: eod } },
      upcoming: { status: 'PENDING', dueAt: { gt: eod } },
      overdue: { status: 'PENDING', dueAt: { lt: sod } },
      completed: { status: 'COMPLETED' },
    };
    if (!tabs[tab]) throw badRequest('Unknown tab');
    const [items, ...counts] = await Promise.all([
      prisma.followUp.findMany({
        where: { ...base, ...tabs[tab] },
        include: {
          enquiry: { select: { id: true, code: true, status: true, packageInterest: true, customer: { select: { id: true, name: true, phone: true, whatsapp: true } } } },
          booking: { select: { id: true, code: true, title: true } },
          customer: { select: { id: true, name: true, phone: true } },
          assignedTo: { select: { id: true, name: true } },
          reschedules: { orderBy: { createdAt: 'desc' }, take: 5 },
        },
        orderBy: { dueAt: tab === 'completed' ? 'desc' : 'asc' },
        take: 300,
      }),
      ...Object.values(tabs).map((w) => prisma.followUp.count({ where: { ...base, ...w } })),
    ]);
    res.json({ items, counts: Object.fromEntries(Object.keys(tabs).map((k, i) => [k, counts[i]])) });
  }),
);

const createSchema = z.object({
  enquiryId: z.string().optional().nullable(),
  bookingId: z.string().optional().nullable(),
  type: TYPE,
  title: z.string().max(200).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  dueAt: z.coerce.date(),
  assignedToId: z.string().optional(),
});

r.post(
  '/',
  validate(createSchema),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof createSchema>;
    if (!b.enquiryId && !b.bookingId) throw badRequest('Link the follow-up to an enquiry or booking');
    const e = b.enquiryId ? await assertEnquiryAccess(req, b.enquiryId) : null;
    const bk = b.bookingId ? await assertBookingAccess(req, b.bookingId) : null;
    const assignedToId = can(req, 'enquiry.assign') && b.assignedToId ? b.assignedToId : req.user!.id;
    const f = await prisma.followUp.create({
      data: { ...b, assignedToId, createdById: req.user!.id, customerId: e?.customerId ?? bk?.customerId ?? null },
    });
    await syncNext(f.enquiryId);
    await logActivity({ type: 'FOLLOW_UP', title: `${b.type.toLowerCase()} follow-up scheduled for ${b.dueAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}`, enquiryId: f.enquiryId, bookingId: f.bookingId, userId: req.user!.id });
    if (assignedToId !== req.user!.id) await notify(assignedToId, { type: 'FOLLOW_UP', title: 'New follow-up assigned to you', link: '/follow-ups' });
    res.status(201).json(f);
  }),
);

async function own(req: import('express').Request, id: string) {
  const f = await prisma.followUp.findUnique({ where: { id } });
  if (!f) throw notFound('Follow-up');
  if (f.assignedToId !== req.user!.id && !can(req, 'enquiry.read.all')) throw notFound('Follow-up');
  return f;
}

r.post(
  '/:id/complete',
  validate(z.object({ outcome: z.string().min(1).max(1000), next: z.object({ type: TYPE, dueAt: z.coerce.date(), notes: z.string().max(1000).optional() }).optional() })),
  ah(async (req, res) => {
    const f = await own(req, req.params.id);
    if (f.status !== 'PENDING') throw badRequest('Follow-up is not pending');
    await prisma.followUp.update({ where: { id: f.id }, data: { status: 'COMPLETED', outcome: req.body.outcome, completedAt: new Date() } });
    await logActivity({ type: 'FOLLOW_UP_DONE', title: `Follow-up done: ${req.body.outcome.slice(0, 300)}`, enquiryId: f.enquiryId, bookingId: f.bookingId, userId: req.user!.id });
    let next = null;
    if (req.body.next) {
      next = await prisma.followUp.create({
        data: { enquiryId: f.enquiryId, bookingId: f.bookingId, customerId: f.customerId, type: req.body.next.type, dueAt: req.body.next.dueAt, notes: req.body.next.notes, assignedToId: f.assignedToId, createdById: req.user!.id },
      });
    }
    if (f.enquiryId) {
      const e = await prisma.enquiry.findUnique({ where: { id: f.enquiryId } });
      if (e && !e.firstResponseAt) await prisma.enquiry.update({ where: { id: e.id }, data: { firstResponseAt: new Date() } });
    }
    await syncNext(f.enquiryId);
    res.json({ ok: true, next });
  }),
);

r.post(
  '/:id/reschedule',
  validate(z.object({ dueAt: z.coerce.date(), reason: z.string().max(500).optional() })),
  ah(async (req, res) => {
    const f = await own(req, req.params.id);
    if (f.status !== 'PENDING') throw badRequest('Follow-up is not pending');
    await prisma.$transaction([
      prisma.followUpReschedule.create({ data: { followUpId: f.id, fromAt: f.dueAt, toAt: req.body.dueAt, reason: req.body.reason, byId: req.user!.id } }),
      prisma.followUp.update({ where: { id: f.id }, data: { dueAt: req.body.dueAt, rescheduleCount: { increment: 1 }, reminderSentAt: null } }),
    ]);
    await syncNext(f.enquiryId);
    res.json({ ok: true });
  }),
);

r.post(
  '/:id/cancel',
  ah(async (req, res) => {
    const f = await own(req, req.params.id);
    await prisma.followUp.update({ where: { id: f.id }, data: { status: 'CANCELLED' } });
    await syncNext(f.enquiryId);
    res.json({ ok: true });
  }),
);

export default r;
