/**
 * Domain event bus. `emitAutomationEvent` never throws and never blocks the caller: the
 * user's request (create booking, record payment …) has already committed, and any
 * automation failure is logged to AutomationRun instead of reaching the API response.
 */
import type { AutomationTrigger } from '@prisma/client';
import { logger } from '../../lib/logger';
import { processEvent } from './rulesEngine';
import { recordRun } from './log';
import type { EventCtx } from './types';

const pending = new Set<Promise<unknown>>();

export function emitAutomationEvent(trigger: AutomationTrigger, ctx: EventCtx): void {
  const p = new Promise<void>((resolve) => {
    setImmediate(async () => {
      try {
        await processEvent(trigger, ctx);
      } catch (e) {
        logger.warn({ err: e, trigger }, 'automation event failed');
        await recordRun({ trigger, status: 'FAILED', summary: `Event ${trigger} could not be processed`, error: (e as Error).message, entityType: ctx.entityType, entityId: ctx.entityId }).catch(() => undefined);
      } finally {
        resolve();
      }
    });
  });
  pending.add(p);
  void p.finally(() => pending.delete(p));
}

/** Awaits events already emitted (tests and graceful shutdown). */
export async function flushAutomationEvents() {
  while (pending.size) await Promise.all([...pending]);
}
