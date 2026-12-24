/**
 * Phase 3 – operations: checklist on confirmation, supplier requests, pre-trip T-7 / T-3 /
 * T-1 messages, mid-trip check-in (+ urgent alert on a negative reply) and the weather /
 * route broadcast. Trip logistics are TRANSACTIONAL messages (sent even after a marketing
 * opt-out) but still respect the 24-hour window, quiet hours and rate limits.
 */
import crypto from 'crypto';
import type { AutomationApproval, Prisma, ServiceType } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { getSetting } from '../../../lib/settings';
import { renderTemplate } from '../../messaging.service';
import { sendEmail } from '../../../integrations/email';
import { sendWhatsAppText } from '../../../integrations/whatsapp';
import { voucherPdf } from '../../../pdf/documents';
import { badRequest } from '../../../lib/http';
import { nextOfficeOpen } from '../conditions';
import { buildVars, loadRefs } from '../context';
import { DeferError } from '../guardrails';
import { enqueueScheduledAction } from '../queue';
import { registerAction, registerJob, registerSystemHandler, registerWorkflow } from '../registry';
import { processEvent } from '../rulesEngine';
import { refsOf, resolveChannels, sendForCtx } from '../actions';
import { registerDailyScan } from '../daily';
import { registerApprovalHandler } from '../approvals';
import { kickWorker } from '../worker';
import { automationActivity, createTask, fallbackAssignee, managerIds, notifyUsers, usersWithRoles } from '../staff';
import { addDaysToKey, dateKey, dbDateKey, zonedParts, zonedToUtc } from '../time';
import type { ActionOutcome, ExecCtx, JobOutcome } from '../types';

const LIVE = ['CONFIRMED', 'VOUCHERED', 'ON_TRIP'] as const;
const label = (t: string) => t.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

// ───────────── checklist ─────────────

const CHAR_DHAM = /char\s*dham|chardham|do\s*dham|kedarnath|badrinath|yamunotri|gangotri|hemkund/i;
const HELI = /heli(copter)?/i;

/** Services a trip needs, from its destination and what was sold. Pure, for testing. */
export function checklistFor(trip: { title: string; destinationSlug?: string | null; isInternational: boolean; soldTypes: string[]; soldText: string }) {
  const need: { type: ServiceType; description: string }[] = [
    { type: 'HOTEL', description: 'Hotel bookings for every night of the itinerary' },
    { type: 'TRANSPORT', description: 'Vehicle + driver for the trip (share driver details by T-1)' },
  ];
  const text = `${trip.title} ${trip.destinationSlug ?? ''} ${trip.soldText}`;
  if (CHAR_DHAM.test(text)) {
    need.push({ type: 'PERMIT', description: 'Char Dham yatra registration (registrationandtouristcare.uk.gov.in) for every traveller' });
    need.push({ type: 'DARSHAN_PASS', description: 'Darshan / VIP darshan passes' });
    if (HELI.test(text) || trip.soldTypes.includes('HELICOPTER')) need.push({ type: 'HELICOPTER', description: 'Helicopter tickets (IRCTC heli-yatra) – match ID proofs exactly' });
  }
  if (trip.isInternational) {
    need.push({ type: 'FLIGHT', description: 'Flight tickets' });
    need.push({ type: 'OTHER', description: 'Visa / entry permit for every traveller' });
    need.push({ type: 'INSURANCE', description: 'Travel insurance' });
  }
  return need.filter((n) => !trip.soldTypes.includes(n.type) || (n.type === 'OTHER' && !/visa/i.test(trip.soldText)));
}

