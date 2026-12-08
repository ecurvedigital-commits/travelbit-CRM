import { Router } from 'express';
import { z } from 'zod';
import type { Channel, EnquirySource, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, notFound, badRequest } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { customerScope } from '../services/scope';
import { markFirstResponse, sendEmailToCustomer, sendWhatsAppToCustomer, logCallOrNote } from '../services/messaging.service';
import { getCredentials } from '../integrations/registry';
import { getSetting } from '../lib/settings';

const r = Router();
r.use(requirePermission('inbox.use'));

r.get(
  '/status',
  ah(async (_req, res) => {
    const [wa, smtp, ivr, meta] = await Promise.all([
      getCredentials('whatsapp'),
      getCredentials('smtp'),
      getCredentials('ivr'),
      getCredentials('meta_leads'),
    ]);
    const company = await getSetting('company');
    res.json({
      whatsapp: { status: wa?.status ?? 'NOT_CONNECTED', number: company.whatsapp },
      email: { status: smtp?.status ?? 'NOT_CONNECTED', address: company.email },
      ivr: { status: ivr?.status ?? 'NOT_CONNECTED', number: company.tollFree },
      meta_leads: { status: meta?.status ?? 'NOT_CONNECTED' },
    });
  }),
);

r.get(
  '/conversations',
  ah(async (req, res) => {
    const where: Prisma.ConversationWhereInput = { customer: customerScope(req), channel: { not: 'NOTE' } };
    if (req.query.channel) where.channel = String(req.query.channel) as never;
    if (req.query.unread === 'true') where.unreadCount = { gt: 0 };
    if (req.query.q) where.customer = { AND: [customerScope(req), { OR: [{ name: { contains: String(req.query.q), mode: 'insensitive' } }, { phone: { contains: String(req.query.q).replace(/\D/g, '') || String(req.query.q) } }] }] };
    const items = await prisma.conversation.findMany({
      where,
      include: { customer: { select: { id: true, name: true, phone: true, email: true } }, messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: { lastMessageAt: 'desc' },
      take: 200,
    });
    const unread = await prisma.conversation.aggregate({ where: { customer: customerScope(req), unreadCount: { gt: 0 } }, _sum: { unreadCount: true } });
    res.json({ items, unreadTotal: unread._sum.unreadCount ?? 0 });
  }),
);

r.get(
  '/conversations/:id',
  ah(async (req, res) => {
    const c = await prisma.conversation.findFirst({
      where: { id: req.params.id, customer: customerScope(req) },
      include: {
        customer: { include: { enquiries: { where: { deletedAt: null, isStub: false }, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, code: true, status: true, packageInterest: true } } } },
        messages: { orderBy: { createdAt: 'asc' }, take: 500, include: { sentBy: { select: { name: true } } } },
      },
    });
    if (!c) throw notFound('Conversation');
    if (c.unreadCount) await prisma.conversation.update({ where: { id: c.id }, data: { unreadCount: 0 } });
    res.json(c);
  }),
);

r.post(
  '/conversations/:id/reply',
  validate(z.object({ text: z.string().min(1).max(4000), subject: z.string().max(200).optional(), templateKey: z.string().optional() })),
  ah(async (req, res) => {
    const c = await prisma.conversation.findFirst({ where: { id: req.params.id, customer: customerScope(req) }, include: { customer: true } });
    if (!c) throw notFound('Conversation');
    if (c.channel === 'WHATSAPP' && !c.customer.whatsapp && !c.customer.phone) throw badRequest('This customer has no phone / WhatsApp number');
    if (c.channel === 'EMAIL' && !c.customer.email) throw badRequest('This customer has no email address');
    let result;
    if (c.channel === 'WHATSAPP') result = await sendWhatsAppToCustomer(c.customer, req.body.text, { userId: req.user!.id, templateName: req.body.templateKey });
    else if (c.channel === 'EMAIL') result = await sendEmailToCustomer(c.customer, req.body.subject || 'Re: Your TravelBit Holidays enquiry', req.body.text, { userId: req.user!.id, templateName: req.body.templateKey });
    else if (c.channel === 'CALL') {
      await logCallOrNote(c.customerId, 'CALL', req.body.text, req.user!.id);
      return res.json({ sent: false, status: 'LOGGED' });
    } else throw badRequest('Replies are not supported on this channel');
    if (result.sent) await markFirstResponse(c.customerId);
    res.json(result);
  }),
);

// ───────────── Channel workspace (sidebar "Connected Channels") ─────────────
/**
 * A tab groups the customers to chat with for one channel: everyone with a conversation on
 * that medium, plus every lead whose enquiry came from that source, so a fresh Instagram or
 * Facebook lead appears before anyone has replied. Instagram/Facebook leads arrive through
 * lead forms (no DM integration), so staff reply to them on WhatsApp, email or phone.
 */
const TABS = {
  all: { mediums: ['WHATSAPP', 'EMAIL', 'CALL'], sources: [] },
  whatsapp: { mediums: ['WHATSAPP'], sources: ['WHATSAPP', 'WHATSAPP_CLICK'] },
  instagram: { mediums: [], sources: ['INSTAGRAM'] },
  facebook: { mediums: [], sources: ['FACEBOOK', 'META_LEAD_AD'] },
  gmail: { mediums: ['EMAIL'], sources: ['EMAIL'] },
  phone: { mediums: ['CALL'], sources: ['CALL', 'MISSED_CALL'] },
} as const satisfies Record<string, { mediums: readonly Channel[]; sources: readonly EnquirySource[] }>;
type TabKey = keyof typeof TABS;

