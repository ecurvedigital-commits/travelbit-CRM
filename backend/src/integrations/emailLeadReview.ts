/**
 * One-time clean-up: earlier versions opened leads for promotional mail (a hotel's offer mentions "Goa").
 * Email leads nobody has worked on are checked again, a few per run; what is clearly not a customer is
 * marked Invalid. Nothing is deleted, and staff can set the status back.
 */
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { changeStatus } from '../services/enquiry.service';
import { isBulkMail, isClearCustomer, verifyPotentialLead } from './leadVerifier';

/** Marks what this review did; hiddenChatReview.ts may undo it, but never a decision of the staff. */
export const AUTO_INVALID_NOTE = 'Not a customer enquiry:';
const KEY = 'emailLeadReview';
const PER_RUN = 5;

export async function reviewOldEmailLeads(): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const state = (row?.value as { until?: string; after?: string; done?: boolean } | null) ?? {};
  if (state.done) return 0;
  const until = state.until ?? new Date().toISOString();
  const leads = await prisma.enquiry.findMany({
    where: {
      source: 'EMAIL',
      status: 'NEW',
      deletedAt: null,
      createdAt: { lte: new Date(until), ...(state.after ? { gt: new Date(state.after) } : {}) },
      quotations: { none: {} },
      bookings: { none: {} },
      followUps: { none: { createdById: { not: null } } },
      customer: { phone: null, whatsapp: null, conversations: { none: { messages: { some: { sentById: { not: null } } } } } },
    },
    orderBy: { createdAt: 'asc' },
    take: PER_RUN,
    select: {
      id: true,
      createdAt: true,
      specialRequirements: true,
      customer: { select: { name: true, email: true, conversations: { where: { channel: 'EMAIL' }, select: { messages: { where: { direction: 'INBOUND' }, orderBy: { createdAt: 'asc' }, take: 5, select: { body: true, html: { select: { html: true } } } } } } } },
    },
  });
  let marked = 0;
  for (const e of leads) {
    const mails = e.customer?.conversations.flatMap((c) => c.messages) ?? [];
    const text = mails.find((m) => !isBulkMail(m.body, m.html?.html) && isClearCustomer({ channel: 'EMAIL', text: m.body }))?.body ?? mails[0]?.body ?? e.specialRequirements ?? '';
    const bulk = mails.length ? mails.every((m) => isBulkMail(m.body, m.html?.html)) : isBulkMail(text);
    const check = bulk ? { valid: false, reason: 'Promotional / bulk email' } : await verifyPotentialLead({ channel: 'EMAIL', senderName: e.customer?.name, email: e.customer?.email ?? undefined, text });
    if (check.valid) continue;
    await changeStatus(e.id, 'INVALID', null, { lostNote: `${AUTO_INVALID_NOTE} ${check.reason}` });
    await prisma.followUp.updateMany({ where: { enquiryId: e.id, status: 'PENDING', createdById: null }, data: { status: 'CANCELLED', outcome: 'Not a customer enquiry' } });
    marked++;
  }
  const value = { until, done: leads.length < PER_RUN, after: (leads.at(-1)?.createdAt ?? new Date(until)).toISOString() };
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  if (marked) logger.info({ marked }, 'old promotional email leads marked invalid');
  return marked;
}
