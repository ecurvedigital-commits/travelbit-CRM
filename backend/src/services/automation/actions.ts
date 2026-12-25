/**
 * Generic rule actions, usable from any rule (built-in or custom):
 * SEND_TEMPLATE, CREATE_FOLLOWUP, SET_PRIORITY, ASSIGN_USER, NOTIFY_STAFF,
 * SCHEDULE_ACTION, CANCEL_ACTIONS. Domain actions (AI_EXTRACT, ISSUE_INVOICE …) are
 * registered by the workflow modules.
 */
import type { Channel, FollowUpType, Priority } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';
import { renderTemplate } from '../messaging.service';
import { nextOfficeOpen } from './conditions';
import { buildVars, loadRefs, type Loaded } from './context';
import { deliverToCustomer, type DeliverResult } from './deliver';
import type { MessageCategory } from './guardrails';
import { cancelScheduledActions, enqueueScheduledAction } from './queue';
import { registerAction, registerJob } from './registry';
import { runAction, aggregateStatus } from './rulesEngine';
import { automationActivity, createTask, fallbackAssignee, managerIds, notifyUsers, usersWithRoles } from './staff';
import { formatIST } from './time';
import type { ActionDef, ActionOutcome, EventCtx, ExecCtx } from './types';

const CHANNELS: Channel[] = ['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER'];
const CHANNEL_LABEL: Record<string, string> = { WHATSAPP: 'WhatsApp', EMAIL: 'email', INSTAGRAM: 'Instagram', MESSENGER: 'Messenger' };

export const refsOf = (ctx: EventCtx) => ({
  customerId: ctx.customerId,
  enquiryId: ctx.enquiryId,
  quotationId: ctx.quotationId,
  bookingId: ctx.bookingId,
  paymentId: ctx.paymentId,
  refundId: ctx.refundId,
  reviewId: ctx.reviewId,
});

function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

/** Channel order for a message: ORIGIN = where the customer reached us, then WhatsApp, then email. */
export function resolveChannels(param: unknown, origin: unknown, allowed?: string[]): Channel[] {
  const list = Array.isArray(param) ? param.map(String) : typeof param === 'string' && param !== 'ORIGIN' && param !== 'AUTO' ? [param] : [String(origin || 'WHATSAPP'), 'WHATSAPP', 'EMAIL'];
  return [...new Set(list)].filter((c): c is Channel => CHANNELS.includes(c as Channel) && (!allowed || allowed.includes(c)));
}

export interface SendSpec {
  template?: string;
  text?: string;
  subject?: string;
  channels: Channel[];
  category: MessageCategory;
  urgent?: boolean;
  respectQuietHours?: boolean;
  reply?: boolean;
  extraVars?: Record<string, unknown>;
  pdf?: () => Promise<{ buffer: Buffer; filename: string }>;
}

/** Sends one message for a workflow and turns the delivery result into an action outcome. */
export async function sendForCtx(ctx: ExecCtx, spec: SendSpec, loaded?: Loaded): Promise<ActionOutcome & { result?: DeliverResult }> {
  const l = loaded ?? (await loadRefs(refsOf(ctx)));
  if (!l.customer) return { status: 'SKIPPED', summary: 'No customer to message' };
  const a = await getSetting('automation');
  const vars = await buildVars(l, { nextOpenTime: formatIST(nextOfficeOpen(new Date(), a.officeHours), { weekday: 'short', hour: '2-digit', minute: '2-digit' }), ...(spec.extraVars ?? {}) });
  const r = await deliverToCustomer({
    customerId: l.customer.id,
    templateKey: spec.template,
    text: spec.text,
    subject: spec.subject,
    channels: spec.channels,
    category: spec.category,
    urgent: spec.urgent,
    respectQuietHours: spec.respectQuietHours,
    reply: spec.reply,
    vars,
    pdf: spec.pdf,
    dryRun: ctx.dryRun,
    ruleKey: ctx.rule?.key ?? undefined,
    language: a.welcome.language,
    inboundHint: typeof ctx.facts.inboundChannel === 'string' && typeof ctx.facts.inboundAt === 'string' ? { channel: ctx.facts.inboundChannel as Channel, at: new Date(ctx.facts.inboundAt) } : null,
  });
  const what = spec.template ?? 'message';
  const via = r.channel ? CHANNEL_LABEL[r.channel] ?? r.channel : '';
  if (r.status === 'SENT') {
    await automationActivity({ title: `Auto-message sent: ${what} via ${via}`, enquiryId: l.enquiry?.id, bookingId: l.booking?.id, customerId: l.customer.id, meta: { template: what, channel: r.channel, rule: ctx.rule?.key } });
    return { status: 'DONE', summary: `Sent ${what} via ${via}`, details: r, result: r };
  }
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: r.status === 'DRY_RUN' ? `Dry run: would send ${what} via ${via}${r.wouldDeferUntil ? ` (after quiet hours, ${r.wouldDeferUntil})` : ''}` : `Dry run: ${what} would be skipped – ${r.reason}`, details: r, result: r };
  return { status: r.status === 'NOT_SENT' ? 'NOT_SENT' : 'SKIPPED', summary: `${what} not sent – ${r.reason}`, details: r, result: r };
}

