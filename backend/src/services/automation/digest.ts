/**
 * Phase 4 – morning / evening digest for owners and managers (email, optionally WhatsApp).
 * Recipients: Settings → Automations → Digest (user ids); default all active admins.
 * WhatsApp to staff is freeform text, so it only reaches a number that wrote to the business
 * in the last 24 hours – the result says so honestly when Meta refuses it.
 */
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';
import { num } from '../../lib/money';
import { env } from '../../config/env';
import { sendEmail } from '../../integrations/email';
import { sendWhatsAppText } from '../../integrations/whatsapp';
import { normalizePhone } from '../../lib/phone';
import { registerDailyScan } from './daily';
import { usersWithRoles } from './staff';
import { IST, addDaysToKey, dateKey, zonedToUtc } from './time';

export type DigestKind = 'morning' | 'evening';
const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

export async function buildDigest(kind: DigestKind, now = new Date()) {
  const a = await getSetting('automation');
  const company = await getSetting('company');
  const tz = a.officeHours.timezone || IST;
  const today = dateKey(now, tz);
  const dayStart = zonedToUtc(today, '00:00', tz);
  const dayEnd = zonedToUtc(addDaysToKey(today, 1), '00:00', tz);
  const dbDay = (k: string) => new Date(`${k}T00:00:00.000Z`);
  const lines: string[] = [];
  let stats: Record<string, number | string>;

  if (kind === 'morning') {
    const [dueToday, overdue, newLeads, hotUntouched, startingToday, startingTomorrow, dueSoon, approvals, failed] = await Promise.all([
      prisma.followUp.count({ where: { status: 'PENDING', dueAt: { gte: dayStart, lt: dayEnd } } }),
      prisma.followUp.count({ where: { status: 'PENDING', dueAt: { lt: dayStart } } }),
      prisma.enquiry.count({ where: { deletedAt: null, isStub: false, createdAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
      prisma.enquiry.count({ where: { deletedAt: null, leadTier: 'HOT', status: { in: ['NEW', 'CONTACTED', 'REQUIREMENT_GATHERED', 'QUOTE_SENT', 'NEGOTIATION'] }, lastActivityAt: { lt: new Date(now.getTime() - 86_400_000) } } }),
      prisma.booking.findMany({ where: { deletedAt: null, status: { in: ['CONFIRMED', 'VOUCHERED', 'ON_TRIP'] }, startDate: dbDay(today) }, select: { code: true, title: true } }),
      prisma.booking.findMany({ where: { deletedAt: null, status: { in: ['CONFIRMED', 'VOUCHERED'] }, startDate: dbDay(addDaysToKey(today, 1)) }, select: { code: true, title: true } }),
      prisma.booking.aggregate({ where: { deletedAt: null, status: { in: ['CONFIRMED', 'VOUCHERED', 'ON_TRIP'] }, balanceAmount: { gt: 0 }, OR: [{ balanceDueDate: { lte: dbDay(addDaysToKey(today, 7)) } }, { balanceDueDate: null, startDate: { lte: dbDay(addDaysToKey(today, 22)) } }] }, _sum: { balanceAmount: true }, _count: { _all: true } }),
      prisma.automationApproval.count({ where: { status: 'PENDING' } }),
      prisma.automationRun.count({ where: { status: 'FAILED', createdAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
    ]);
    stats = { dueToday, overdue, newLeads, hotUntouched, startingToday: startingToday.length, startingTomorrow: startingTomorrow.length, balanceDueCount: dueSoon._count._all, balanceDue: num(dueSoon._sum.balanceAmount), approvals, failed };
    lines.push(
      `Good morning! ${company.shortName} – ${today}`,
      '',
      `• Follow-ups due today: ${dueToday}${overdue ? ` (+${overdue} overdue)` : ''}`,
      `• New enquiries (last 24 h): ${newLeads}`,
      `• HOT leads untouched for 24 h: ${hotUntouched}`,
      `• Trips starting today: ${startingToday.length}${startingToday.length ? ` – ${startingToday.map((b) => b.code).join(', ')}` : ''}`,
      `• Trips starting tomorrow: ${startingTomorrow.length}${startingTomorrow.length ? ` – ${startingTomorrow.map((b) => b.code).join(', ')}` : ''}`,
      `• Balance due this week: ${dueSoon._count._all} booking(s), ${rupees(num(dueSoon._sum.balanceAmount))}`,
      `• Waiting for approval: ${approvals}`,
      ...(failed ? [`• Automation failures (24 h): ${failed} – check Settings → Automations → Logs`] : []),
    );
  } else {
    const [enquiries, quotesSent, bookings, payments, done, overdue, autoSent, failed] = await Promise.all([
      prisma.enquiry.count({ where: { deletedAt: null, isStub: false, createdAt: { gte: dayStart, lt: dayEnd } } }),
      prisma.quotation.count({ where: { deletedAt: null, sentAt: { gte: dayStart, lt: dayEnd } } }),
      prisma.booking.aggregate({ where: { deletedAt: null, createdAt: { gte: dayStart, lt: dayEnd } }, _count: { _all: true }, _sum: { totalAmount: true } }),
      prisma.payment.aggregate({ where: { isVoid: false, paidAt: { gte: dayStart, lt: dayEnd } }, _sum: { amount: true }, _count: { _all: true } }),
      prisma.followUp.count({ where: { status: 'COMPLETED', completedAt: { gte: dayStart, lt: dayEnd } } }),
      prisma.followUp.count({ where: { status: 'PENDING', dueAt: { lt: now } } }),
      prisma.message.count({ where: { direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] }, createdAt: { gte: dayStart, lt: dayEnd }, meta: { path: ['automation'], equals: true } } }),
      prisma.automationRun.count({ where: { status: 'FAILED', createdAt: { gte: dayStart, lt: dayEnd } } }),
    ]);
    stats = { enquiries, quotesSent, bookings: bookings._count._all, bookingValue: num(bookings._sum.totalAmount), payments: num(payments._sum.amount), paymentCount: payments._count._all, followUpsDone: done, overdue, autoSent, failed };
    lines.push(
      `Today at ${company.shortName} – ${today}`,
      '',
      `• Enquiries received: ${enquiries}`,
      `• Quotations sent: ${quotesSent}`,
      `• Bookings: ${bookings._count._all} (${rupees(num(bookings._sum.totalAmount))})`,
      `• Payments collected: ${rupees(num(payments._sum.amount))} (${payments._count._all})`,
      `• Follow-ups done: ${done} · still overdue: ${overdue}`,
      `• Automatic messages sent: ${autoSent}${failed ? ` · failures: ${failed}` : ''}`,
    );
  }
  lines.push('', `Open the CRM: ${env.APP_URL}/dashboard`);
  return { kind, date: today, subject: `${company.shortName} ${kind === 'morning' ? 'morning' : 'evening'} digest – ${today}`, text: lines.join('\n'), stats };
}

export async function digestRecipients() {
  const a = await getSetting('automation');
  if (a.digest.recipients.length) return prisma.user.findMany({ where: { id: { in: a.digest.recipients }, isActive: true, deletedAt: null }, select: { id: true, name: true, email: true, phone: true } });
  const admins = await usersWithRoles(['ADMIN', 'SUPER_ADMIN']);
  return prisma.user.findMany({ where: { id: { in: admins.map((u) => u.id) } }, select: { id: true, name: true, email: true, phone: true } });
}

export async function sendDigest(kind: DigestKind, opts: { dryRun?: boolean; now?: Date } = {}) {
  const a = await getSetting('automation');
  const d = await buildDigest(kind, opts.now);
  const users = await digestRecipients();
  const results: { userId: string; name: string; channel: string; sent: boolean; reason?: string }[] = [];
  for (const u of users) {
    for (const ch of a.digest.channels) {
      if (opts.dryRun || a.dryRun) {
        results.push({ userId: u.id, name: u.name, channel: ch, sent: false, reason: 'dry run' });
        continue;
      }
      if (ch === 'EMAIL') {
        const r = await sendEmail({ to: u.email, subject: d.subject, text: d.text });
        results.push({ userId: u.id, name: u.name, channel: ch, sent: r.sent, reason: r.sent ? undefined : r.reason });
      } else {
        const phone = normalizePhone(u.phone ?? undefined);
        if (!phone) {
          results.push({ userId: u.id, name: u.name, channel: ch, sent: false, reason: 'No mobile number on the user' });
          continue;
        }
        const r = await sendWhatsAppText(phone, d.text);
        results.push({ userId: u.id, name: u.name, channel: ch, sent: r.sent, reason: r.sent ? undefined : r.reason });
      }
    }
  }
  return { ...d, recipients: users.length, results, sent: results.filter((r) => r.sent).length };
}

registerDailyScan({
  name: 'digest_morning',
  time: async () => {
    const a = await getSetting('automation');
    return a.digest.morningEnabled ? a.digest.morningTime : null;
  },
  graceMinutes: 120,
  run: async () => {
    const r = await sendDigest('morning');
    return `sent ${r.sent}/${r.results.length}`;
  },
});
registerDailyScan({
  name: 'digest_evening',
  time: async () => {
    const a = await getSetting('automation');
    return a.digest.eveningEnabled ? a.digest.eveningTime : null;
  },
  graceMinutes: 120,
  run: async () => {
    const r = await sendDigest('evening');
    return `sent ${r.sent}/${r.results.length}`;
  },
});