r.get(
  '/contacts',
  ah(async (req, res) => {
    const tabKey = (String(req.query.tab || 'all') in TABS ? String(req.query.tab || 'all') : 'all') as TabKey;
    const tab = TABS[tabKey];
    const or: Prisma.CustomerWhereInput[] = [];
    if (tab.mediums.length) or.push({ conversations: { some: { channel: { in: [...tab.mediums] } } } });
    if (tab.sources.length) or.push({ enquiries: { some: { source: { in: [...tab.sources] }, deletedAt: null, isStub: false } } });
    const and: Prisma.CustomerWhereInput[] = [customerScope(req), { OR: or }];
    const q = String(req.query.q || '').trim();
    if (q) {
      const digits = q.replace(/\D/g, '');
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          ...(digits.length >= 4 ? [{ phone: { contains: digits.slice(-10) } }] : []),
        ],
      });
    }
    if (req.query.unread === 'true') and.push({ conversations: { some: { unreadCount: { gt: 0 } } } });

    const rows = await prisma.customer.findMany({
      where: { AND: and },
      select: {
        id: true,
        name: true,
        phone: true,
        whatsapp: true,
        email: true,
        conversations: {
          where: { channel: { not: 'NOTE' } },
          select: { channel: true, unreadCount: true, lastMessageAt: true, messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { body: true, direction: true, channel: true, status: true, createdAt: true } } },
        },
        enquiries: {
          where: { deletedAt: null, isStub: false },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, code: true, status: true, source: true, packageInterest: true, createdAt: true, assignedTo: { select: { name: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });

    const items = rows
      .map(({ conversations, enquiries, ...c }) => {
        const lastMessage = conversations
          .map((cv) => cv.messages[0])
          .filter(Boolean)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
        const enquiry = enquiries[0] ?? null;
        const times = [lastMessage?.createdAt, enquiry?.createdAt].filter((d): d is Date => !!d).map((d) => d.getTime());
        return {
          customer: c,
          enquiry,
          lastMessage,
          unread: conversations.reduce((s, cv) => s + cv.unreadCount, 0),
          lastActivityAt: times.length ? new Date(Math.max(...times)) : null,
        };
      })
      .sort((a, b) => (b.lastActivityAt?.getTime() ?? 0) - (a.lastActivityAt?.getTime() ?? 0))
      .slice(0, 200);
    res.json({ tab: tabKey, items });
  }),
);

/** One customer's whole history across WhatsApp, email, calls and internal notes. */
r.get(
  '/customers/:customerId/thread',
  ah(async (req, res) => {
    const customer = await prisma.customer.findFirst({
      where: { id: req.params.customerId, ...customerScope(req) },
      select: {
        id: true,
        name: true,
        phone: true,
        whatsapp: true,
        email: true,
        city: true,
        enquiries: { where: { deletedAt: null, isStub: false }, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, code: true, status: true, source: true, packageInterest: true } },
      },
    });
    if (!customer) throw notFound('Customer');
    const latest = await prisma.message.findMany({
      where: { conversation: { customerId: customer.id } },
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: { sentBy: { select: { name: true } } },
    });
    await prisma.conversation.updateMany({ where: { customerId: customer.id, unreadCount: { gt: 0 } }, data: { unreadCount: 0 } });
    res.json({ customer, messages: latest.reverse() });
  }),
);

/** Message a customer on any channel; calls and internal notes are logged, not sent. */
r.post(
  '/start',
  validate(z.object({ customerId: z.string(), channel: z.enum(['WHATSAPP', 'EMAIL', 'CALL', 'NOTE']), text: z.string().trim().min(1).max(4000), subject: z.string().max(200).optional() })),
  ah(async (req, res) => {
    const customer = await prisma.customer.findFirst({ where: { id: req.body.customerId, ...customerScope(req) } });
    if (!customer) throw notFound('Customer');
    const channel = req.body.channel as 'WHATSAPP' | 'EMAIL' | 'CALL' | 'NOTE';
    if (channel === 'CALL' || channel === 'NOTE') {
      await logCallOrNote(customer.id, channel, req.body.text, req.user!.id);
      if (channel === 'CALL') await markFirstResponse(customer.id);
      return res.json({ sent: false, status: 'LOGGED' });
    }
    if (channel === 'WHATSAPP' && !customer.whatsapp && !customer.phone) throw badRequest('This customer has no phone / WhatsApp number. Add one on the customer profile first.');
    if (channel === 'EMAIL' && !customer.email) throw badRequest('This customer has no email address. Add one on the customer profile first.');
    const result =
      channel === 'WHATSAPP'
        ? await sendWhatsAppToCustomer(customer, req.body.text, { userId: req.user!.id })
        : await sendEmailToCustomer(customer, req.body.subject || 'TravelBit Holidays', req.body.text, { userId: req.user!.id });
    if (result.sent) await markFirstResponse(customer.id);
    res.json(result);
  }),
);

r.get(
  '/templates',
  ah(async (_req, res) => {
    res.json(await prisma.messageTemplate.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }));
  }),
);

export default r;
