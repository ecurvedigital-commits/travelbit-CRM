/** Queue worker: claims due jobs (SKIP LOCKED), runs them, logs every outcome. */
import type { ScheduledAction } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';
import { logger } from '../../lib/logger';
import { DeferError } from './guardrails';
import { claimAction, claimDueActions, completeAction, deferAction, failActionWithBackoff } from './queue';
import { jobHandlers } from './registry';
import { recordRun } from './log';
import { setKick } from './rulesEngine';

export async function runJob(sa: ScheduledAction, dryRun: boolean) {
  const t0 = Date.now();
  const handler = jobHandlers.get(sa.actionType);
  const trigger = String((sa.payload as { trigger?: string })?.trigger ?? sa.actionType);
  if (!handler) {
    await prisma.scheduledAction.update({ where: { id: sa.id }, data: { status: 'FAILED', lastError: `No handler for ${sa.actionType}`, lockedAt: null } });
    await recordRun({ trigger, status: 'FAILED', summary: `No handler for job type ${sa.actionType}`, scheduledActionId: sa.id, entityType: sa.entityType, entityId: sa.entityId, ruleId: sa.ruleId });
    return;
  }
  try {
    const out = await handler(sa, { dryRun });
    await completeAction(sa.id, out.payload);
    await recordRun({
      trigger: out.trigger ?? trigger,
      status: out.status,
      summary: out.summary,
      details: out.details,
      ruleId: out.ruleId ?? sa.ruleId,
      scheduledActionId: sa.id,
      entityType: sa.entityType,
      entityId: sa.entityId,
      durationMs: Date.now() - t0,
      idempotencyKey: out.status === 'SUCCESS' || out.status === 'DRY_RUN' ? sa.idempotencyKey : null,
    });
  } catch (e) {
    if (e instanceof DeferError) {
      await deferAction(sa.id, e.until, e.code);
      return;
    }
    const msg = (e as Error).message || String(e);
    const final = await failActionWithBackoff(sa, msg);
    logger.warn({ err: msg, job: sa.actionType, key: sa.idempotencyKey, final }, 'automation job failed');
    await recordRun({
      trigger,
      status: 'FAILED',
      summary: `${sa.actionType} failed${final ? '' : ` (attempt ${sa.attempts}/${sa.maxAttempts}, will retry)`}`,
      error: msg,
      ruleId: sa.ruleId,
      scheduledActionId: sa.id,
      entityType: sa.entityType,
      entityId: sa.entityId,
      durationMs: Date.now() - t0,
    });
  }
}

/** Scheduler entry point (every 30 s) and the "kick" after new immediate jobs. */
export async function processScheduledActions(limit = 25): Promise<number> {
  const a = await getSetting('automation');
  if (!a.enabled) return 0;
  let total = 0;
  for (let round = 0; round < 4; round++) {
    const jobs = await claimDueActions(limit);
    for (const sa of jobs) await runJob(sa, a.dryRun);
    total += jobs.length;
    if (jobs.length < limit) break;
  }
  return total;
}

/** Run one job now (Queue → Run now), regardless of its runAt. */
export async function runActionNow(id: string) {
  const a = await getSetting('automation');
  const sa = await claimAction(id);
  if (!sa) return null;
  await runJob(sa, a.dryRun);
  return prisma.scheduledAction.findUnique({ where: { id } });
}

let kicking = false;
let again = false;
let kickDone: Promise<void> = Promise.resolve();
/** Process immediately-due jobs soon after they are enqueued (instead of waiting ≤30 s). */
export function kickWorker() {
  if (kicking) {
    again = true;
    return;
  }
  kicking = true;
  let finish!: () => void;
  kickDone = new Promise<void>((res) => (finish = res));
  setImmediate(async () => {
    try {
      do {
        again = false;
        await processScheduledActions();
      } while (again);
    } catch (e) {
      logger.warn({ err: e }, 'automation kick failed');
    } finally {
      kicking = false;
      finish();
    }
  });
}

/** Wait until the background kick loop is idle (tests, graceful shutdown). */
export const workerIdle = () => kickDone;
setKick(kickWorker);
