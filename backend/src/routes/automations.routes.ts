/**
 * Built-in automations: rules, queue, run log, approvals, controls.
 * Read: automation.read · change: automation.manage (approvals also accept the domain
 * permission that owns the action, e.g. payment.manage for a payment suggestion).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { AutomationTrigger, Prisma, ScheduledActionStatus, AutomationRunStatus } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound, paging } from '../lib/http';
import { can, requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { audit } from '../lib/audit';
import type { PermissionKey } from '../config/permissions';
import { getSetting, setSetting } from '../lib/settings';
import { actionHandlers, workflows } from '../services/automation/registry';
import { invalidateRuleCache } from '../services/automation/rulesEngine';
import { kickWorker, runActionNow } from '../services/automation/worker';
import { decideApproval } from '../services/automation/approvals';
import { automationSettingsSchema } from '../services/automation/settingsSchema';
import { evaluateConditions } from '../services/automation/conditions';
import { buildFacts } from '../services/automation/facts';
import { aiStatus } from '../services/automation/gemini';
import { broadcast } from '../services/automation/workflows/operations';
import { buildDigest, sendDigest } from '../services/automation/digest';
import { buildLeadReport, leadReportRecipients, sendLeadReport } from '../services/automation/leadReport';
import { buildMonthlyReport, monthlyReportRecipients, sendMonthlyReport } from '../services/automation/monthlyReport';

const r = Router();

const TRIGGERS: AutomationTrigger[] = [
  'ENQUIRY_CREATED',
  'ENQUIRY_STATUS_CHANGED',
  'ENQUIRY_UNTOUCHED',
  'MESSAGE_RECEIVED',
  'QUOTATION_SENT',
  'QUOTATION_VIEWED',
  'QUOTATION_EXPIRING',
  'BOOKING_CONFIRMED',
  'BOOKING_STATUS_CHANGED',
  'BOOKING_SERVICE_ADDED',
  'PAYMENT_RECEIVED',
  'PAYMENT_DUE',
  'REFUND_PROCESSED',
  'PAYABLE_DUE',
  'REVIEW_SUBMITTED',
  'MANUAL_BROADCAST',
  'SCHEDULED_DAILY',
];

const read = requirePermission('automation.read', 'automation.manage');
const manage = requirePermission('automation.manage');

// ── Overview / controls ──
r.get(
  '/overview',
  read,
  ah(async (_req, res) => {
    const since = new Date(Date.now() - 24 * 3_600_000);
    const [settings, rules, activeRules, queue, runs, approvals, failedRecent, nextDue] = await Promise.all([
      getSetting('automation'),
      prisma.automationRule.count(),
      prisma.automationRule.count({ where: { isActive: true } }),
      prisma.scheduledAction.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.automationRun.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      prisma.automationApproval.count({ where: { status: 'PENDING' } }),
      prisma.automationRun.findMany({ where: { status: 'FAILED' }, orderBy: { createdAt: 'desc' }, take: 5, include: { rule: { select: { name: true, key: true } } } }),
      prisma.scheduledAction.findMany({ where: { status: 'PENDING' }, orderBy: { runAt: 'asc' }, take: 5, include: { rule: { select: { name: true, key: true } } } }),
    ]);
    const count = <T extends string>(rows: { status: T; _count: { _all: number } }[]) => Object.fromEntries(rows.map((x) => [x.status, x._count._all]));
    res.json({
      enabled: settings.enabled,
      dryRun: settings.dryRun,
      rules: { total: rules, active: activeRules },
      queue: count<ScheduledActionStatus>(queue),
      runs24h: count<AutomationRunStatus>(runs),
      pendingApprovals: approvals,
      recentFailures: failedRecent,
      nextDue,
    });
  }),
);

r.put(
  '/controls',
  manage,
  validate(z.object({ enabled: z.boolean().optional(), dryRun: z.boolean().optional() })),
  ah(async (req, res) => {
    const v = await setSetting('automation', req.body);
    await audit(req, 'AUTOMATION_CONTROLS', 'Setting', 'automation', req.body);
    if (v.enabled) kickWorker();
    res.json({ enabled: v.enabled, dryRun: v.dryRun });
  }),
);

r.get('/settings', read, ah(async (_req, res) => void res.json(await getSetting('automation'))));
r.put(
  '/settings',
  manage,
  validate(automationSettingsSchema),
  ah(async (req, res) => {
    const v = await setSetting('automation', req.body);
    await audit(req, 'SETTINGS_UPDATED', 'Setting', 'automation', { keys: Object.keys(req.body) });
    res.json(v);
  }),
);

/** Is Gemini usable? (Any signed-in user: the UI hides AI buttons when it is not.) */
r.get('/ai/status', ah(async (_req, res) => void res.json(await aiStatus())));

