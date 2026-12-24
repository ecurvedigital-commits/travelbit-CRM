/**
 * Plug-in registry: workflow modules register their action executors (used by rules),
 * job handlers (used by the queue worker) and system handlers (invariants that always run
 * for an event, such as cancelling stale drips when a customer replies).
 */
import type { ActionHandler, EventCtx, JobHandler } from './types';
import type { Facts } from './conditions';

export const actionHandlers = new Map<string, ActionHandler>();
export const jobHandlers = new Map<string, JobHandler>();
export type SystemHandler = (ctx: EventCtx, facts: Facts) => Promise<void>;
export const systemHandlers = new Map<string, SystemHandler[]>();

export const registerAction = (type: string, h: ActionHandler) => actionHandlers.set(type, h);
export const registerJob = (type: string, h: JobHandler) => jobHandlers.set(type, h);
export function registerSystemHandler(trigger: string, h: SystemHandler) {
  systemHandlers.set(trigger, [...(systemHandlers.get(trigger) ?? []), h]);
}

/** Built-in workflow steps callable from a rule as { type: 'WORKFLOW', name }. */
export const workflows = new Map<string, ActionHandler>();
export const registerWorkflow = (name: string, h: ActionHandler) => workflows.set(name, h);
