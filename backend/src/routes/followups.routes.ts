import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { requirePermission, can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { assertEnquiryAccess, assertBookingAccess } from '../services/scope';
import { logActivity, notify } from '../lib/audit';
import { followUpUpload } from '../middleware/upload';
import { storeChatFile, storedFiles, type StoredFile } from '../services/chatFiles';
import { scheduleFollowUpSend, sendFollowUp, syncNextFollowUp as syncNext } from '../services/automation/workflows/followups';

const r = Router();
r.use(requirePermission('followup.manage'));

const TYPE = z.enum(['CALL', 'WHATSAPP', 'EMAIL', 'MEETING']);

const MAX_FILES = 5;
const MAX_TOTAL = 18 * 1024 * 1024; // what still fits into one email

/** Forms with files arrive as multipart, where every value is text. */
const flag = z.preprocess((v) => (typeof v === 'string' ? v === 'true' : v), z.boolean());
const MESSAGE = z.string().trim().max(4000).refine((t) => !/\{\{\s*\w+\s*\}\}/.test(t), 'Replace the {{placeholders}} in the message');

async function saveFiles(req: Request, kept: StoredFile[] = []): Promise<StoredFile[]> {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (kept.length + files.length > MAX_FILES) throw badRequest(`Attach up to ${MAX_FILES} files`);
  if ([...kept.map((f) => f.size), ...files.map((f) => f.size)].reduce((a, b) => a + b, 0) > MAX_TOTAL) throw badRequest('The files together may be up to 18 MB');
  const out = [...kept];
  for (const f of files) out.push(await storeChatFile(f));
  return out;
}

/** An automatic message needs a channel, something to send and an address to send it to. */
async function assertSendable(req: Request, f: { type: string; channel?: string | null; message?: string | null; files: number; customerId: string | null }) {
  if (!can(req, 'inbox.use')) throw forbidden('You may not send messages to customers');
  if (f.type !== 'WHATSAPP' && f.type !== 'EMAIL') throw badRequest('Only WhatsApp and email follow-ups can be sent automatically');
  if (!f.message?.trim() && !f.files) throw badRequest('Write the message or attach a file');
  const c = f.customerId ? await prisma.customer.findUnique({ where: { id: f.customerId }, select: { phone: true, whatsapp: true, email: true } }) : null;
  if (!c) throw badRequest('No customer is linked to this follow-up');
  if (f.channel === 'INSTAGRAM' || f.channel === 'MESSENGER') return; // answers go to the chat they wrote from
  if (f.type === 'WHATSAPP' && !c.phone && !c.whatsapp) throw badRequest('This customer has no phone / WhatsApp number');
  if (f.type === 'EMAIL' && !c.email) throw badRequest('This customer has no email address');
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
          customer: { select: { id: true, name: true, phone: true, whatsapp: true } },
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

const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return s; // rejected by the schema
  }
};

const createSchema = z.object({
  enquiryId: z.string().optional().nullable(),
  bookingId: z.string().optional().nullable(),
  type: TYPE,
  title: z.string().max(200).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  dueAt: z.coerce.date(),
  assignedToId: z.string().optional(),
  message: MESSAGE.optional().nullable(),
  autoSend: flag.optional().default(false),
});

r.post(
  '/',
  followUpUpload.array('files', MAX_FILES),
  validate(createSchema),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof createSchema>;
    if (!b.enquiryId && !b.bookingId) throw badRequest('Link the follow-up to an enquiry or booking');
    const e = b.enquiryId ? await assertEnquiryAccess(req, b.enquiryId) : null;
    const bk = b.bookingId ? await assertBookingAccess(req, b.bookingId) : null;
    const assignedToId = can(req, 'enquiry.assign') && b.assignedToId ? b.assignedToId : req.user!.id;
    const customerId = e?.customerId ?? bk?.customerId ?? null;
    if (b.autoSend) await assertSendable(req, { type: b.type, message: b.message, files: (req.files as unknown[] | undefined)?.length ?? 0, customerId });
    const files = await saveFiles(req);
    const f = await prisma.followUp.create({
      data: { ...b, message: b.message || null, attachments: files.length ? (files as unknown as Prisma.InputJsonValue) : undefined, assignedToId, createdById: req.user!.id, customerId },
    });
    if (f.autoSend) await scheduleFollowUpSend(f);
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

/** Message, files and automatic sending of an open follow-up. */
r.patch(
  '/:id',
  followUpUpload.array('files', MAX_FILES),
  validate(z.object({ message: MESSAGE.optional().nullable(), autoSend: flag.optional(), keepFiles: z.preprocess((v) => (typeof v === 'string' ? safeJson(v) : v), z.array(z.string())).optional() })),
  ah(async (req, res) => {
    const f = await own(req, req.params.id);
    if (f.status !== 'PENDING') throw badRequest('Follow-up is not pending');
    const b = req.body as { message?: string | null; autoSend?: boolean; keepFiles?: string[] };
    const current = storedFiles(f.attachments);
    const kept = b.keepFiles ? current.filter((x) => b.keepFiles!.includes(x.url)) : current;
    const autoSend = b.autoSend ?? f.autoSend;
    const message = b.message === undefined ? f.message : b.message || null;
    if (autoSend) await assertSendable(req, { type: f.type, channel: f.channel, message, files: kept.length + ((req.files as unknown[] | undefined)?.length ?? 0), customerId: f.customerId });
    if (autoSend && f.dueAt <= new Date()) throw badRequest('The time has passed – reschedule it, or press Send now');
    const files = await saveFiles(req, kept);
    const u = await prisma.followUp.update({ where: { id: f.id }, data: { message, autoSend, attachments: files as unknown as Prisma.InputJsonValue, sendError: null } });
    if (autoSend) await scheduleFollowUpSend(u);
    res.json(u);
  }),
);

/** Sends the prepared message and files right away. */
r.post(
  '/:id/send',
  ah(async (req, res) => {
    const f = await own(req, req.params.id);
    if (f.status !== 'PENDING') throw badRequest('Follow-up is not pending');
    await assertSendable(req, { type: f.type, channel: f.channel, message: f.message, files: storedFiles(f.attachments).length, customerId: f.customerId });
    res.json(await sendFollowUp(f.id, { manual: true }));
  }),
);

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
      prisma.followUp.update({ where: { id: f.id }, data: { dueAt: req.body.dueAt, rescheduleCount: { increment: 1 }, reminderSentAt: null, sendError: null } }),
    ]);
    if (f.autoSend) await scheduleFollowUpSend({ id: f.id, dueAt: req.body.dueAt });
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