registerAction('CREATE_CHECKLIST', async (_p, ctx) => {
  if (!ctx.bookingId) return { status: 'SKIPPED', summary: 'No booking' };
  const b = await prisma.booking.findUnique({ where: { id: ctx.bookingId }, include: { services: true, package: { include: { destination: { select: { slug: true } } } }, quotation: { include: { items: true } } } });
  if (!b) return { status: 'SKIPPED', summary: 'Booking not found' };
  if (b.checklistCreatedAt) return { status: 'SKIPPED', summary: 'Checklist already created' };
  const sold = [...b.services.map((s) => ({ type: s.type, description: s.description })), ...(b.quotation?.items ?? []).map((i) => ({ type: i.type, description: i.description }))];
  const missing = checklistFor({ title: b.title, destinationSlug: b.package?.destination.slug, isInternational: !!b.package?.isInternational || !!b.quotation?.isInternational, soldTypes: b.services.map((s) => s.type), soldText: sold.map((s) => s.description).join(' ') });
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: `Would add ${missing.length} checklist item(s): ${missing.map((m) => label(m.type)).join(', ') || 'none'}` };
  // claim: one checklist per booking even if two jobs race
  const claimed = await prisma.booking.updateMany({ where: { id: b.id, checklistCreatedAt: null }, data: { checklistCreatedAt: new Date() } });
  if (!claimed.count) return { status: 'SKIPPED', summary: 'Checklist already created' };
  if (missing.length) await prisma.bookingService.createMany({ data: missing.map((m) => ({ bookingId: b.id, type: m.type, description: `[Checklist] ${m.description}`, status: 'PENDING' as const })) });
  const a = await getSetting('automation');
  const assignee = await fallbackAssignee([b.opsUserId, ...(await usersWithRoles(['OPERATIONS'])).map((u) => u.id), b.consultantId]);
  const open = b.services.filter((s) => s.status !== 'CONFIRMED' && s.status !== 'CANCELLED').length + missing.length;
  if (assignee && open)
    await createTask({ assignedToId: assignee, title: `Confirm ${open} service(s) for ${b.code} – ${b.title}`, notes: [...missing.map((m) => `• ${m.description}`), ...b.services.filter((s) => s.status === 'PENDING').map((s) => `• ${label(s.type)}: ${s.description}`)].join('\n'), dueAt: nextOfficeOpen(new Date(Date.now() + 2 * 3_600_000), a.officeHours), type: 'CALL', bookingId: b.id, customerId: b.customerId });
  await automationActivity({ title: `Operations checklist created (${missing.length} new item${missing.length === 1 ? '' : 's'})`, bookingId: b.id, customerId: b.customerId });
  return { status: 'DONE', summary: `Checklist: ${missing.length} item(s) added, ${open} to confirm` };
});

// ───────────── supplier request ─────────────

export async function supplierRequest(serviceId: string, opts: { dryRun: boolean; note?: string; userId?: string | null }): Promise<ActionOutcome> {
  const s = await prisma.bookingService.findUnique({ where: { id: serviceId }, include: { supplier: true, booking: { include: { customer: true, consultant: { select: { name: true } } } } } });
  if (!s) return { status: 'SKIPPED', summary: 'Service not found' };
  if (!s.supplier) return { status: 'SKIPPED', summary: 'No supplier on this service' };
  if (s.status === 'CONFIRMED' || s.status === 'CANCELLED') return { status: 'SKIPPED', summary: `Service is already ${s.status.toLowerCase()}` };
  if (['CANCELLED', 'REFUNDED'].includes(s.booking.status)) return { status: 'SKIPPED', summary: 'Booking is cancelled' };
  const company = await getSetting('company');
  const tpl = await prisma.messageTemplate.findUnique({ where: { key: 'supplier_request' } });
  const day = (d: Date | null) => (d ? d.toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }) : 'as per itinerary');
  const vars = {
    supplierName: s.supplier.contactPerson || s.supplier.name,
    bookingCode: s.booking.code,
    customerName: s.booking.customer.name,
    paxCount: String(s.booking.paxCount),
    serviceType: label(s.type),
    serviceDescription: s.description,
    serviceDate: day(s.serviceDate ?? s.booking.startDate),
    serviceEndDate: s.endDate ? ` to ${day(s.endDate)}` : '',
    location: s.location || '-',
    consultantName: s.booking.consultant?.name ?? `${company.shortName} team`,
    companyName: company.shortName,
    companyPhone: company.tollFree,
  };
  const body = renderTemplate(tpl?.body ?? 'Booking request {{bookingCode}}: {{serviceType}} – {{serviceDescription}} on {{serviceDate}} for {{customerName}} ({{paxCount}} pax). Please confirm.', vars) + (opts.note ? `\n\nNote: ${opts.note}` : '');
  const subject = renderTemplate(tpl?.subject ?? 'Booking request {{bookingCode}}', vars);
  const via = s.supplier.email ? 'EMAIL' : s.supplier.phone ? 'WHATSAPP' : null;
  if (!via) return { status: 'SKIPPED', summary: `${s.supplier.name} has no email or phone` };
  if (opts.dryRun) return { status: 'DRY_RUN', summary: `Dry run: would send the booking request to ${s.supplier.name} by ${via === 'EMAIL' ? 'email' : 'WhatsApp'}` };
  const r = via === 'EMAIL' ? await sendEmail({ to: s.supplier.email!, subject, text: body }) : await sendWhatsAppText(s.supplier.phone!, body);
  if (!r.sent) {
    const assignee = await fallbackAssignee([s.booking.opsUserId, s.booking.consultantId]);
    if (assignee) await createTask({ assignedToId: assignee, title: `Send booking request to ${s.supplier.name} (${s.booking.code})`, notes: `Automatic request failed: ${r.reason}\nSend it yourself: ${r.fallbackUrl}`, dueAt: new Date(Date.now() + 30 * 60_000), type: via === 'EMAIL' ? 'EMAIL' : 'WHATSAPP', bookingId: s.bookingId, customerId: s.booking.customerId });
    return { status: 'NOT_SENT', summary: `Supplier request to ${s.supplier.name} not sent – ${r.reason} · manual task created`, details: { fallbackUrl: r.fallbackUrl } };
  }
  await prisma.bookingService.update({ where: { id: s.id }, data: { status: s.status === 'PENDING' ? 'REQUESTED' : s.status, supplierRequestedAt: new Date() } });
  await automationActivity({ title: `Booking request sent to ${s.supplier.name} (${label(s.type)}) by ${via === 'EMAIL' ? 'email' : 'WhatsApp'}`, bookingId: s.bookingId, customerId: s.booking.customerId, meta: { serviceId: s.id, by: opts.userId ?? 'automation' } });
  return { status: 'DONE', summary: `Request sent to ${s.supplier.name} by ${via === 'EMAIL' ? 'email' : 'WhatsApp'}` };
}

