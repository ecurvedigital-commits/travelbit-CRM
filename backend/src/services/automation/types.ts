import type { AutomationRunStatus, AutomationTrigger, ScheduledAction } from '@prisma/client';
import type { Facts } from './conditions';

/** What happened, and to which records. `dedupeKey` names this occurrence (idempotency). */
export interface EventCtx {
  entityType: string;
  entityId: string;
  dedupeKey?: string;
  customerId?: string | null;
  enquiryId?: string | null;
  quotationId?: string | null;
  bookingId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  reviewId?: string | null;
  messageId?: string | null;
  payableId?: string | null;
  serviceId?: string | null;
  actorUserId?: string | null;
  facts?: Facts;
}

export interface RuleRef {
  id: string;
  key: string | null;
  name: string;
  requireApproval: boolean;
}

export interface ExecCtx extends EventCtx {
  trigger: AutomationTrigger | string;
  rule: RuleRef | null;
  dryRun: boolean;
  scheduledActionId?: string;
  idempotencyKey?: string;
  facts: Facts;
}

/** DONE = it happened; NOT_SENT = a provider rejected the message (not retried automatically). */
export interface ActionOutcome {
  status: 'DONE' | 'SKIPPED' | 'DRY_RUN' | 'NOT_SENT';
  summary: string;
  details?: unknown;
}

export type ActionHandler = (params: Record<string, unknown>, ctx: ExecCtx) => Promise<ActionOutcome>;

export interface JobOutcome {
  status: AutomationRunStatus;
  summary: string;
  details?: unknown;
  trigger?: string;
  ruleId?: string | null;
  /** payload to store with the completed job (e.g. progress) */
  payload?: Record<string, unknown>;
}

export type JobHandler = (sa: ScheduledAction, opts: { dryRun: boolean }) => Promise<JobOutcome>;

export interface ActionDef {
  type: string;
  [k: string]: unknown;
}
