/**
 * Rules engine: an event loads the active rules for its trigger, evaluates their conditions
 * against the event's facts and enqueues one RULE job per matching rule. The worker then runs
 * the rule's ordered actions; progress is saved after each action, so a retry never repeats
 * an action that already ran (no duplicate messages).
 */
import type { AutomationRule, AutomationRunStatus, AutomationTrigger, Prisma, ScheduledAction } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';
import { logger } from '../../lib/logger';
import { evaluateConditions } from './conditions';
import { buildFacts } from './facts';
import { enqueueScheduledAction } from './queue';
import { actionHandlers, registerJob, systemHandlers, workflows } from './registry';
import { createApproval } from './approvals';
import type { ActionDef, ActionOutcome, EventCtx, ExecCtx, JobOutcome } from './types';

const RULE_TTL = 15_000;
let ruleCache: { at: number; rules: AutomationRule[] } | null = null;
export const invalidateRuleCache = () => {
  ruleCache = null;
};

async function allActiveRules() {
  if (!ruleCache || Date.now() - ruleCache.at > RULE_TTL) {
    ruleCache = { at: Date.now(), rules: await prisma.automationRule.findMany({ where: { isActive: true }, orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }] }) };
  }
  return ruleCache.rules;
}
export const activeRules = async (trigger: AutomationTrigger | string) => (await allActiveRules()).filter((r) => r.trigger === trigger);

/** Whether a built-in rule (by key) is switched on – scanners and system handlers check this. */
export async function isRuleActive(key: string) {
  return (await allActiveRules()).some((r) => r.key === key);
}

let kick: (() => void) | null = null;
export const setKick = (fn: () => void) => {
  kick = fn;
};

export interface EventResult {
  matched: number;
  enqueued: number;
}

export async function processEvent(trigger: AutomationTrigger, ctx: EventCtx): Promise<EventResult> {
  const a = await getSetting('automation');
  if (!a.enabled) return { matched: 0, enqueued: 0 };
  const facts = await buildFacts(ctx, a);
  for (const h of systemHandlers.get(trigger) ?? []) {
    await h(ctx, facts).catch((e) => logger.warn({ err: e, trigger }, 'automation system handler failed'));
  }
  const rules = await activeRules(trigger);
  let matched = 0;
  let enqueued = 0;
  for (const rule of rules) {
    if (!evaluateConditions(rule.conditions, facts)) continue;
    matched++;
    const { created } = await enqueueScheduledAction({
      key: `rule:${rule.key ?? rule.id}:${ctx.dedupeKey ?? ctx.entityId}`,
      actionType: 'RULE',
      entityType: ctx.entityType,
      entityId: ctx.entityId,
      ruleId: rule.id,
      runAt: new Date(Date.now() + Math.max(0, rule.delayMinutes) * 60_000),
      payload: { trigger, ctx: { ...ctx, facts } } as Record<string, unknown>,
    });
    if (created) enqueued++;
  }
  if (enqueued) kick?.();
  return { matched, enqueued };
}

export async function runAction(action: ActionDef, ctx: ExecCtx): Promise<ActionOutcome> {
  const params = action as Record<string, unknown>;
  if (action.type === 'WORKFLOW') {
    const wf = workflows.get(String(action.name));
    if (!wf) return { status: 'SKIPPED', summary: `Unknown workflow "${String(action.name)}"` };
    return wf(params, ctx);
  }
  const h = actionHandlers.get(action.type);
  if (!h) return { status: 'SKIPPED', summary: `Unknown action "${action.type}"` };
  return h(params, ctx);
}

export function aggregateStatus(outcomes: ActionOutcome[]): AutomationRunStatus {
  if (!outcomes.length) return 'SKIPPED';
  if (outcomes.some((o) => o.status === 'DRY_RUN')) return 'DRY_RUN';
  const done = outcomes.filter((o) => o.status === 'DONE').length;
  const failed = outcomes.filter((o) => o.status === 'NOT_SENT').length;
  if (done === outcomes.length) return 'SUCCESS';
  if (done === 0) return failed ? 'FAILED' : 'SKIPPED';
  return 'PARTIAL';
}

/**
 * Messages never wait for approval (owner's decision): a rule's "require approval" only holds back
 * actions listed here – issuing a GST invoice. Every message, supplier request and task runs directly.
 */
const APPROVAL_KIND: Record<string, string> = { ISSUE_INVOICE: 'INVOICE_ISSUE' };

/** Queue job: run a matched rule's actions. */
export async function executeRuleJob(sa: ScheduledAction, opts: { dryRun: boolean }): Promise<JobOutcome> {
  const p = (sa.payload ?? {}) as unknown as { trigger: string; ctx: EventCtx & { facts: Record<string, unknown> }; done?: number[]; approved?: boolean; outcomes?: ActionOutcome[] };
  const rule = sa.ruleId ? await prisma.automationRule.findUnique({ where: { id: sa.ruleId } }) : null;
  if (!rule) return { status: 'SKIPPED', summary: 'Rule was deleted before it ran', trigger: p.trigger };
  if (!rule.isActive && !p.approved) return { status: 'SKIPPED', summary: `Rule "${rule.name}" was switched off before it ran`, trigger: p.trigger, ruleId: rule.id };
  const actions = (Array.isArray(rule.actions) ? rule.actions : []) as unknown as ActionDef[];
  const ctx: ExecCtx = { ...p.ctx, trigger: p.trigger, facts: p.ctx.facts ?? {}, rule: { id: rule.id, key: rule.key, name: rule.name, requireApproval: rule.requireApproval }, dryRun: opts.dryRun, scheduledActionId: sa.id, idempotencyKey: sa.idempotencyKey };

  const approvalKind = actions.map((x) => APPROVAL_KIND[x.type]).find(Boolean);
  if (rule.requireApproval && approvalKind && !p.approved && !opts.dryRun) {
    const kind = approvalKind;
    const ap = await createApproval({
      kind,
      entityType: sa.entityType,
      entityId: sa.entityId,
      title: `${rule.name} – waiting for approval`,
      payload: { ruleId: rule.id, trigger: p.trigger, ctx: p.ctx, scheduledKey: sa.idempotencyKey, actions },
    });
    return { status: 'SKIPPED', summary: `Waiting for approval: ${rule.name}`, details: { approvalId: ap.id }, trigger: p.trigger, ruleId: rule.id };
  }

  const done = new Set(p.done ?? []);
  const outcomes: ActionOutcome[] = [...(p.outcomes ?? [])];
  for (const [i, action] of actions.entries()) {
    if (done.has(i)) continue;
    const out = await runAction(action, ctx);
    outcomes.push(out);
    done.add(i);
    // persist progress so a later failure never repeats this action
    await prisma.scheduledAction.update({ where: { id: sa.id }, data: { payload: { ...p, done: [...done], outcomes } as unknown as Prisma.InputJsonValue } });
  }
  const status = aggregateStatus(outcomes);
  return {
    status,
    summary: `${rule.name}: ${outcomes.map((o) => o.summary).join(' · ')}`.slice(0, 480),
    details: { actions: outcomes },
    trigger: p.trigger,
    ruleId: rule.id,
    payload: { ...p, done: [...done], outcomes },
  };
}
registerJob('RULE', executeRuleJob);