registerAction('SEND_SUPPLIER_REQUEST', async (p, ctx) => (ctx.serviceId ? supplierRequest(ctx.serviceId, { dryRun: ctx.dryRun, note: typeof ctx.facts.approverNote === 'string' ? ctx.facts.approverNote : undefined }) : { status: 'SKIPPED', summary: 'No service on the event' }));

// ───────────── pre-trip & mid-trip ─────────────

const PACKING: [RegExp, string][] = [
  [CHAR_DHAM, 'woollens & thermal wear, raincoat, trekking shoes, torch, personal medicines, medical fitness certificate for seniors, original ID of every yatri'],
  [/kashmir|ladakh|leh|manali|shimla|spiti|auli|gulmarg|sikkim|darjeeling/i, 'heavy woollens, gloves, cap, moisturiser, sunglasses, personal medicines, original ID'],
  [/goa|kerala|andaman|maldives|bali|thailand|beach/i, 'light cotton clothes, sunscreen, hat, swimwear, personal medicines, original ID / passport'],
];
const packingList = (text: string) => PACKING.find(([re]) => re.test(text))?.[1] ?? 'comfortable clothes, personal medicines, phone charger, original photo ID of every traveller';

async function driverMissingAlert(ctx: ExecCtx, code: string, bookingId: string, final: boolean) {
  const l = await loadRefs(refsOf(ctx));
  const ids = [l.booking?.opsUserId, ...(l.booking?.opsUserId ? [] : (await usersWithRoles(['OPERATIONS'])).map((u) => u.id)), ...(final ? await managerIds() : [])];
  await notifyUsers(ids, { type: final ? 'URGENT' : 'OPS_ALERT', title: `${final ? 'URGENT: ' : ''}Driver details missing for ${code} – trip starts tomorrow`, body: 'Add driver name, phone and vehicle on the transport service so the T-1 message can go out.', link: `/bookings/${bookingId}` });
}