// ───────────── SEND_TEMPLATE ─────────────
registerAction('SEND_TEMPLATE', async (p, ctx) => {
  const a = await getSetting('automation');
  if (typeof p.gate === 'string' && !getPath(a, p.gate)) return { status: 'SKIPPED', summary: `Off in settings (${p.gate})` };
  const l = await loadRefs(refsOf(ctx));
  if (p.unlessResponded && l.enquiry?.firstResponseAt) return { status: 'SKIPPED', summary: 'A consultant already responded' };
  if (Array.isArray(p.requireQuoteStatus) && (!l.quotation || l.quotation.deletedAt || !p.requireQuoteStatus.includes(l.quotation.status))) return { status: 'SKIPPED', summary: `Quotation is ${l.quotation?.status.toLowerCase() ?? 'missing'}` };
  if (Array.isArray(p.requireEnquiryStatus) && (!l.enquiry || !p.requireEnquiryStatus.includes(l.enquiry.status))) return { status: 'SKIPPED', summary: `Enquiry is ${l.enquiry?.status.toLowerCase() ?? 'missing'}` };
  if (p.unlessCustomerReplied && l.customer) {
    const since = ctx.scheduledActionId ? (await prisma.scheduledAction.findUnique({ where: { id: ctx.scheduledActionId }, select: { createdAt: true } }))?.createdAt : null;
    const replied = since && (await prisma.message.findFirst({ where: { direction: 'INBOUND', createdAt: { gt: since }, conversation: { customerId: l.customer.id } }, select: { id: true } }));
    if (replied) return { status: 'SKIPPED', summary: 'Customer replied in the meantime' };
  }
  const allowed = p.channelsFrom === 'welcome' ? a.welcome.channels : undefined;
  const channels = resolveChannels(p.channels ?? p.channel, ctx.facts.originChannel, allowed);
  if (!channels.length) return { status: 'SKIPPED', summary: 'No allowed channel for this customer' };
  const out = await sendForCtx(ctx, { template: p.template ? String(p.template) : undefined, text: p.text ? String(p.text) : undefined, channels, category: (p.category as MessageCategory) || 'SERVICE', urgent: !!p.urgent, respectQuietHours: p.respectQuietHours !== false, extraVars: ctx.facts }, l);
  if (p.onFailTask && (out.status === 'SKIPPED' || out.status === 'NOT_SENT') && l.enquiry && !ctx.dryRun) {
    const assignee = await fallbackAssignee([l.enquiry.assignedToId]);
    const fb = out.result?.fallbackUrl;
    await createTask({ assignedToId: assignee, title: `Reach out manually: ${String(p.template ?? 'message')} not sent`, notes: `${out.summary}${fb ? `\nSend it yourself: ${fb}` : ''}`, dueAt: new Date(Date.now() + 15 * 60_000), type: fb?.startsWith('mailto:') ? 'EMAIL' : 'WHATSAPP', enquiryId: l.enquiry.id, customerId: l.customer?.id });
    out.summary += ' · manual follow-up task created';
  }
  return out;
});