// ── Rules ──
const actionSchema = z
  .object({ type: z.string().min(1).max(60) })
  .passthrough()
  .superRefine((a, ctx) => {
    if (a.type === 'WORKFLOW') {
      if (typeof a.name !== 'string' || !workflows.has(a.name)) ctx.addIssue({ code: 'custom', message: `Unknown workflow "${String(a.name)}"` });
    } else if (!actionHandlers.has(a.type)) ctx.addIssue({ code: 'custom', message: `Unknown action type "${a.type}"` });
  });
const ruleBody = z.object({
  name: z.string().min(2).max(120),
  description: z.string().max(1000).nullable().optional(),
  trigger: z.enum(TRIGGERS as [AutomationTrigger, ...AutomationTrigger[]]),
  isActive: z.boolean().optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  conditions: z.record(z.unknown()).optional(),
  actions: z.array(actionSchema).min(1).max(10),
  delayMinutes: z.number().int().min(0).max(60 * 24 * 60).optional(),
  requireApproval: z.boolean().optional(),
});

r.get(
  '/catalog',
  read,
  ah(async (_req, res) => {
    res.json({ triggers: TRIGGERS, actions: [...actionHandlers.keys()].sort(), workflows: [...workflows.keys()].sort() });
  }),
);

r.get(
  '/rules',
  read,
  ah(async (req, res) => {
    const where: Prisma.AutomationRuleWhereInput = {
      ...(req.query.trigger ? { trigger: String(req.query.trigger) as AutomationTrigger } : {}),
      ...(req.query.active === 'true' ? { isActive: true } : req.query.active === 'false' ? { isActive: false } : {}),
    };
    const rules = await prisma.automationRule.findMany({ where, orderBy: [{ key: 'asc' }, { priority: 'asc' }, { createdAt: 'asc' }] });
    const since = new Date(Date.now() - 7 * 24 * 3_600_000);
    const stats = await prisma.automationRun.groupBy({ by: ['ruleId', 'status'], where: { createdAt: { gte: since }, ruleId: { in: rules.map((x) => x.id) } }, _count: { _all: true } });
    const pending = await prisma.scheduledAction.groupBy({ by: ['ruleId'], where: { status: 'PENDING', ruleId: { in: rules.map((x) => x.id) } }, _count: { _all: true } });
    res.json(
      rules.map((rule) => ({
        ...rule,
        runs7d: Object.fromEntries(stats.filter((s) => s.ruleId === rule.id).map((s) => [s.status, s._count._all])),
        pending: pending.find((p) => p.ruleId === rule.id)?._count._all ?? 0,
      })),
    );
  }),
);

r.get(
  '/rules/:id',
  read,
  ah(async (req, res) => {
    const rule = await prisma.automationRule.findUnique({ where: { id: req.params.id } });
    if (!rule) throw notFound('Rule');
    const runs = await prisma.automationRun.findMany({ where: { ruleId: rule.id }, orderBy: { createdAt: 'desc' }, take: 20 });
    res.json({ ...rule, recentRuns: runs });
  }),
);

r.post(
  '/rules',
  manage,
  validate(ruleBody),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof ruleBody>;
    const rule = await prisma.automationRule.create({
      data: { ...b, conditions: (b.conditions ?? {}) as Prisma.InputJsonValue, actions: b.actions as Prisma.InputJsonValue, isSystem: false },
    });
    invalidateRuleCache();
    await audit(req, 'AUTOMATION_RULE_CREATED', 'AutomationRule', rule.id, { name: rule.name, trigger: rule.trigger });
    res.status(201).json(rule);
  }),
);