registerWorkflow('tripMessage', async (_p, ctx) => {
  const stage = String(ctx.facts.stage);
  const a = await getSetting('automation');
  const flag = stage === 'midtrip' ? true : a.preTrip[stage as 't7' | 't3' | 't1'];
  if (!a.preTrip.enabled || !flag) return { status: 'SKIPPED', summary: `Pre-trip ${stage} message is off in settings` };
  const l = await loadRefs(refsOf(ctx));
  const b = l.booking;
  if (!b || !LIVE.includes(b.status as (typeof LIVE)[number])) return { status: 'SKIPPED', summary: `Booking is ${b?.status.toLowerCase() ?? 'missing'}` };
  const channels = resolveChannels(['WHATSAPP', 'EMAIL'], ctx.facts.originChannel);
  if (stage === 't7') {
    return sendForCtx(ctx, { template: 'pretrip_t7', channels, category: 'TRANSACTIONAL', extraVars: { packingList: packingList(`${b.title} ${b.package?.destination?.name ?? ''}`) } }, l);
  }
  if (stage === 't3') {
    const vouchered = b.services.some((s) => s.voucherNo);
    if (!vouchered && !ctx.dryRun) await notifyUsers([b.opsUserId, b.consultantId], { type: 'OPS_ALERT', title: `Vouchers not issued for ${b.code} – trip in 3 days`, link: `/bookings/${b.id}` });
    return sendForCtx(ctx, { template: 'pretrip_t3', channels, category: 'TRANSACTIONAL', pdf: vouchered ? () => voucherPdf(b.id) : undefined }, l);
  }
  if (stage === 't1') {
    const t = b.services.find((s) => s.type === 'TRANSPORT' && s.status !== 'CANCELLED' && s.driverName && s.driverPhone);
    if (!t) {
      if (ctx.dryRun) return { status: 'DRY_RUN', summary: 'Dry run: driver details missing – operations would be alerted and the message held until 18:00' };
      const now = new Date();
      const p = zonedParts(now, a.officeHours.timezone);
      const cutoff = zonedToUtc(p.dateKey, '18:00', a.officeHours.timezone);
      const firstTry = !(ctx.facts.driverAlerted === true);
      if (now < cutoff) {
        if (firstTry) {
          await driverMissingAlert(ctx, b.code, b.id, false);
          ctx.facts.driverAlerted = true;
          if (ctx.scheduledActionId) {
            const sa = await prisma.scheduledAction.findUnique({ where: { id: ctx.scheduledActionId }, select: { payload: true } });
            const pl = (sa?.payload ?? {}) as { ctx?: { facts?: Record<string, unknown> } };
            if (pl.ctx) pl.ctx.facts = { ...(pl.ctx.facts ?? {}), driverAlerted: true };
            await prisma.scheduledAction.update({ where: { id: ctx.scheduledActionId }, data: { payload: pl as Prisma.InputJsonValue } });
          }
        }
        throw new DeferError(new Date(Math.min(now.getTime() + 60 * 60_000, cutoff.getTime())), 'DRIVER_DETAILS_MISSING');
      }
      await driverMissingAlert(ctx, b.code, b.id, true);
      return { status: 'SKIPPED', summary: 'Driver details still missing at 18:00 – operations and managers alerted' };
    }
    return sendForCtx(ctx, { template: 'pretrip_t1', channels, category: 'TRANSACTIONAL' }, l);
  }
  if (stage === 'midtrip') return sendForCtx(ctx, { template: 'midtrip_checkin', channels: resolveChannels(['WHATSAPP'], ctx.facts.originChannel), category: 'TRANSACTIONAL' }, l);
  return { status: 'SKIPPED', summary: `Unknown trip stage ${stage}` };
});

export async function scanPreTrip(now = new Date()) {
  const a = await getSetting('automation');
  if (!a.preTrip.enabled) return 'pre-trip messages off';
  const today = dateKey(now, a.officeHours.timezone);
  const at = (days: number) => new Date(`${addDaysToKey(today, days)}T00:00:00.000Z`);
  const stages: { stage: string; where: Prisma.BookingWhereInput }[] = [
    { stage: 't7', where: { startDate: at(7) } },
    { stage: 't3', where: { startDate: at(3) } },
    { stage: 't1', where: { startDate: at(1) } },
    { stage: 'midtrip', where: { startDate: at(-(Math.max(1, a.preTrip.midTripDay) - 1)), endDate: { gte: at(0) } } },
  ];
  let n = 0;
  for (const s of stages) {
    const rows = await prisma.booking.findMany({ where: { ...s.where, deletedAt: null, status: { in: [...LIVE] } }, select: { id: true, customerId: true, enquiryId: true, startDate: true }, take: 500 });
    for (const b of rows) {
      await processEvent('SCHEDULED_DAILY', { entityType: 'Booking', entityId: b.id, bookingId: b.id, customerId: b.customerId, enquiryId: b.enquiryId, dedupeKey: `${b.id}:${s.stage}:${dbDateKey(b.startDate)}`, facts: { scan: 'pretrip', stage: s.stage } });
      n++;
    }
  }
  return `${n} booking(s) checked`;
}
registerDailyScan({ name: 'pretrip', time: '10:00', run: () => scanPreTrip() });

