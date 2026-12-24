/**
 * Human-in-the-loop approvals. AI suggestions (payment screenshots, ID proofs) and gated
 * actions (supplier requests, invoices, rules with requireApproval) wait here; nothing that
 * touches the ledger or traveller records happens until a person approves it.
 */
import type { AutomationApproval, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { badRequest, notFound } from '../../lib/http';
import { emitToStaff } from '../../lib/socket';
import { sanitize } from './log';

export type ApprovalHandler = (ap: AutomationApproval, reviewerId: string, edits?: Record<string, unknown>) => Promise<{ summary: string; result?: unknown }>;
const handlers = new Map<string, ApprovalHandler>();
export const registerApprovalHandler = (kind: string, h: ApprovalHandler) => handlers.set(kind, h);

export async function createApproval(a: { kind: string; entityType: string; entityId: string; title: string; payload: Record<string, unknown> }) {
  // one open approval per kind + entity + source key
  const sourceKey = typeof a.payload.scheduledKey === 'string' ? a.payload.scheduledKey : typeof a.payload.sourceKey === 'string' ? a.payload.sourceKey : null;
  if (sourceKey) {
    const open = await prisma.automationApproval.findFirst({ where: { kind: a.kind, entityType: a.entityType, entityId: a.entityId, status: 'PENDING', payload: { path: [a.payload.scheduledKey ? 'scheduledKey' : 'sourceKey'], equals: sourceKey } } });
    if (open) return open;
  }
  const row = await prisma.automationApproval.create({
    data: { kind: a.kind, entityType: a.entityType, entityId: a.entityId, title: a.title.slice(0, 300), payload: sanitize(a.payload) as Prisma.InputJsonValue },
  });
  emitToStaff('automation:approval', { id: row.id, kind: row.kind, title: row.title });
  return row;
}

export async function decideApproval(id: string, reviewerId: string, approve: boolean, note?: string, edits?: Record<string, unknown>) {
  // claim it first so two people clicking at once cannot both apply it
  const claimed = await prisma.automationApproval.updateMany({ where: { id, status: 'PENDING' }, data: { status: approve ? 'APPROVED' : 'REJECTED', reviewedById: reviewerId, reviewedAt: new Date(), note: note?.slice(0, 1000) } });
  const ap = await prisma.automationApproval.findUnique({ where: { id } });
  if (!ap) throw notFound('Approval');
  if (!claimed.count) throw badRequest(`This item was already ${ap.status.toLowerCase()}`);
  if (!approve) return { approval: ap, summary: 'Rejected' };
  const h = handlers.get(ap.kind);
  if (!h) return { approval: ap, summary: 'Approved (no automatic action for this kind)' };
  try {
    const r = await h(ap, reviewerId, edits);
    return { approval: ap, ...r };
  } catch (e) {
    // the action failed: put it back so it can be fixed and approved again
    await prisma.automationApproval.update({ where: { id }, data: { status: 'PENDING', reviewedById: null, reviewedAt: null, note: `Approval failed: ${(e as Error).message}`.slice(0, 1000) } });
    throw e;
  }
}
