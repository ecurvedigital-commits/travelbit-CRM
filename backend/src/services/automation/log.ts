/**
 * AutomationRun log writer. Details are sanitised before they are stored: secret-looking
 * keys are dropped and ID / card numbers are masked, so the log is safe to show in the UI.
 */
import type { AutomationRunStatus, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { emitToStaff } from '../../lib/socket';
import { isUniqueViolation } from './queue';

const SECRET_KEY = /(token|secret|password|passwd|apikey|api_key|authorization|idnumber|aadhaar|passport|cardnumber)/i;

/** Masks Aadhaar (12 digits), PAN, Indian passport numbers and card numbers in free text. */
export function redactPII(text: string): string {
  return text
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, (m) => `XXXX-XXXX-${m.replace(/\D/g, '').slice(-4)}`)
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, (m) => `XXXXX${m.slice(-5)}`)
    .replace(/\b[A-PR-WY][1-9]\d{6}\b/g, (m) => `XXXX${m.slice(-4)}`)
    .replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => `•••• ${m.replace(/\D/g, '').slice(-4)}`);
}

export function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[…]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactPII(value).slice(0, 4000);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `[${value.length} bytes]`;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => sanitize(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export interface RunInput {
  trigger: string;
  status: AutomationRunStatus;
  summary: string;
  ruleId?: string | null;
  scheduledActionId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  details?: unknown;
  error?: string | null;
  durationMs?: number;
  idempotencyKey?: string | null;
}

export async function recordRun(r: RunInput) {
  const data = {
    trigger: r.trigger,
    status: r.status,
    summary: redactPII(r.summary).slice(0, 500),
    ruleId: r.ruleId ?? null,
    scheduledActionId: r.scheduledActionId ?? null,
    entityType: r.entityType ?? null,
    entityId: r.entityId ?? null,
    details: (r.details === undefined ? undefined : (sanitize(r.details) as Prisma.InputJsonValue)) ?? undefined,
    error: r.error ? redactPII(r.error).slice(0, 2000) : null,
    durationMs: r.durationMs,
  };
  try {
    const row = await prisma.automationRun.create({ data: { ...data, idempotencyKey: r.idempotencyKey ?? null } });
    if (r.status === 'FAILED') emitToStaff('automation:failed', { id: row.id, summary: row.summary });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) return prisma.automationRun.create({ data });
    logger.error({ err: e }, 'automation run log failed');
    return null;
  }
}