// mid-trip replies: a negative answer within 3 days of the check-in raises an urgent alert
const NEGATIVE = /\b(problem|issue|dikkat|pareshan|pareshani|bekar|bakwas|ganda|gandi|dirty|worst|bad|not\s*good|accha\s*nahi|achha\s*nahi|acha\s*nahi|theek\s*nahi|thik\s*nahi|nahi\s*mila|nahi\s*aaya|nahi\s*chal|late|delay|cancel|refund|complain|complaint|rude|stuck|emergency|accident|sick|bimar|unsafe)\b/i;
const NEGATED = /\b(no|koi|kuch\s*bhi)\s+(problem|issue|dikkat|pareshani|complaint)(\s*(nahi|nhi|nahin))?\b/gi;
const POSITIVE = /\b(theek|thik|badhiya|smooth|accha|achha|acha|good|great|perfect|mast|awesome|excellent|enjoy|enjoying|maza|maja|fine|ok|okay)\b|👍|🙏|😊|❤️/i;
/** Mid-trip reply sentiment (Hinglish + English keywords). "koi problem nahi" is positive. */
export function classifyTripReply(text: string): 'negative' | 'positive' | 'neutral' {
  const t = text.trim();
  if (!t) return 'neutral';
  const withoutNegated = t.replace(NEGATED, ' ');
  if (NEGATIVE.test(withoutNegated) || /👎|😡|😠|😞|😢/.test(t)) return 'negative';
  if (POSITIVE.test(t) || withoutNegated !== t) return 'positive';
  return 'neutral';
}

registerSystemHandler('MESSAGE_RECEIVED', async (ctx, facts) => {
  if (!ctx.customerId || typeof ctx.facts?.rawText !== 'string') return;
  const today = new Date(`${dateKey(new Date())}T00:00:00.000Z`);
  const trip = await prisma.booking.findFirst({ where: { customerId: ctx.customerId, deletedAt: null, status: { in: [...LIVE] }, startDate: { lte: today }, endDate: { gte: new Date(today.getTime() - 86_400_000) } }, select: { id: true } });
  if (!trip) return;
  const checkIn = await prisma.message.findFirst({ where: { direction: 'OUTBOUND', conversation: { customerId: ctx.customerId }, createdAt: { gte: new Date(Date.now() - 3 * 86_400_000) }, meta: { path: ['rule'], equals: 'ops.midtrip_checkin' } }, select: { id: true } });
  if (!checkIn) return;
  facts.midtripReply = true;
  facts.sentiment = classifyTripReply(ctx.facts.rawText);
  ctx.bookingId = trip.id;
});

// ───────────── broadcast (weather / route / strike alerts) ─────────────

export const broadcastFilter = (f: { bookingIds?: string[]; destinationId?: string; packageId?: string; startFrom?: string; startTo?: string; onTripOnly?: boolean }): Prisma.BookingWhereInput => ({
  deletedAt: null,
  status: { in: f.onTripOnly ? ['ON_TRIP'] : [...LIVE] },
  ...(f.bookingIds?.length ? { id: { in: f.bookingIds } } : {}),
  ...(f.packageId ? { packageId: f.packageId } : {}),
  ...(f.destinationId ? { package: { destinationId: f.destinationId } } : {}),
  ...(f.startFrom || f.startTo ? { AND: [...(f.startFrom ? [{ endDate: { gte: new Date(`${f.startFrom}T00:00:00.000Z`) } }] : []), ...(f.startTo ? [{ startDate: { lte: new Date(`${f.startTo}T00:00:00.000Z`) } }] : [])] } : {}),
});