// ───────────── CREATE_FOLLOWUP ─────────────
registerAction('CREATE_FOLLOWUP', async (p, ctx) => {
  const a = await getSetting('automation');
  if (typeof p.gate === 'string' && !getPath(a, p.gate)) return { status: 'SKIPPED', summary: `Off in settings (${p.gate})` };
  const l = await loadRefs(refsOf(ctx));
  const vars = await buildVars(l, ctx.facts);
  const title = renderTemplate(String(p.title || 'Follow up'), vars);
  const due = p.due === 'NEXT_OFFICE_OPEN' ? nextOfficeOpen(new Date(), a.officeHours) : new Date(Date.now() + Number(p.dueInMinutes ?? 60) * 60_000);
  const to = String(p.assignTo || 'ASSIGNEE');
  let assignee: string | null;
  if (to === 'MANAGER') assignee = (await managerIds())[0] ?? null;
  else if (to === 'OPS') assignee = await fallbackAssignee([l.booking?.opsUserId, l.booking?.consultantId]);
  else assignee = await fallbackAssignee([l.enquiry?.assignedToId, l.booking?.consultantId]);
  if (!assignee) return { status: 'SKIPPED', summary: 'No active user to assign the task to' };
  const dup = await prisma.followUp.findFirst({ where: { status: 'PENDING', title, ...(l.enquiry ? { enquiryId: l.enquiry.id } : l.booking ? { bookingId: l.booking.id } : { customerId: l.customer?.id ?? '-' }) } });
  if (dup) return { status: 'SKIPPED', summary: `Task "${title}" already open` };
  await createTask({ assignedToId: assignee, title, notes: p.notes ? renderTemplate(String(p.notes), vars) : undefined, dueAt: due, type: (p.followUpType as FollowUpType) || 'CALL', enquiryId: l.enquiry?.id, bookingId: l.booking?.id, customerId: l.customer?.id });
  await notifyUsers([assignee], { type: 'FOLLOW_UP_DUE', title: `Task: ${title}`, body: `Due ${formatIST(due)}`, link: l.enquiry ? `/enquiries/${l.enquiry.id}` : l.booking ? `/bookings/${l.booking.id}` : '/follow-ups' });
  return { status: 'DONE', summary: `Task created: ${title} (due ${formatIST(due)})` };
});

