import type { Request } from 'express';
import { prisma } from './prisma';
import type { Tx } from './prisma';
import { emitToStaff, emitToUser } from './socket';

export async function audit(
  req: Request | null,
  action: string,
  entity: string,
  entityId?: string | null,
  meta?: Record<string, unknown>,
) {
  await prisma.auditLog.create({
    data: {
      userId: req?.user?.id ?? null,
      action,
      entity,
      entityId: entityId ?? null,
      meta: (meta as object) ?? undefined,
      ip: req?.ip ?? null,
    },
  });
}

export async function logActivity(
  data: {
    type: string;
    title: string;
    enquiryId?: string | null;
    bookingId?: string | null;
    customerId?: string | null;
    userId?: string | null;
    meta?: Record<string, unknown>;
  },
  client: Tx | typeof prisma = prisma,
) {
  const a = await client.activity.create({
    data: { ...data, meta: (data.meta as object) ?? undefined },
  });
  if (data.enquiryId) {
    await client.enquiry.update({ where: { id: data.enquiryId }, data: { lastActivityAt: new Date() } }).catch(() => undefined);
  }
  return a;
}

export async function notify(userId: string, n: { type: string; title: string; body?: string; link?: string }) {
  const row = await prisma.notification.create({ data: { userId, ...n } });
  emitToUser(userId, 'notification', row);
  return row;
}

export { emitToStaff };