r.patch(
  '/rules/:id',
  manage,
  validate(ruleBody.partial()),
  ah(async (req, res) => {
    const rule = await prisma.automationRule.findUnique({ where: { id: req.params.id } });
    if (!rule) throw notFound('Rule');
    const { conditions, actions, ...b } = req.body as Partial<z.infer<typeof ruleBody>>;
    // a built-in rule keeps its trigger (its workflow depends on it); everything else is tunable
    if (rule.isSystem && b.trigger && b.trigger !== rule.trigger) throw badRequest('The trigger of a built-in rule cannot be changed – create a custom rule instead');
    const updated = await prisma.automationRule.update({
      where: { id: rule.id },
      data: {
        ...b,
        ...(conditions ? { conditions: conditions as Prisma.InputJsonValue } : {}),
        ...(actions ? { actions: actions as Prisma.InputJsonValue } : {}),
      },
    });
    invalidateRuleCache();
    await audit(req, 'AUTOMATION_RULE_UPDATED', 'AutomationRule', rule.id, { keys: Object.keys(req.body) });
    res.json(updated);
  }),
);

r.delete(
  '/rules/:id',
  manage,
  ah(async (req, res) => {
    const rule = await prisma.automationRule.findUnique({ where: { id: req.params.id } });
    if (!rule) throw notFound('Rule');
    if (rule.isSystem) throw badRequest('Built-in rules cannot be deleted – switch them off instead');
    await prisma.scheduledAction.updateMany({ where: { ruleId: rule.id, status: 'PENDING' }, data: { status: 'CANCELLED', cancelReason: 'Rule deleted' } });
    await prisma.automationRule.delete({ where: { id: rule.id } });
    invalidateRuleCache();
    await audit(req, 'AUTOMATION_RULE_DELETED', 'AutomationRule', rule.id, { name: rule.name });
    res.json({ ok: true });
  }),
);

/** Would this rule match this record right now? (No side effects.) */
r.post(
  '/rules/:id/test',
  read,
  validate(z.object({ enquiryId: z.string().optional(), bookingId: z.string().optional(), customerId: z.string().optional(), quotationId: z.string().optional(), facts: z.record(z.unknown()).optional() })),
  ah(async (req, res) => {
    const rule = await prisma.automationRule.findUnique({ where: { id: req.params.id } });
    if (!rule) throw notFound('Rule');
    const b = req.body as { enquiryId?: string; bookingId?: string; customerId?: string; quotationId?: string; facts?: Record<string, unknown> };
    const entityType = b.bookingId ? 'Booking' : b.quotationId ? 'Quotation' : b.enquiryId ? 'Enquiry' : 'Customer';
    const entityId = b.bookingId ?? b.quotationId ?? b.enquiryId ?? b.customerId ?? '';
    const facts = await buildFacts({ entityType, entityId, enquiryId: b.enquiryId, bookingId: b.bookingId, customerId: b.customerId, quotationId: b.quotationId, facts: b.facts }, await getSetting('automation'));
    res.json({ matches: rule.isActive && evaluateConditions(rule.conditions, facts), isActive: rule.isActive, facts });
  }),
);

