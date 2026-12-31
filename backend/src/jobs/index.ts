/**
 * Lightweight in-process scheduler. Each job is idempotent so running more
 * than one API instance is safe (worst case: duplicate in-app reminder avoided
 * by the reminderSentAt / activity guards).
 */
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { notify, logActivity } from '../lib/audit';
import { getSetting } from '../lib/settings';
import { normalizePhone } from '../lib/phone';
import { sendWhatsAppText } from '../integrations/whatsapp';
import { requestReview } from '../services/review.service';
import { retryFailedWebhooks } from '../routes/webhooks.routes';
import { pollEmailInboxes } from '../integrations/emailSync';
import { reviewHiddenChats } from '../integrations/hiddenChatReview';
import { pollMetaInboxes } from '../integrations/metaSync';
import { cleanPreviewCache } from '../services/files/store';
import { keepWhatsAppMedia, repairWhatsAppMessages } from '../services/waMessages';
import { processScheduledActions, scanQuotationExpiry, scanUntouchedEscalations, scheduleDailyScans } from '../services/automation';

const timers: NodeJS.Timeout[] = [];
const running = new Set<string>();

function every(name: string, ms: number, fn: () => Promise<void>) {
  const tick = async () => {
    if (running.has(name)) return;
    running.add(name);
    try {
      await fn();
    } catch (e) {
      logger.error({ err: e, job: name }, 'job failed');
    } finally {
      running.delete(name);
    }
  };
  timers.push(setInterval(tick, ms));
  setTimeout(tick, 5_000);
}

export async function followUpReminders() {
  const soon = new Date(Date.now() + 15 * 60_000);
  const due = await prisma.followUp.findMany({
    where: { status: 'PENDING', reminderSentAt: null, dueAt: { lte: soon }, OR: [{ autoSend: false }, { sendError: { not: null } }] }, // self-sending ones need staff only when they failed
    include: { assignedTo: true, customer: { select: { name: true } }, enquiry: { select: { id: true, code: true, customer: { select: { name: true, phone: true } } } } },
    take: 100,
  });
  for (const f of due) {
    const who = f.enquiry?.customer?.name ?? f.customer?.name ?? 'customer';
    await notify(f.assignedToId, { type: 'FOLLOW_UP_DUE', title: `${f.type} follow-up due: ${who}`, body: f.sendError ? `Automatic message not sent: ${f.sendError}` : (f.notes ?? f.enquiry?.code), link: f.enquiryId ? `/enquiries/${f.enquiryId}` : '/follow-ups' });
    const to = normalizePhone(f.assignedTo.whatsapp || f.assignedTo.phone || '');
    if (to) await sendWhatsAppText(to, `Reminder: ${f.type.toLowerCase()} ${who} ${f.enquiry?.customer?.phone ?? ''} (${f.enquiry?.code ?? ''}) at ${f.dueAt.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}`);
    await prisma.followUp.update({ where: { id: f.id }, data: { reminderSentAt: new Date() } });
  }
}

export async function expireQuotations() {
  const r = await prisma.quotation.updateMany({ where: { status: { in: ['SENT', 'VIEWED'] }, validUntil: { lt: new Date() } }, data: { status: 'EXPIRED' } });
  if (r.count) logger.info({ count: r.count }, 'quotations expired');
}

export async function slaBreaches() {
  const { firstResponseSlaMinutes } = await getSetting('sales');
  const cutoff = new Date(Date.now() - firstResponseSlaMinutes * 60_000);
  const late = await prisma.enquiry.findMany({
    where: { status: 'NEW', firstResponseAt: null, isStub: false, deletedAt: null, createdAt: { lt: cutoff, gte: new Date(Date.now() - 2 * 86_400_000) }, activities: { none: { type: 'SLA_BREACH' } } },
    select: { id: true, code: true, assignedToId: true, customerId: true },
    take: 50,
  });
  if (!late.length) return;
  const managers = await prisma.user.findMany({ where: { isActive: true, role: { key: 'SALES_MANAGER' } }, select: { id: true } });
  for (const e of late) {
    await logActivity({ type: 'SLA_BREACH', title: `No response within ${firstResponseSlaMinutes} minutes`, enquiryId: e.id, customerId: e.customerId });
    const targets = new Set([...(e.assignedToId ? [e.assignedToId] : []), ...managers.map((m) => m.id)]);
    for (const uid of targets) await notify(uid, { type: 'SLA_BREACH', title: `${e.code} waiting > ${firstResponseSlaMinutes} min`, link: `/enquiries/${e.id}` });
  }
}

/** Trips whose end date has passed are completed and get a feedback request. */
export async function completeTrips() {
  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const done = await prisma.booking.findMany({ where: { status: 'ON_TRIP', endDate: { lt: yesterday } }, select: { id: true, customerId: true }, take: 50 });
  for (const b of done) {
    await prisma.booking.update({ where: { id: b.id }, data: { status: 'COMPLETED' } });
    await logActivity({ type: 'BOOKING_STATUS', title: 'Trip auto-completed after end date', bookingId: b.id, customerId: b.customerId });
    await requestReview(b.id).catch((e) => logger.warn({ err: e }, 'review request failed'));
  }
}

export function startJobs() {
  every('followUpReminders', 60_000, followUpReminders);
  every('expireQuotations', 10 * 60_000, expireQuotations);
  every('slaBreaches', 5 * 60_000, slaBreaches);
  every('completeTrips', 60 * 60_000, completeTrips);
  every('retryWebhooks', 5 * 60_000, retryFailedWebhooks);
  every('pollEmailInboxes', 15_000, pollEmailInboxes);
  every('pollMetaInboxes', 30_000, pollMetaInboxes);
  every('reviewHiddenChats', 60_000, async () => void (await reviewHiddenChats()));
  every('repairWhatsAppMessages', 6 * 3_600_000, async () => void (await repairWhatsAppMessages()));
  every('keepWhatsAppMedia', 60_000, async () => void (await keepWhatsAppMedia()));
  every('cleanPreviewCache', 6 * 3_600_000, () => cleanPreviewCache());
  // Built-in automations: persistent queue + scanners (all idempotent, multi-instance safe).
  every('processScheduledActions', 30_000, async () => void (await processScheduledActions(25)));
  every('scanQuotationExpiry', 15 * 60_000, scanQuotationExpiry);
  every('scanUntouchedEscalations', 15 * 60_000, scanUntouchedEscalations);
  every('scheduleDailyScans', 5 * 60_000, async () => void (await scheduleDailyScans()));
  logger.info('background jobs started');
}

export function stopJobs() {
  timers.forEach(clearInterval);
}