// ───────────── SET_PRIORITY ─────────────
registerAction('SET_PRIORITY', async (p, ctx) => {
  if (!ctx.enquiryId) return { status: 'SKIPPED', summary: 'No enquiry' };
  const e = await prisma.enquiry.findUnique({ where: { id: ctx.enquiryId }, select: { priority: true } });
  const priority = String(p.priority) as Priority;
  if (!e || !['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(priority)) return { status: 'SKIPPED', summary: 'Invalid priority' };
  if (e.priority === 'URGENT' || e.priority === priority) return { status: 'SKIPPED', summary: `Priority stays ${e.priority}` };
  await prisma.enquiry.update({ where: { id: ctx.enquiryId }, data: { priority } });
  await automationActivity({ title: `Priority set to ${priority} by automation`, enquiryId: ctx.enquiryId });
  return { status: 'DONE', summary: `Priority → ${priority}` };
});

// ───────────── ASSIGN_USER ─────────────
registerAction('ASSIGN_USER', async (p, ctx) => {
  if (!ctx.enquiryId) return { status: 'SKIPPED', summary: 'No enquiry' };
  const e = await prisma.enquiry.findUnique({ where: { id: ctx.enquiryId }, select: { id: true, code: true, assignedToId: true, destinationId: true } });
  if (!e) return { status: 'SKIPPED', summary: 'Enquiry not found' };
  let target: string | null = null;
  if (typeof p.userId === 'string') target = (await prisma.user.findFirst({ where: { id: p.userId, isActive: true, deletedAt: null } }))?.id ?? null;
  else {
    const { pickAssignee } = await import('../assignment.service');
    for (let i = 0; i < 3 && (!target || (p.strategy === 'AUTO_OTHER' && target === e.assignedToId)); i++) target = await pickAssignee(e.destinationId);
    if (p.strategy === 'AUTO_OTHER' && target === e.assignedToId) target = null;
  }
  if (!target) return { status: 'SKIPPED', summary: 'No other consultant available' };
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: `Dry run: would reassign ${e.code}` };
  await prisma.enquiry.update({ where: { id: e.id }, data: { assignedToId: target, assignedAt: new Date() } });
  const u = await prisma.user.findUnique({ where: { id: target }, select: { name: true } });
  await automationActivity({ type: 'ASSIGNED', title: `Auto-reassigned to ${u?.name ?? 'consultant'}${p.reason ? ` – ${String(p.reason)}` : ''}`, enquiryId: e.id, meta: { from: e.assignedToId, to: target } });
  await notifyUsers([target], { type: 'ENQUIRY_ASSIGNED', title: `Enquiry ${e.code} reassigned to you`, link: `/enquiries/${e.id}` });
  return { status: 'DONE', summary: `Reassigned to ${u?.name ?? target}` };
});

// ───────────── NOTIFY_STAFF ─────────────
registerAction('NOTIFY_STAFF', async (p, ctx) => {
  const l = await loadRefs(refsOf(ctx));
  const vars = await buildVars(l, ctx.facts);
  const to = (Array.isArray(p.to) ? p.to : [p.to ?? 'ASSIGNEE']).map(String);
  const ids: (string | null | undefined)[] = [];
  if (to.includes('ASSIGNEE')) ids.push(l.enquiry?.assignedToId, l.booking?.consultantId);
  if (to.includes('OPS')) ids.push(l.booking?.opsUserId, ...(l.booking?.opsUserId ? [] : (await usersWithRoles(['OPERATIONS'])).map((u) => u.id)));
  if (to.includes('MANAGERS')) ids.push(...(await managerIds()));
  if (to.includes('ACCOUNTS')) ids.push(...(await usersWithRoles(['ACCOUNTS', 'ADMIN'])).map((u) => u.id));
  if (to.includes('ADMINS')) ids.push(...(await usersWithRoles(['ADMIN', 'SUPER_ADMIN'])).map((u) => u.id));
  const link = typeof p.link === 'string' ? renderTemplate(p.link, vars) : l.enquiry ? `/enquiries/${l.enquiry.id}` : l.booking ? `/bookings/${l.booking.id}` : undefined;
  const n = await notifyUsers(ids, { type: String(p.notificationType || 'AUTOMATION'), title: renderTemplate(String(p.title || 'Automation alert'), vars).slice(0, 200), body: p.body ? renderTemplate(String(p.body), vars).slice(0, 500) : undefined, link });
  return n ? { status: 'DONE', summary: `Notified ${n} staff` } : { status: 'SKIPPED', summary: 'No staff to notify' };
});

// ───────────── SCHEDULE_ACTION / CANCEL_ACTIONS ─────────────
registerAction('SCHEDULE_ACTION', async (p, ctx) => {
  const actions = (Array.isArray(p.actions) ? p.actions : []) as ActionDef[];
  if (!actions.length) return { status: 'SKIPPED', summary: 'Nothing to schedule' };
  const delay = Math.max(1, Number(p.delayMinutes ?? 60));
  const key = `${ctx.idempotencyKey ?? `${ctx.entityType}:${ctx.entityId}`}:sched:${String(p.name ?? delay)}`;
  const { created } = await enqueueScheduledAction({ key, actionType: 'ACTIONS', entityType: ctx.entityType, entityId: ctx.entityId, ruleId: ctx.rule?.id, runAt: new Date(Date.now() + delay * 60_000), payload: { trigger: ctx.trigger, ctx, actions } });
  return created ? { status: 'DONE', summary: `Scheduled ${actions.length} action(s) in ${delay} min` } : { status: 'SKIPPED', summary: 'Already scheduled' };
});

registerAction('CANCEL_ACTIONS', async (p, ctx) => {
  const entityType = String(p.entityType || ctx.entityType);
  const entityId = entityType === 'Enquiry' ? ctx.enquiryId : entityType === 'Booking' ? ctx.bookingId : ctx.entityId;
  if (!entityId) return { status: 'SKIPPED', summary: 'No entity' };
  const n = await cancelScheduledActions({ entityType, entityId, keyPrefix: p.keyPrefix ? String(p.keyPrefix) : undefined, actionTypes: Array.isArray(p.actionTypes) ? p.actionTypes.map(String) : undefined, reason: String(p.reason || `Cancelled by rule ${ctx.rule?.name ?? ''}`) });
  return { status: n ? 'DONE' : 'SKIPPED', summary: `Cancelled ${n} pending action(s)` };
});

/** Job for SCHEDULE_ACTION: runs a stored list of actions later. */
registerJob('ACTIONS', async (sa, opts) => {
  const p = sa.payload as unknown as { trigger: string; ctx: ExecCtx; actions: ActionDef[] };
  const ctx: ExecCtx = { ...p.ctx, dryRun: opts.dryRun, scheduledActionId: sa.id, idempotencyKey: sa.idempotencyKey };
  const outcomes: ActionOutcome[] = [];
  for (const action of p.actions) outcomes.push(await runAction(action, ctx));
  return { status: aggregateStatus(outcomes), summary: outcomes.map((o) => o.summary).join(' · ').slice(0, 480), details: { actions: outcomes }, trigger: p.trigger };
});