// ── Run log ──
r.get(
  '/runs',
  read,
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = req.query as Record<string, string | undefined>;
    const where: Prisma.AutomationRunWhereInput = {
      ...(q.status ? { status: q.status as AutomationRunStatus } : {}),
      ...(q.ruleId ? { ruleId: q.ruleId } : {}),
      ...(q.trigger ? { trigger: q.trigger } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.q ? { summary: { contains: q.q, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.automationRun.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { rule: { select: { id: true, name: true, key: true } } } }),
      prisma.automationRun.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

r.post(
  '/runs/:id/retry',
  manage,
  ah(async (req, res) => {
    const run = await prisma.automationRun.findUnique({ where: { id: req.params.id } });
    if (!run) throw notFound('Run');
    if (!run.scheduledActionId) throw badRequest('This run has no queued job to retry');
    const sa = await prisma.scheduledAction.findUnique({ where: { id: run.scheduledActionId } });
    if (!sa) throw badRequest('The queued job for this run no longer exists');
    if (sa.status === 'COMPLETED' || sa.status === 'PROCESSING') throw badRequest(`The job is ${sa.status.toLowerCase()} – nothing to retry`);
    const updated = await prisma.scheduledAction.update({
      where: { id: sa.id },
      data: { status: 'PENDING', attempts: 0, runAt: new Date(), lastError: null, cancelReason: null, lockedAt: null },
    });
    await audit(req, 'AUTOMATION_RETRY', 'ScheduledAction', sa.id, { runId: run.id });
    kickWorker();
    res.json(updated);
  }),
);

// ── Queue ──
r.get(
  '/scheduled',
  read,
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = req.query as Record<string, string | undefined>;
    const where: Prisma.ScheduledActionWhereInput = {
      ...(q.status ? { status: q.status as ScheduledActionStatus } : { status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } }),
      ...(q.actionType ? { actionType: q.actionType } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.ruleId ? { ruleId: q.ruleId } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.scheduledAction.findMany({ where, orderBy: { runAt: q.status === 'COMPLETED' || q.status === 'CANCELLED' ? 'desc' : 'asc' }, skip, take, include: { rule: { select: { id: true, name: true, key: true } } } }),
      prisma.scheduledAction.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

r.post(
  '/scheduled/:id/cancel',
  manage,
  validate(z.object({ reason: z.string().max(300).optional() })),
  ah(async (req, res) => {
    const out = await prisma.scheduledAction.updateMany({
      where: { id: req.params.id, status: { in: ['PENDING', 'FAILED'] } },
      data: { status: 'CANCELLED', cancelReason: (req.body.reason as string | undefined) || `Cancelled by ${req.user!.name}`, lockedAt: null },
    });
    if (!out.count) throw badRequest('Only pending or failed jobs can be cancelled');
    await audit(req, 'AUTOMATION_CANCEL', 'ScheduledAction', req.params.id);
    res.json(await prisma.scheduledAction.findUnique({ where: { id: req.params.id } }));
  }),
);

r.post(
  '/scheduled/:id/run-now',
  manage,
  ah(async (req, res) => {
    const sa = await prisma.scheduledAction.findUnique({ where: { id: req.params.id } });
    if (!sa) throw notFound('Job');
    if (sa.status === 'FAILED') await prisma.scheduledAction.update({ where: { id: sa.id }, data: { status: 'PENDING', attempts: 0, lastError: null } });
    else if (sa.status !== 'PENDING') throw badRequest(`The job is ${sa.status.toLowerCase()}`);
    const after = await runActionNow(sa.id);
    if (!after) throw badRequest('The job is already being processed');
    await audit(req, 'AUTOMATION_RUN_NOW', 'ScheduledAction', sa.id);
    const run = await prisma.automationRun.findFirst({ where: { scheduledActionId: sa.id }, orderBy: { createdAt: 'desc' } });
    res.json({ job: after, run });
  }),
);

// ── Approvals ──
/** Who may decide an approval: automation managers, or the owner of the domain it touches. */
const APPROVAL_PERMS: Record<string, PermissionKey[]> = {
  PAYMENT_SUGGESTION: ['payment.manage'],
  INVOICE_ISSUE: ['invoice.manage', 'payment.manage'],
  TRAVELLER_ID_SUGGESTION: ['booking.operations'],
  SUPPLIER_REQUEST: ['booking.operations'],
  OUTBOUND_MESSAGE: ['enquiry.assign'],
};
const canDecide = (req: Parameters<typeof can>[0], kind: string) => can(req, 'automation.manage') || (APPROVAL_PERMS[kind] ?? []).some((p) => can(req, p));

r.get(
  '/approvals',
  ah(async (req, res) => {
    const status = (req.query.status as string) || 'PENDING';
    const items = await prisma.automationApproval.findMany({
      where: { status: status as 'PENDING' | 'APPROVED' | 'REJECTED', ...(req.query.kind ? { kind: String(req.query.kind) } : {}), ...(req.query.entityId ? { entityId: String(req.query.entityId) } : {}) },
      orderBy: { createdAt: status === 'PENDING' ? 'asc' : 'desc' },
      take: 200,
    });
    res.json(items.filter((a) => can(req, 'automation.read') || canDecide(req, a.kind)));
  }),
);

const decisionBody = z.object({ note: z.string().max(1000).optional(), edits: z.record(z.unknown()).optional() });
for (const verb of ['approve', 'reject'] as const) {
  r.post(
    `/approvals/:id/${verb}`,
    validate(decisionBody),
    ah(async (req, res) => {
      const ap = await prisma.automationApproval.findUnique({ where: { id: req.params.id } });
      if (!ap) throw notFound('Approval');
      if (!canDecide(req, ap.kind)) throw forbidden('You do not have permission to decide this item');
      const out = await decideApproval(ap.id, req.user!.id, verb === 'approve', req.body.note, req.body.edits);
      await audit(req, verb === 'approve' ? 'AUTOMATION_APPROVED' : 'AUTOMATION_REJECTED', 'AutomationApproval', ap.id, { kind: ap.kind, entityId: ap.entityId });
      res.json({ ...out, approval: await prisma.automationApproval.findUnique({ where: { id: ap.id } }) });
    }),
  );
}

// ── Digest ──
r.post(
  '/digest/send-now',
  manage,
  validate(z.object({ kind: z.enum(['morning', 'evening']).default('morning'), preview: z.boolean().default(false) })),
  ah(async (req, res) => {
    const { kind, preview } = req.body as { kind: 'morning' | 'evening'; preview: boolean };
    if (preview) return res.json({ ...(await buildDigest(kind)), preview: true });
    const out = await sendDigest(kind);
    await audit(req, 'AUTOMATION_DIGEST', 'Digest', kind, { sent: out.sent, recipients: out.recipients });
    res.json(out);
  }),
);

// ── Owner lead report (today's leads by source + status, emailed directly) ──
r.post(
  '/lead-report/send-now',
  manage,
  validate(z.object({ preview: z.boolean().default(false) })),
  ah(async (req, res) => {
    if ((req.body as { preview: boolean }).preview) return res.json({ ...(await buildLeadReport()), to: await leadReportRecipients(), preview: true });
    const out = await sendLeadReport();
    await audit(req, 'AUTOMATION_LEAD_REPORT', 'LeadReport', out.date, { sent: out.sent, recipients: out.recipients, total: out.total });
    res.json(out);
  }),
);

// ── Monthly full CRM report (1st of each month for the completed previous month) ──
r.post(
  '/monthly-report/send-now',
  manage,
  validate(z.object({ preview: z.boolean().default(false), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() })),
  ah(async (req, res) => {
    const { preview, month } = req.body as { preview: boolean; month?: string };
    if (preview) return res.json({ ...(await buildMonthlyReport({ month })), to: await monthlyReportRecipients(), preview: true });
    const out = await sendMonthlyReport({ month });
    await audit(req, 'AUTOMATION_MONTHLY_REPORT', 'MonthlyReport', out.month, { sent: out.sent, recipients: out.recipients, revenue: out.summary.revenue, leads: out.summary.totalLeads });
    res.json(out);
  }),
);

// ── Broadcast (weather / route / strike alerts to travellers) ──
const broadcastBody = z.object({
  filter: z
    .object({
      bookingIds: z.array(z.string()).max(1000).optional(),
      destinationId: z.string().optional(),
      packageId: z.string().optional(),
      startFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      startTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      onTripOnly: z.boolean().optional(),
    })
    .default({}),
  message: z.string().trim().min(5).max(800),
  channels: z.array(z.enum(['WHATSAPP', 'EMAIL'])).min(1).default(['WHATSAPP', 'EMAIL']),
  urgent: z.boolean().default(false),
  preview: z.boolean().default(true),
});
r.post(
  '/broadcast',
  requirePermission('automation.manage', 'booking.operations'),
  validate(broadcastBody),
  ah(async (req, res) => {
    const b = req.body as z.infer<typeof broadcastBody>;
    const out = await broadcast({ ...b, userId: req.user!.id });
    if (!out.preview) await audit(req, 'AUTOMATION_BROADCAST', 'Broadcast', out.broadcastId!, { count: out.queued, urgent: b.urgent, channels: b.channels });
    res.json(out);
  }),
);

export default r;