/** Preview (no side effects) or queue a broadcast to every matching live booking. */
export async function broadcast(input: { filter: Parameters<typeof broadcastFilter>[0]; message: string; channels: ('WHATSAPP' | 'EMAIL')[]; urgent: boolean; preview: boolean; userId: string }) {
  if (/\{\{\s*\w+\s*\}\}/.test(input.message)) throw badRequest('Replace the {{placeholders}} in the alert text');
  const rows = await prisma.booking.findMany({ where: broadcastFilter(input.filter), include: { customer: { select: { id: true, name: true, phone: true, whatsapp: true, email: true, optOutAt: true } } }, orderBy: { startDate: 'asc' }, take: 1000 });
  const sample = rows[0] ? renderTemplate((await prisma.messageTemplate.findUnique({ where: { key: 'weather_route_alert' } }))?.body ?? '{{alertMessage}}', await buildVars(await loadRefs({ bookingId: rows[0].id, customerId: rows[0].customerId }), { alertMessage: input.message })) : null;
  const recipients = rows.map((b) => ({ bookingId: b.id, code: b.code, title: b.title, startDate: b.startDate, customer: b.customer.name, reachableBy: [...(b.customer.phone || b.customer.whatsapp ? ['WHATSAPP'] : []), ...(b.customer.email ? ['EMAIL'] : [])] }));
  if (input.preview) return { preview: true, count: rows.length, sample, recipients };
  if (!rows.length) throw badRequest('No live bookings match this filter');
  const id = crypto.randomBytes(6).toString('hex');
  let queued = 0;
  for (const b of rows) {
    const { created } = await enqueueScheduledAction({ key: `broadcast:${id}:${b.id}`, actionType: 'BROADCAST', entityType: 'Booking', entityId: b.id, payload: { trigger: 'MANUAL_BROADCAST', broadcastId: id, message: input.message, channels: input.channels, urgent: input.urgent, byUserId: input.userId, customerId: b.customerId } });
    if (created) queued++;
  }
  kickWorker();
  return { preview: false, broadcastId: id, queued, sample, recipients };
}

registerJob('BROADCAST', async (sa, { dryRun }): Promise<JobOutcome> => {
  const p = sa.payload as { broadcastId: string; message: string; channels: ('WHATSAPP' | 'EMAIL')[]; urgent: boolean; customerId: string };
  const ctx: ExecCtx = { entityType: 'Booking', entityId: sa.entityId, bookingId: sa.entityId, customerId: p.customerId, trigger: 'MANUAL_BROADCAST', rule: null, dryRun, scheduledActionId: sa.id, idempotencyKey: sa.idempotencyKey, facts: {} };
  const out = await sendForCtx(ctx, { template: 'weather_route_alert', channels: p.channels, category: 'TRANSACTIONAL', urgent: p.urgent, extraVars: { alertMessage: p.message } });
  return { status: out.status === 'DONE' ? 'SUCCESS' : out.status === 'DRY_RUN' ? 'DRY_RUN' : 'SKIPPED', summary: `Broadcast ${p.broadcastId}: ${out.summary}`, details: out.details, trigger: 'MANUAL_BROADCAST' };
});

// ───────────── approvals for rule actions (supplier request, invoice, outbound message) ─────────────

/** Approving a rule that waited for approval re-runs it once, marked approved. */
export async function approveRuleJob(ap: AutomationApproval, reviewerId: string, edits?: Record<string, unknown>) {
  const p = ap.payload as { ruleId?: string; trigger?: string; ctx?: Record<string, unknown> & { facts?: Record<string, unknown> }; scheduledKey?: string };
  if (!p.ruleId || !p.ctx) return { summary: 'Approved' };
  const note = typeof edits?.note === 'string' ? edits.note.slice(0, 500) : undefined;
  const { created, action } = await enqueueScheduledAction({
    key: `approved:${p.scheduledKey ?? ap.id}`,
    actionType: 'RULE',
    entityType: ap.entityType,
    entityId: ap.entityId,
    ruleId: p.ruleId,
    payload: { trigger: p.trigger, ctx: { ...p.ctx, actorUserId: reviewerId, facts: { ...(p.ctx.facts ?? {}), ...(note ? { approverNote: note } : {}) } }, approved: true },
  });
  if (!created || !action) return { summary: 'Approved (already queued)' };
  const { runActionNow } = await import('../worker');
  const after = await runActionNow(action.id);
  const run = await prisma.automationRun.findFirst({ where: { scheduledActionId: action.id }, orderBy: { createdAt: 'desc' } });
  return { summary: run?.summary ?? `Approved – job ${after?.status.toLowerCase() ?? 'queued'}`, result: { jobId: action.id, status: run?.status } };
}
registerApprovalHandler('SUPPLIER_REQUEST', approveRuleJob);
registerApprovalHandler('OUTBOUND_MESSAGE', approveRuleJob);

/** Booking → service → "Request supplier" button (same request, sent now by a person). */
export async function requestSupplierNow(serviceId: string, userId: string, note?: string) {
  const a = await getSetting('automation');
  return supplierRequest(serviceId, { dryRun: a.dryRun, note, userId });
}

