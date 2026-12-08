import { prisma } from '../lib/prisma';
import { getSetting } from '../lib/settings';

const OPEN_STATUSES = ['NEW', 'CONTACTED', 'REQUIREMENT_GATHERED', 'QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING'] as const;
export { OPEN_STATUSES };

/** Picks a consultant for a new enquiry according to Settings → Sales → assignment mode. */
export async function pickAssignee(destinationId?: string | null): Promise<string | null> {
  const { assignmentMode } = await getSetting('sales');
  if (assignmentMode === 'MANUAL') return null;

  const consultants = await prisma.user.findMany({
    where: { isActive: true, deletedAt: null, acceptsLeads: true, role: { key: 'CONSULTANT' } },
    select: { id: true, specialities: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!consultants.length) return null;

  if (assignmentMode === 'DESTINATION_SPECIALIST' && destinationId) {
    const specialists = consultants.filter((c) => c.specialities.includes(destinationId));
    if (specialists.length) {
      const loads = await prisma.enquiry.groupBy({
        by: ['assignedToId'],
        where: { assignedToId: { in: specialists.map((s) => s.id) }, status: { in: [...OPEN_STATUSES] }, deletedAt: null },
        _count: true,
      });
      const load = (id: string) => loads.find((l) => l.assignedToId === id)?._count ?? 0;
      return specialists.sort((a, b) => load(a.id) - load(b.id))[0].id;
    }
  }

  const counter = await prisma.counter.upsert({
    where: { key: 'assign:rr' },
    create: { key: 'assign:rr', value: 1 },
    update: { value: { increment: 1 } },
  });
  return consultants[(counter.value - 1) % consultants.length].id;
}
