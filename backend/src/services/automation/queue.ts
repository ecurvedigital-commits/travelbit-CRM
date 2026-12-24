/**
 * Persistent scheduled-action queue in PostgreSQL.
 *  - idempotencyKey is UNIQUE: enqueueing the same job twice (restart, two instances,
 *    a re-run scan) is a no-op.
 *  - Due rows are claimed with FOR UPDATE SKIP LOCKED, so several API instances never
 *    process the same row.
 *  - Failures retry with exponential backoff up to maxAttempts.
 */
import { Prisma, type ScheduledAction } from '@prisma/client';
import { prisma } from '../../lib/prisma';

export interface EnqueueInput {
  key: string;
  actionType: string;
  entityType: string;
  entityId: string;
  payload?: Record<string, unknown>;
  runAt?: Date;
  ruleId?: string | null;
  maxAttempts?: number;
}

export const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Creates the job unless one with the same key exists. */
export async function enqueueScheduledAction(input: EnqueueInput): Promise<{ created: boolean; action: ScheduledAction | null }> {
  try {
    const action = await prisma.scheduledAction.create({
      data: {
        idempotencyKey: input.key.slice(0, 300),
        actionType: input.actionType,
        entityType: input.entityType,
        entityId: input.entityId,
        payload: (input.payload ?? {}) as Prisma.InputJsonValue,
        runAt: input.runAt ?? new Date(),
        ruleId: input.ruleId ?? null,
        maxAttempts: input.maxAttempts ?? 3,
      },
    });
    return { created: true, action };
  } catch (e) {
    if (isUniqueViolation(e)) return { created: false, action: await prisma.scheduledAction.findUnique({ where: { idempotencyKey: input.key.slice(0, 300) } }) };
    throw e;
  }
}

/** Cancels pending jobs of an entity (optionally only some action types / key prefixes). */
export async function cancelScheduledActions(opts: {
  entityType: string;
  entityId: string;
  actionTypes?: string[];
  keyPrefix?: string;
  exceptKeyPrefix?: string;
  reason: string;
}): Promise<number> {
  const where: Prisma.ScheduledActionWhereInput = {
    entityType: opts.entityType,
    entityId: opts.entityId,
    status: 'PENDING',
    ...(opts.actionTypes?.length ? { actionType: { in: opts.actionTypes } } : {}),
    ...(opts.keyPrefix ? { idempotencyKey: { startsWith: opts.keyPrefix } } : {}),
    ...(opts.exceptKeyPrefix ? { NOT: { idempotencyKey: { startsWith: opts.exceptKeyPrefix } } } : {}),
  };
  const r = await prisma.scheduledAction.updateMany({ where, data: { status: 'CANCELLED', cancelReason: opts.reason.slice(0, 300) } });
  return r.count;
}

/** Stuck PROCESSING rows (the instance died mid-job) go back to the queue after this. */
export const STALE_LOCK_MS = 10 * 60_000;

/** Atomically claims up to `limit` due jobs for this instance. */
export async function claimDueActions(limit = 25): Promise<ScheduledAction[]> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      UPDATE "ScheduledAction" SET status = 'PENDING'::"ScheduledActionStatus", "lockedAt" = NULL, "updatedAt" = NOW()
      WHERE status = 'PROCESSING'::"ScheduledActionStatus" AND "lockedAt" < ${new Date(Date.now() - STALE_LOCK_MS)}`;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      WITH due AS (
        SELECT id FROM "ScheduledAction"
        WHERE status = 'PENDING'::"ScheduledActionStatus" AND "runAt" <= NOW()
        ORDER BY "runAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "ScheduledAction" s
      SET status = 'PROCESSING'::"ScheduledActionStatus", "lockedAt" = NOW(), attempts = s.attempts + 1, "updatedAt" = NOW()
      FROM due WHERE s.id = due.id
      RETURNING s.id`;
    if (!rows.length) return [];
    return tx.scheduledAction.findMany({ where: { id: { in: rows.map((r) => r.id) } }, orderBy: { runAt: 'asc' } });
  });
}

/** Claims one specific job (Run now) if it is still pending or failed. */
export async function claimAction(id: string): Promise<ScheduledAction | null> {
  const r = await prisma.scheduledAction.updateMany({
    where: { id, status: { in: ['PENDING', 'FAILED'] } },
    data: { status: 'PROCESSING', lockedAt: new Date(), attempts: { increment: 1 } },
  });
  return r.count ? prisma.scheduledAction.findUnique({ where: { id } }) : null;
}

export async function completeAction(id: string, payload?: Record<string, unknown>) {
  await prisma.scheduledAction.update({
    where: { id },
    data: { status: 'COMPLETED', completedAt: new Date(), lockedAt: null, lastError: null, ...(payload ? { payload: payload as Prisma.InputJsonValue } : {}) },
  });
}

/** 1 min, 4 min, 16 min, … capped at 6 hours. */
export function backoffMs(attempt: number): number {
  const a = Math.max(1, attempt);
  return Math.min(60_000 * 4 ** (a - 1), 6 * 3_600_000);
}

export async function failActionWithBackoff(a: Pick<ScheduledAction, 'id' | 'attempts' | 'maxAttempts'>, error: string, payload?: Record<string, unknown>) {
  const final = a.attempts >= a.maxAttempts;
  await prisma.scheduledAction.update({
    where: { id: a.id },
    data: {
      status: final ? 'FAILED' : 'PENDING',
      runAt: final ? undefined : new Date(Date.now() + backoffMs(a.attempts)),
      lockedAt: null,
      lastError: error.slice(0, 1000),
      ...(payload ? { payload: payload as Prisma.InputJsonValue } : {}),
    },
  });
  return final;
}

/** Quiet hours / rate cap: try again later without using up an attempt. */
export async function deferAction(id: string, until: Date, reason: string, payload?: Record<string, unknown>) {
  await prisma.scheduledAction.update({
    where: { id },
    data: { status: 'PENDING', runAt: until, lockedAt: null, attempts: { decrement: 1 }, lastError: `Deferred: ${reason}`, ...(payload ? { payload: payload as Prisma.InputJsonValue } : {}) },
  });
}
