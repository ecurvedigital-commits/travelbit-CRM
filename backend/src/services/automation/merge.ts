/**
 * Safe merge of a duplicate customer into the existing one (e.g. an Instagram contact who
 * replies with a phone number that already belongs to a customer). Everything moves in one
 * transaction; a chat on a channel both already have is folded into the target's chat. The
 * source customer is soft-deleted with a note, never hard-deleted.
 */
import { prisma } from '../../lib/prisma';
import { logActivity } from '../../lib/audit';

export async function mergeCustomerInto(sourceId: string, targetId: string) {
  if (sourceId === targetId) return;
  await prisma.$transaction(async (tx) => {
    const [src, dst] = await Promise.all([tx.customer.findUniqueOrThrow({ where: { id: sourceId } }), tx.customer.findUniqueOrThrow({ where: { id: targetId } })]);
    const convs = await tx.conversation.findMany({ where: { customerId: sourceId } });
    for (const c of convs) {
      const same = await tx.conversation.findUnique({ where: { customerId_channel: { customerId: targetId, channel: c.channel } } });
      if (same) {
        await tx.message.updateMany({ where: { conversationId: c.id }, data: { conversationId: same.id } });
        await tx.conversation.update({ where: { id: same.id }, data: { unreadCount: same.unreadCount + c.unreadCount, lastMessageAt: same.lastMessageAt > c.lastMessageAt ? same.lastMessageAt : c.lastMessageAt, externalId: same.externalId ?? c.externalId } });
        await tx.conversation.delete({ where: { id: c.id } });
      } else {
        await tx.conversation.update({ where: { id: c.id }, data: { customerId: targetId } });
      }
    }
    const move = { where: { customerId: sourceId }, data: { customerId: targetId } };
    await tx.enquiry.updateMany(move);
    await tx.booking.updateMany(move);
    await tx.followUp.updateMany(move);
    await tx.activity.updateMany(move);
    await tx.document.updateMany(move);
    await tx.traveller.updateMany(move);
    await tx.review.updateMany(move);
    await tx.customer.update({
      where: { id: targetId },
      data: {
        email: dst.email ?? src.email,
        tags: [...new Set([...dst.tags, ...src.tags])],
        lastInboundAt: [dst.lastInboundAt, src.lastInboundAt].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
      },
    });
    await tx.customer.update({ where: { id: sourceId }, data: { deletedAt: new Date(), notes: `${src.notes ? src.notes + '\n' : ''}Merged into customer ${targetId} (same phone number) by automation.`.slice(0, 4000) } });
    await logActivity({ type: 'MERGED', title: `Duplicate contact "${src.name}" merged into this customer (matched phone number)`, customerId: targetId, meta: { sourceId } }, tx);
  });
}
