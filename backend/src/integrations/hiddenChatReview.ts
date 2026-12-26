/**
 * One-time repair: some customers who had asked about a trip were kept out of the lead lists, because only the
 * first message of their chat was checked, or their mail was wrongly marked Invalid. Everyone who wrote to us and
 * is not a lead yet is checked again with all of their messages, a few per run. No message goes out for them.
 */
import type { Channel } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { changeStatus, openLeadFromHistory, type ChatChannel } from '../services/enquiry.service';
import { AUTO_INVALID_NOTE } from './emailLeadReview';
import { isBulkMail, isClearCustomer } from './leadVerifier';

const KEY = 'hiddenChatReview';
const PER_RUN = 25;
const CHANNELS: Channel[] = ['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER'];

export async function reviewHiddenChats(): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const state = (row?.value as { until?: string; after?: string; done?: boolean } | null) ?? {};
  if (state.done) return 0;
  const until = state.until ?? new Date().toISOString();
  const customers = await prisma.customer.findMany({
    where: {
      deletedAt: null,
      createdAt: { lte: new Date(until) },
      bookings: { none: {} },
      enquiries: { none: { deletedAt: null, NOT: { status: 'INVALID', lostNote: { startsWith: AUTO_INVALID_NOTE } } } },
      conversations: { some: { channel: { in: CHANNELS }, messages: { some: { direction: 'INBOUND' } } } },
    },
    orderBy: { id: 'asc' },
    ...(state.after ? { cursor: { id: state.after }, skip: 1 } : {}),
    take: PER_RUN,
    select: {
      id: true,
      enquiries: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true } },
      conversations: {
        where: { channel: { in: CHANNELS } },
        select: { channel: true, messages: { where: { direction: 'INBOUND' }, orderBy: { createdAt: 'desc' }, take: 30, select: { body: true, createdAt: true, html: { select: { html: true } } } } },
      },
    },
  });
  let found = 0;
  for (const c of customers) {
    const asked = c.conversations
      .flatMap((cv) => cv.messages.map((m) => ({ ...m, channel: cv.channel as ChatChannel })))
      .filter((m) => !(m.channel === 'EMAIL' && isBulkMail(m.body, m.html?.html)) && isClearCustomer({ channel: m.channel, text: m.body }))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!asked) continue;
    if (c.enquiries[0]) await changeStatus(c.enquiries[0].id, 'NEW', null);
    else await openLeadFromHistory(c.id, asked.channel, asked.body, asked.createdAt);
    found++;
  }
  const value = { until, done: customers.length < PER_RUN, ...(customers.length ? { after: customers[customers.length - 1].id } : {}) };
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  if (found) logger.info({ found }, 'hidden chats turned into leads');
  return found;
}
