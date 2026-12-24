/** Staff-facing side effects of automations: tasks, notifications and timeline entries. */
import type { FollowUpType, RoleKey } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { notify } from '../../lib/audit';
import { emitToStaff } from '../../lib/socket';

export async function usersWithRoles(roles: RoleKey[]) {
  return prisma.user.findMany({ where: { isActive: true, deletedAt: null, role: { key: { in: roles } } }, select: { id: true, name: true, email: true, phone: true, whatsapp: true } });
}

export const managerIds = async () => (await usersWithRoles(['SALES_MANAGER', 'ADMIN', 'SUPER_ADMIN'])).map((u) => u.id);

export async function notifyUsers(userIds: (string | null | undefined)[], n: { type: string; title: string; body?: string; link?: string }) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  for (const id of ids) await notify(id, n).catch(() => undefined);
  return ids.length;
}

/**
 * Timeline entry written by an automation. Unlike logActivity it does not bump
 * Enquiry.lastActivityAt, so an automated message never counts as a human touch
 * for SLA / untouched-lead escalation.
 */
export async function automationActivity(data: { title: string; type?: string; enquiryId?: string | null; bookingId?: string | null; customerId?: string | null; meta?: Record<string, unknown> }) {
  const a = await prisma.activity.create({
    data: { type: data.type ?? 'AUTOMATION', title: data.title.slice(0, 500), enquiryId: data.enquiryId ?? null, bookingId: data.bookingId ?? null, customerId: data.customerId ?? null, meta: (data.meta as object) ?? undefined },
  });
  if (data.enquiryId) emitToStaff('enquiry:updated', { id: data.enquiryId });
  return a;
}

/** Who a task goes to when no one is named: the assignee / consultant, else a manager / admin. */
export async function fallbackAssignee(preferred: (string | null | undefined)[]): Promise<string | null> {
  for (const id of preferred) {
    if (!id) continue;
    const u = await prisma.user.findFirst({ where: { id, isActive: true, deletedAt: null }, select: { id: true } });
    if (u) return u.id;
  }
  const m = await prisma.user.findFirst({ where: { isActive: true, deletedAt: null, role: { key: { in: ['SALES_MANAGER', 'ADMIN', 'SUPER_ADMIN'] } } }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  return m?.id ?? null;
}

export async function createTask(t: {
  assignedToId: string | null;
  title: string;
  notes?: string;
  dueAt: Date;
  type?: FollowUpType;
  enquiryId?: string | null;
  bookingId?: string | null;
  customerId?: string | null;
}) {
  if (!t.assignedToId) return null;
  const f = await prisma.followUp.create({
    data: {
      assignedToId: t.assignedToId,
      title: t.title.slice(0, 200),
      notes: t.notes?.slice(0, 2000),
      dueAt: t.dueAt,
      type: t.type ?? 'CALL',
      enquiryId: t.enquiryId ?? null,
      bookingId: t.bookingId ?? null,
      customerId: t.customerId ?? null,
    },
  });
  if (t.enquiryId) {
    const e = await prisma.enquiry.findUnique({ where: { id: t.enquiryId }, select: { nextFollowUpAt: true } });
    if (!e?.nextFollowUpAt || e.nextFollowUpAt > t.dueAt || e.nextFollowUpAt < new Date()) {
      await prisma.enquiry.update({ where: { id: t.enquiryId }, data: { nextFollowUpAt: t.dueAt } });
    }
  }
  return f;
}
