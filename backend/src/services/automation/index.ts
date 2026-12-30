/**
 * Built-in automation engine – public entry point.
 * Importing this module registers every action, job and workflow handler.
 */
import type { Channel } from '@prisma/client';
import './rulesEngine';
import './actions';
import './worker';
import './workflows/sales';
import './workflows/followups';
import './workflows/ai';
import './workflows/operations';
import './workflows/accounts';
import './workflows/retention';
import './digest';
import './leadReport';
import './monthlyReport';
import './workflows/parser';
import { emitAutomationEvent } from './events';
import { redactPII } from './log';

export { emitAutomationEvent, flushAutomationEvents } from './events';
export { processScheduledActions, kickWorker, runActionNow, runJob, workerIdle } from './worker';
export { seedAutomationDefaults, SYSTEM_RULES } from './seedDefaults';
export { invalidateRuleCache, isRuleActive, processEvent } from './rulesEngine';
export { cancelScheduledActions, enqueueScheduledAction } from './queue';
export { scheduleDailyScans } from './daily';
export { scanQuotationExpiry, scanUntouchedEscalations, scanColdLeads } from './workflows/sales';

/**
 * Run everything that is due right now to completion: pending events, then queued jobs
 * (including jobs those jobs enqueue). For tests and graceful shutdown.
 */
export async function drainAutomations(maxRounds = 10) {
  const { flushAutomationEvents } = await import('./events');
  const { processScheduledActions, workerIdle } = await import('./worker');
  for (let i = 0; i < maxRounds; i++) {
    await flushAutomationEvents();
    await workerIdle();
    const n = await processScheduledActions();
    await flushAutomationEvents();
    if (!n) return;
  }
}

const NON_TEXT = /^\[(\w+)( message)?(:[^\]]*)?\]$/i;

/** Call after an inbound customer message is stored (WhatsApp, email, Instagram, Messenger). */
export function onInboundMessage(m: { customerId: string; enquiryId?: string | null; messageId: string; channel: Channel; text: string; at?: Date }) {
  const text = (m.text || '').trim();
  emitAutomationEvent('MESSAGE_RECEIVED', {
    entityType: 'Message',
    entityId: m.messageId,
    messageId: m.messageId,
    customerId: m.customerId,
    enquiryId: m.enquiryId ?? null,
    dedupeKey: m.messageId,
    facts: { channel: m.channel, hasText: text.length >= 3 && !NON_TEXT.test(text), text: redactPII(text).slice(0, 300), rawText: text.slice(0, 2000), inboundChannel: m.channel, inboundAt: (m.at ?? new Date()).toISOString() },
  });
}
