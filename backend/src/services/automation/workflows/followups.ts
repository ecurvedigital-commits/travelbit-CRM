/**
 * Follow-ups that send themselves.
 *   - Staff schedule a WhatsApp / email follow-up with a message and files ("Send automatically").
 *   - A customer writes "2-3 din baad msg karna": the message is read (Claude) and the follow-up is
 *     created, moved or cancelled on its own; at that time the CRM writes to the customer.
 * If nothing could be delivered the follow-up stays open with the reason and the assignee is reminded.
 */
import type { Channel, FollowUp, Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { getSetting } from '../../../lib/settings';
import { logger } from '../../../lib/logger';
import { OPEN_STATUSES } from '../../assignment.service';
import { loadChatFile, storedFiles } from '../../chatFiles';
import { sendWhatsAppToCustomer, type ChatAttachment } from '../../messaging.service';
import { readCallback } from '../callbackReader';
import { buildVars, loadRefs } from '../context';
import { deliverToCustomer } from '../deliver';
import { ackIn, customerLanguage } from '../language';
import { enqueueScheduledAction } from '../queue';
import { registerJob, registerSystemHandler, registerWorkflow } from '../registry';
import { automationActivity, fallbackAssignee, notifyUsers } from '../staff';
import { formatIST } from '../time';
import type { JobOutcome } from '../types';

export const FOLLOWUP_TEMPLATE = 'scheduled_followup';
const LABEL: Record<string, string> = { WHATSAPP: 'WhatsApp', EMAIL: 'email', INSTAGRAM: 'Instagram', MESSENGER: 'Messenger' };
const MISSED_AFTER_MS = 48 * 3_600_000;
const FILES_WAIT_MS = 7 * 86_400_000;

/** Keeps Enquiry.nextFollowUpAt equal to its earliest pending follow-up. */
export async function syncNextFollowUp(enquiryId?: string | null) {
  if (!enquiryId) return;
  const next = await prisma.followUp.findFirst({ where: { enquiryId, status: 'PENDING' }, orderBy: { dueAt: 'asc' } });
  await prisma.enquiry.update({ where: { id: enquiryId }, data: { nextFollowUpAt: next?.dueAt ?? null } });
}

/** Queues the send. Moving the follow-up queues a new job; the old one sees the changed time and does nothing. */
export async function scheduleFollowUpSend(f: Pick<FollowUp, 'id' | 'dueAt'>) {
  await enqueueScheduledAction({ key: `followup:${f.id}:${f.dueAt.getTime()}`, actionType: 'FOLLOWUP_SEND', entityType: 'FollowUp', entityId: f.id, runAt: f.dueAt, payload: { trigger: 'FOLLOW_UP', dueAt: f.dueAt.toISOString() } });
}

async function emailSubject(customerId: string, brand: string) {
  const last = await prisma.message.findFirst({ where: { channel: 'EMAIL', conversation: { customerId } }, orderBy: { createdAt: 'desc' }, select: { subject: true, meta: true } });
  const s = (last?.subject ?? (last?.meta as { subject?: string } | null)?.subject ?? '').replace(/^(\s*re:)+\s*/i, '').trim();
  return s ? `Re: ${s}` : `Your trip enquiry – ${brand}`;
}

const linkOf = (f: FollowUp) => (f.enquiryId ? `/enquiries/${f.enquiryId}` : '/follow-ups');

export interface FollowUpSendResult {
  sent: boolean;
  skipped?: boolean;
  summary: string;
  fallbackUrl?: string;
}

/** Sends one follow-up now. `manual` = a staff member pressed "Send now". Throws DeferError in quiet hours. */
export async function sendFollowUp(id: string, opts: { manual?: boolean; dryRun?: boolean } = {}): Promise<FollowUpSendResult> {
  const f = await prisma.followUp.findUnique({ where: { id }, include: { enquiry: { select: { status: true, code: true } } } });
  if (!f || f.status !== 'PENDING' || f.sentAt) return { sent: false, skipped: true, summary: 'Follow-up is no longer open' };
  if (!opts.manual) {
    const status = f.enquiry?.status;
    const closed = status && (['LOST', 'NOT_INTERESTED', 'INVALID'].includes(status) || (status === 'BOOKED' && f.sourceMessageId));
    if (closed) {
      await prisma.followUp.update({ where: { id }, data: { status: 'CANCELLED', outcome: `Not sent: enquiry is ${status.toLowerCase().replace(/_/g, ' ')}` } });
      await syncNextFollowUp(f.enquiryId);
      return { sent: false, skipped: true, summary: `Not sent – enquiry is ${status}` };
    }
  }
  const fail = async (reason: string, fallbackUrl?: string): Promise<FollowUpSendResult> => {
    if (opts.dryRun) return { sent: false, skipped: true, summary: `Dry run: ${reason}` };
    // reminderSentAt is cleared so the normal follow-up reminder now asks the consultant to do it
    await prisma.followUp.update({ where: { id }, data: { sendError: reason.slice(0, 500), reminderSentAt: null } });
    return { sent: false, summary: `Follow-up message not sent – ${reason}`, fallbackUrl };
  };
  if (!f.customerId) return fail('No customer is linked to this follow-up');
  if (!opts.manual && Date.now() - f.dueAt.getTime() > MISSED_AFTER_MS) return fail('It was due more than 2 days ago (automations were off). Check it and press Send now');

  const files: ChatAttachment[] = [];
  for (const s of storedFiles(f.attachments)) {
    try {
      files.push(await loadChatFile(s));
    } catch {
      return fail(`The attached file "${s.name}" is missing on the server. Attach it again`);
    }
  }
  const a = await getSetting('automation');
  const company = await getSetting('company');
  const l = await loadRefs({ customerId: f.customerId, enquiryId: f.enquiryId, bookingId: f.bookingId });
  const first: Channel = f.channel ?? (f.type === 'EMAIL' ? 'EMAIL' : 'WHATSAPP');
  const r = await deliverToCustomer({
    customerId: f.customerId,
    templateKey: FOLLOWUP_TEMPLATE,
    text: f.message?.trim() || undefined,
    subject: await emailSubject(f.customerId, company.shortName),
    channels: [first, 'WHATSAPP', 'EMAIL'],
    category: 'SERVICE',
    reply: true, // promised to the customer or chosen by staff: the daily cap must not swallow it
    respectQuietHours: !opts.manual && !!f.sourceMessageId,
    vars: await buildVars(l),
    files,
    dryRun: !!opts.dryRun,
    ruleKey: 'followup.send',
    language: a.welcome.language,
  });
  if (opts.dryRun) return { sent: false, skipped: true, summary: `Dry run: follow-up ${r.status === 'DRY_RUN' ? `would go via ${LABEL[r.channel ?? ''] ?? r.channel}` : `would be skipped – ${r.reason}`}` };
  if (r.status !== 'SENT') return fail(r.reason ?? 'No channel available', r.fallbackUrl);

  const via = LABEL[r.channel!] ?? r.channel;
  const usedTemplate = r.attempts.some((x) => x.status === 'SENT' && x.mode === 'TEMPLATE');
  // outside WhatsApp's 24-hour window only the approved template went out; the rest follows once they reply
  const filesPending = usedTemplate && (files.length > 0 || (!f.sourceMessageId && !!f.message?.trim()));
  const outcome = [
    `Message sent ${opts.manual ? '' : 'automatically '}via ${via}`,
    files.length && !filesPending && !r.fileErrors?.length ? `with ${files.length} file(s)` : '',
    filesPending ? '– WhatsApp allowed only the approved template (24-hour rule); the full message and files go out as soon as the customer replies' : '',
    r.fileErrors?.length ? `– but not delivered: ${r.fileErrors.join('; ')}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  await prisma.followUp.update({ where: { id }, data: { status: 'COMPLETED', sentAt: new Date(), completedAt: new Date(), outcome, sendError: null, filesPending } });
  await syncNextFollowUp(f.enquiryId);
  await automationActivity({ type: 'FOLLOW_UP_DONE', title: `Follow-up: ${outcome}`, enquiryId: f.enquiryId, bookingId: f.bookingId, customerId: f.customerId });
  if (r.fileErrors?.length) await notifyUsers([f.assignedToId], { type: 'FOLLOW_UP_DUE', title: `Files not delivered to ${l.customer?.name ?? 'customer'}`, body: r.fileErrors.join('; '), link: linkOf(f) });
  return { sent: true, summary: outcome };
}

registerJob('FOLLOWUP_SEND', async (sa, opts): Promise<JobOutcome> => {
  const f = await prisma.followUp.findUnique({ where: { id: sa.entityId }, select: { autoSend: true, dueAt: true } });
  if (!f?.autoSend || f.dueAt.toISOString() !== (sa.payload as { dueAt?: string }).dueAt) return { status: 'SKIPPED', summary: 'Follow-up was moved, changed or removed' };
  const r = await sendFollowUp(sa.entityId, { dryRun: opts.dryRun });
  return { status: r.sent ? 'SUCCESS' : opts.dryRun ? 'DRY_RUN' : r.skipped ? 'SKIPPED' : 'FAILED', summary: r.summary };
});

// ───────────── files that had to wait for WhatsApp's 24-hour window ─────────────

registerSystemHandler('MESSAGE_RECEIVED', async (ctx, facts) => {
  if (!ctx.customerId || facts.inboundChannel !== 'WHATSAPP') return;
  const waiting = await prisma.followUp.findMany({ where: { customerId: ctx.customerId, filesPending: true, sentAt: { gt: new Date(Date.now() - FILES_WAIT_MS) } }, select: { id: true } });
  for (const f of waiting) await enqueueScheduledAction({ key: `followup-files:${f.id}`, actionType: 'FOLLOWUP_FILES', entityType: 'FollowUp', entityId: f.id, payload: { trigger: 'MESSAGE_RECEIVED' } });
});

registerJob('FOLLOWUP_FILES', async (sa, opts): Promise<JobOutcome> => {
  if (opts.dryRun) return { status: 'DRY_RUN', summary: 'Dry run: would send the waiting follow-up files' };
  const claimed = await prisma.followUp.updateMany({ where: { id: sa.entityId, filesPending: true }, data: { filesPending: false } });
  if (!claimed.count) return { status: 'SKIPPED', summary: 'Files already sent' };
  const f = await prisma.followUp.findUniqueOrThrow({ where: { id: sa.entityId }, include: { customer: true } });
  if (!f.customer) return { status: 'SKIPPED', summary: 'Customer not found' };
  const meta = { automation: true, rule: 'followup.send' };
  const errors: string[] = [];
  const send = async (what: string, fn: () => Promise<{ sent: boolean; reason?: string }>) => {
    const r = await fn().catch((e: Error) => ({ sent: false, reason: e.message }));
    if (!r.sent) errors.push(`${what}: ${r.reason ?? 'not sent'}`);
  };
  // a message the customer asked for has served its purpose once they reply; one written by staff has not been seen yet
  if (!f.sourceMessageId && f.message?.trim()) await send('Message', () => sendWhatsAppToCustomer(f.customer!, f.message!.trim(), { templateName: FOLLOWUP_TEMPLATE, meta }));
  for (const s of storedFiles(f.attachments)) await send(s.name, async () => sendWhatsAppToCustomer(f.customer!, '', { attachment: await loadChatFile(s), templateName: FOLLOWUP_TEMPLATE, meta }));
  if (errors.length) await notifyUsers([f.assignedToId], { type: 'FOLLOW_UP_DUE', title: `Not delivered to ${f.customer.name}`, body: errors.join('; ').slice(0, 500), link: linkOf(f) });
  return { status: errors.length ? 'FAILED' : 'SUCCESS', summary: errors.length ? `Follow-up files: ${errors.join('; ')}`.slice(0, 480) : 'Waiting follow-up message / files sent after the customer replied' };
});

// ───────────── "message me after 2-3 days" ─────────────

registerWorkflow('readCallback', async (_p, ctx) => {
  if (!ctx.messageId) return { status: 'SKIPPED', summary: 'No message on the event' };
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: 'Dry run: would read whether the customer asked to be contacted later' };
  const msg = await prisma.message.findUnique({ where: { id: ctx.messageId }, select: { id: true, body: true, createdAt: true, direction: true, conversationId: true, conversation: { select: { channel: true, customer: { select: { id: true, name: true, phone: true, whatsapp: true, email: true } } } } } });
  if (!msg || msg.direction !== 'INBOUND') return { status: 'SKIPPED', summary: 'Message not found' };
  if (Date.now() - msg.createdAt.getTime() > 86_400_000) return { status: 'SKIPPED', summary: 'Message is older than a day' };
  const channel = msg.conversation.channel;
  const customer = msg.conversation.customer;
  if (!LABEL[channel]) return { status: 'SKIPPED', summary: `Not read on ${channel.toLowerCase()}` };

  const enquiry = await prisma.enquiry.findFirst({ where: { customerId: customer.id, deletedAt: null, status: { in: [...OPEN_STATUSES] } }, orderBy: { createdAt: 'desc' }, select: { id: true, assignedToId: true, packageInterest: true, package: { select: { name: true } }, destination: { select: { name: true } } } });
  const pending = await prisma.followUp.findFirst({ where: { customerId: customer.id, status: 'PENDING', sourceMessageId: { not: null } }, orderBy: { createdAt: 'desc' } });
  const history = await prisma.message.findMany({ where: { conversationId: msg.conversationId, createdAt: { lt: msg.createdAt }, status: { notIn: ['NOT_SENT', 'FAILED'] } }, orderBy: { createdAt: 'desc' }, take: 8, select: { direction: true, body: true } });
  const { ai } = await getSetting('automation');
  const d = await readCallback({
    text: msg.body,
    now: msg.createdAt,
    customerName: customer.name,
    interest: enquiry?.package?.name ?? enquiry?.packageInterest ?? enquiry?.destination?.name,
    history: history.reverse().map((h) => ({ from: h.direction === 'INBOUND' ? 'customer' : 'us', text: h.body })),
    pendingAt: pending?.dueAt,
  });
  if (d.action === 'NONE') return { status: 'SKIPPED', summary: 'Customer did not ask to be contacted later' };

  if (d.action === 'CANCEL') {
    if (!pending) return { status: 'SKIPPED', summary: 'Nothing scheduled to cancel' };
    await prisma.followUp.update({ where: { id: pending.id }, data: { status: 'CANCELLED', outcome: 'Customer said it is no longer needed' } });
    await syncNextFollowUp(pending.enquiryId);
    await automationActivity({ title: 'Scheduled follow-up cancelled – the customer said it is not needed', enquiryId: pending.enquiryId, customerId: customer.id });
    return { status: 'DONE', summary: `Scheduled follow-up cancelled (read by ${d.via})` };
  }

  const autoSend = d.contactBy === 'MESSAGE';
  const when = formatIST(d.at, { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const data = {
    type: d.contactBy === 'CALL' ? ('CALL' as const) : channel === 'EMAIL' ? ('EMAIL' as const) : ('WHATSAPP' as const),
    channel: autoSend ? channel : null,
    autoSend,
    dueAt: d.at,
    title: `Customer asked for a ${d.contactBy === 'CALL' ? 'call' : 'message'} on ${when}`,
    notes: `Customer wrote: "${msg.body.replace(/\s+/g, ' ').slice(0, 300)}"`,
    sourceMessageId: msg.id,
    sendError: null,
    reminderSentAt: null,
  } satisfies Prisma.FollowUpUncheckedUpdateInput;
  let f: FollowUp;
  if (pending) {
    // moved: the text and files staff may have edited stay as they are
    f = await prisma.followUp.update({ where: { id: pending.id }, data: { ...data, message: pending.message ?? d.message, rescheduleCount: { increment: 1 }, reschedules: { create: { fromAt: pending.dueAt, toAt: d.at, reason: 'Customer asked for a new time' } } } });
  } else {
    const assignedToId = await fallbackAssignee([enquiry?.assignedToId]);
    if (!assignedToId) return { status: 'SKIPPED', summary: 'No active user to own the follow-up' };
    const text = d.message ?? (await defaultMessage(customer.name, enquiry?.package?.name ?? enquiry?.packageInterest ?? enquiry?.destination?.name, ai.defaultLanguage));
    f = await prisma.followUp.create({ data: { ...data, message: autoSend ? text : null, assignedToId, customerId: customer.id, enquiryId: enquiry?.id ?? null } });
  }
  if (autoSend) await scheduleFollowUpSend(f);
  await syncNextFollowUp(f.enquiryId);
  await automationActivity({ title: `${data.title}${autoSend ? ' – it will be sent automatically' : ''}`, enquiryId: f.enquiryId, customerId: customer.id });
  await notifyUsers([f.assignedToId], { type: 'FOLLOW_UP', title: `${customer.name}: ${d.contactBy === 'CALL' ? 'call' : 'message'} on ${when}`, body: autoSend ? 'The customer asked for it. The CRM will send the message by itself; you can edit it or add files under Follow-ups.' : 'The customer asked for a call.', link: '/follow-ups' });
  logger.info({ followUpId: f.id, via: d.via }, 'customer asked to be contacted later');
  return { status: 'DONE', summary: `${pending ? 'Moved' : 'Scheduled'}: ${d.contactBy.toLowerCase()} on ${when} (read by ${d.via})` };
});

async function defaultMessage(name: string, interest: string | null | undefined, language: 'hinglish' | 'english') {
  const { shortName } = await getSetting('company');
  const n = name.trim().split(/\s+/)[0];
  return language === 'english'
    ? `Namaste ${n} 🙏 You had asked us to message you today${interest ? ` about ${interest}` : ''}. Shall we share the details and the best options for you? – ${shortName}`
    : `Namaste ${n} ji 🙏 Aapne aaj message karne ke liye kaha tha${interest ? ` (${interest})` : ''}. Kya hum aapko details aur best options bhej dein? – ${shortName}`;
}

/** What the auto-reply says right after the customer asked for a later contact (used when AI is not available). */
export async function promisedFollowUp(messageId: string) {
  const f = await prisma.followUp.findFirst({ where: { sourceMessageId: messageId, status: 'PENDING' }, select: { dueAt: true, type: true, customerId: true } });
  if (!f) return null;
  const own = f.customerId ? ackIn(await customerLanguage(f.customerId)) : null;
  const { ai } = await getSetting('automation');
  const { shortName } = await getSetting('company');
  const when = formatIST(f.dueAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const call = f.type === 'CALL';
  return {
    when: `${call ? 'call' : 'message'} on ${when}`,
    text: own
      ? `${own.later(when)} – ${shortName}`
      : ai.defaultLanguage === 'english'
        ? `Sure 🙏 We will ${call ? 'call' : 'message'} you on ${when}. If you have any question before that, just write here. – ${shortName}`
        : `Zaroor 🙏 Hum aapko ${when} par ${call ? 'call' : 'message'} karenge. Tab tak koi bhi sawaal ho to yahin likh dijiye. – ${shortName}`,
  };
}
