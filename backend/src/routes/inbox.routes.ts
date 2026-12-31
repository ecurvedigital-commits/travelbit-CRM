import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import type { Channel, EnquirySource, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, notFound, badRequest } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { chatUpload } from '../middleware/upload';
import { customerScope } from '../services/scope';
import { officialEmailAccount } from '../integrations/email';
import { markFirstResponse, sendEmailToCustomer, sendSocialToCustomer, sendWhatsAppToCustomer, logCallOrNote, type ChatAttachment } from '../services/messaging.service';
import { fetchWhatsAppMedia } from '../integrations/whatsapp';
import { chatMediaPublicUrl, storeChatFile } from '../services/chatFiles';
import { normalizePhone } from '../lib/phone';
import { nextEnquiryCode } from '../lib/codes';
import { getCredentials } from '../integrations/registry';
import { syncFacebook, syncInstagram, runSyncWithTimeout } from '../integrations/metaSync';
import { syncImapEmails } from '../integrations/emailSync';
import { getSetting } from '../lib/settings';
import { exportText, parseWhatsAppExport, partnerFromFilename, phoneLike } from '../services/waImport';
import { getConversation } from '../services/messaging.service';
import { emitToStaff } from '../lib/socket';
import { replySuggestions } from '../services/automation/workflows/ai';
import { parseMessageAttachment } from '../services/automation/workflows/parser';
import { windowState } from '../services/automation/guardrails';
import { audit } from '../lib/audit';

const r = Router();
r.use(requirePermission('inbox.use'));

/** A template placeholder left in the text (e.g. {{packageName}}) must never reach a customer. */
const noPlaceholders = (t: string) => !/\{\{\s*\w+\s*\}\}/.test(t);
const MESSAGE = z.string().trim().min(1).max(4000).refine(noPlaceholders, 'Replace the {{placeholders}} in the message before sending');

/** WhatsApp number to send from (optional: defaults to the chat's own line). Customer email always goes from the official account. */
const ACCOUNT = z.enum(['whatsapp', 'whatsapp2', 'smtp', 'gmail']);

/** Which channels are connected, and the WhatsApp numbers / email accounts staff can send from. */
r.get(
  '/status',
  ah(async (_req, res) => {
    const [wa1, wa2, smtp, gmail, page, ig] = await Promise.all(
      (['whatsapp', 'whatsapp2', 'smtp', 'gmail', 'meta_leads', 'instagram'] as const).map((p) => getCredentials<Record<string, string>>(p)),
    );
    const company = await getSetting('company');
    const official = await officialEmailAccount();
    const on = (c: typeof wa1) => c?.status === 'CONNECTED';
    const st = (c: typeof wa1) => c?.status ?? 'NOT_CONNECTED';
    const whatsappLines = [
      { key: 'whatsapp', label: wa1?.config.displayNumber || 'WhatsApp number 1', status: st(wa1) },
      { key: 'whatsapp2', label: wa2?.config.displayNumber || 'WhatsApp number 2', status: st(wa2) },
    ].filter((_, i) => i === 0 || !!wa2); // number 2 only once it has been set up
    const emailAccounts = [
      { key: 'smtp', label: smtp?.config.user || 'Email account 1', status: st(smtp) },
      { key: 'gmail', label: gmail?.config.user || 'Email account 2', status: st(gmail) },
    ].filter((_, i) => i === 0 || !!gmail);
    res.json({
      whatsapp: { status: on(wa1) || on(wa2) ? 'CONNECTED' : st(wa1), number: wa1?.config.displayNumber || company.whatsapp },
      whatsappLines,
      email: { status: official?.connected ? 'CONNECTED' : st(official?.account === 'gmail' ? gmail : smtp), address: official?.address ?? company.email },
      /** the only account customer email is sent from */
      emailFrom: official ? { key: official.account, label: official.address, status: official.connected ? 'CONNECTED' : st(official.account === 'gmail' ? gmail : smtp) } : null,
      emailAccounts,
      gmail: { status: st(gmail) },
      messenger: { status: st(page) },
      instagram: { status: on(page) && on(ig) ? 'CONNECTED' : on(page) ? st(ig) : st(page) },
      meta_leads: { status: st(page) },
    });
  }),
);

/**
 * Genuine leads and customers: an enquiry not marked Invalid, a booking, or a chat someone of ours really took part in.
 * Everyone else (a stranger's plain "Hi", promotions) is not listed; searching the name, phone or email finds them.
 */
const ENQUIRY: Prisma.EnquiryWhereInput = { deletedAt: null, isStub: false };
const GENUINE: Prisma.CustomerWhereInput = {
  OR: [
    { enquiries: { some: { ...ENQUIRY, status: { not: 'INVALID' } } } },
    { bookings: { some: {} } },
    {
      enquiries: { none: ENQUIRY },
      conversations: {
        some: {
          messages: {
            some: {
              direction: 'OUTBOUND',
              OR: [{ sentById: { not: null } }, ...['history', 'imported'].map((k) => ({ meta: { path: [k], equals: true } })), { meta: { path: ['sentFrom'], equals: 'whatsapp_business_app' } }, { meta: { path: ['via'], equals: 'meta_app' } }],
            },
          },
        },
      },
    },
  ],
};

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
    const unread = await prisma.conversation.aggregate({ where: { customer: { AND: [customerScope(req), GENUINE] }, unreadCount: { gt: 0 } }, _sum: { unreadCount: true } });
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
  validate(z.object({ text: MESSAGE, subject: z.string().max(200).optional(), templateKey: z.string().optional(), account: ACCOUNT.optional() })),
  ah(async (req, res) => {
    const c = await prisma.conversation.findFirst({ where: { id: req.params.id, customer: customerScope(req) }, include: { customer: true } });
    if (!c) throw notFound('Conversation');
    if (c.channel === 'WHATSAPP' && !c.customer.whatsapp && !c.customer.phone) throw badRequest('This customer has no phone / WhatsApp number');
    if (c.channel === 'EMAIL' && !c.customer.email) throw badRequest('This customer has no email address');
    let result;
    if (c.channel === 'WHATSAPP') result = await sendWhatsAppToCustomer(c.customer, req.body.text, { userId: req.user!.id, templateName: req.body.templateKey, account: req.body.account });
    else if (c.channel === 'EMAIL') result = await sendEmailToCustomer(c.customer, req.body.subject || 'Re: Your TravelBit Holidays enquiry', req.body.text, { userId: req.user!.id, templateName: req.body.templateKey });
    else if (c.channel === 'MESSENGER' || c.channel === 'INSTAGRAM') result = await sendSocialToCustomer(c.customerId, c.channel, req.body.text, { userId: req.user!.id, templateName: req.body.templateKey });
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
 * Facebook lead appears before anyone has replied. Instagram/Facebook tabs hold both direct
 * messages (Instagram DMs / Messenger) and lead-form leads.
 */
const TABS = {
  all: { mediums: ['WHATSAPP', 'EMAIL', 'CALL', 'MESSENGER', 'INSTAGRAM'], sources: [] },
  whatsapp: { mediums: ['WHATSAPP'], sources: ['WHATSAPP', 'WHATSAPP_CLICK'] },
  instagram: { mediums: ['INSTAGRAM'], sources: ['INSTAGRAM'] },
  facebook: { mediums: ['MESSENGER'], sources: ['FACEBOOK', 'META_LEAD_AD'] },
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
    if (tabKey === 'phone') or.push({ phone: { not: null } });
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
    const acct = String(req.query.account || '').trim();
    if (acct && ACCOUNT.safeParse(acct).success) {
      and.push({ conversations: { some: { account: acct } } });
    }

    // the phone tab is the address book (everyone with a number), and a search looks through everyone
    if (tabKey !== 'phone' && !q) and.push(GENUINE);

    const select = {
      id: true,
      name: true,
      phone: true,
      whatsapp: true,
      email: true,
      conversations: {
        where: { channel: { not: 'NOTE' as const } },
        select: { channel: true, unreadCount: true, lastMessageAt: true, messages: { orderBy: { createdAt: 'desc' as const }, take: 1, select: { body: true, direction: true, channel: true, status: true, createdAt: true } } },
      },
      enquiries: {
        where: { deletedAt: null, isStub: false },
        orderBy: { createdAt: 'desc' as const },
        take: 1,
        select: { id: true, code: true, status: true, source: true, packageInterest: true, createdAt: true, assignedTo: { select: { name: true } } },
      },
    };
    // Always fetch unread chats separately too so an older unread message is never dropped by the 500-row cap.
    const [unreadRows, recentRows] = await Promise.all([
      req.query.unread === 'true'
        ? Promise.resolve([])
        : prisma.customer.findMany({
            where: { AND: [...and, { conversations: { some: { unreadCount: { gt: 0 }, channel: { not: 'NOTE' } } } }] },
            select,
            orderBy: { updatedAt: 'desc' },
            take: 200,
          }),
      prisma.customer.findMany({
        where: { AND: and },
        select,
        orderBy: { createdAt: 'desc' },
        take: 500,
      }),
    ]);
    const seen = new Set<string>();
    const rows = [...unreadRows, ...recentRows].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));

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
      // Unread chats always pinned at top (newest first), then read chats (newest first) – like WhatsApp priority view.
      .sort((a, b) => {
        const aUnread = a.unread > 0 ? 1 : 0;
        const bUnread = b.unread > 0 ? 1 : 0;
        if (aUnread !== bUnread) return bUnread - aUnread;
        return (b.lastActivityAt?.getTime() ?? 0) - (a.lastActivityAt?.getTime() ?? 0);
      })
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
        enquiries: {
          where: { deletedAt: null, isStub: false },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, code: true, status: true, source: true, packageInterest: true, travelDate: true, travelDateText: true, package: { select: { name: true } }, destination: { select: { name: true } } },
        },
        conversations: { where: { channel: { not: 'NOTE' } }, select: { channel: true, account: true, lastMessageAt: true } },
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
    // Values for {{placeholders}} when a template is inserted in the composer.
    const e = customer.enquiries[0];
    const company = await getSetting('company');
    const vars = {
      customerName: customer.name.split(' ')[0],
      packageName: e?.package?.name ?? e?.packageInterest ?? e?.destination?.name ?? null,
      travelDate: e?.travelDate ? e.travelDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : (e?.travelDateText ?? null),
      enquiryCode: e?.code ?? null,
      consultantName: req.user!.name?.split(' ')[0] ?? null,
      companyName: company.name?.replace(/\s*Pvt\.?\s*Ltd\.?$/i, '') || 'TravelBit Holidays',
    };
    // Meta's 24-hour customer-service window per chat channel (freeform replies allowed while open)
    const serviceWindow: Record<string, { open: boolean; expiresAt: Date | null; lastInboundAt: Date | null }> = {};
    for (const ch of ['WHATSAPP', 'INSTAGRAM', 'MESSENGER'] as const) {
      const lastIn = latest.find((m) => m.direction === 'INBOUND' && m.channel === ch)?.createdAt ?? null;
      if (!lastIn && !customer.conversations.some((c) => c.channel === ch)) continue;
      serviceWindow[ch] = { ...windowState(lastIn), lastInboundAt: lastIn };
    }
    res.json({ customer, messages: latest.reverse(), vars, serviceWindow });
  }),
);

/** AI reply copilot – drafts only; the consultant edits and sends. */
r.post(
  '/conversations/:id/ai-replies',
  ah(async (req, res) => {
    const conv = await prisma.conversation.findFirst({ where: { id: req.params.id, customer: customerScope(req) }, select: { id: true } });
    if (!conv) throw notFound('Conversation');
    res.json(await replySuggestions({ conversationId: conv.id }, req.user!));
  }),
);
/** AI reads a customer's file (payment screenshot, ID proof, voice note). Suggestions need approval. */
/** Formatted body of an incoming email (shown in a sandboxed frame). */
r.get(
  '/messages/:id/html',
  ah(async (req, res) => {
    const m = await prisma.message.findFirst({ where: { id: req.params.id, conversation: { customer: customerScope(req) } }, select: { html: { select: { html: true } } } });
    if (!m) throw notFound('Message');
    res.json({ html: m.html?.html ?? '' });
  }),
);
r.post(
  '/messages/:id/ai-parse',
  ah(async (req, res) => {
    const m = await prisma.message.findFirst({ where: { id: req.params.id, conversation: { customer: customerScope(req) } }, select: { id: true } });
    if (!m) throw notFound('Message');
    res.json(await parseMessageAttachment(m.id, req.user!.id));
  }),
);
r.post(
  '/customers/:customerId/ai-replies',
  ah(async (req, res) => {
    const c = await prisma.customer.findFirst({ where: { id: req.params.customerId, ...customerScope(req) }, select: { id: true } });
    if (!c) throw notFound('Customer');
    res.json(await replySuggestions({ customerId: c.id }, req.user!));
  }),
);

/** Message a customer on any channel; calls and internal notes are logged, not sent. */
r.post(
  '/start',
  chatUpload.single('file'),
  ah(async (req, res) => {
    const parsed = z
      .object({
        customerId: z.string(),
        channel: z.enum(['WHATSAPP', 'EMAIL', 'MESSENGER', 'INSTAGRAM', 'CALL', 'NOTE']),
        text: z.string().max(4000).optional().default(''),
        subject: z.string().max(200).optional(),
        account: ACCOUNT.optional(),
      })
      .parse(req.body);

    const text = parsed.text.trim();
    if (!noPlaceholders(text)) throw badRequest('Replace the {{placeholders}} in the message before sending');
    const file = req.file;
    if (!text && !file) throw badRequest('Enter a message or attach a file');

    const customer = await prisma.customer.findFirst({ where: { id: parsed.customerId, ...customerScope(req) } });
    if (!customer) throw notFound('Customer');
    const channel = parsed.channel;

    let attachment: ChatAttachment | undefined;
    if (file) {
      const saved = await storeChatFile(file);
      attachment = { buffer: file.buffer, filename: saved.name, mimeType: saved.mimeType, localUrl: saved.url, publicUrl: chatMediaPublicUrl(saved.url) };
    }

    if (channel === 'CALL' || channel === 'NOTE') {
      await logCallOrNote(customer.id, channel, text || `[attachment: ${attachment?.filename}]`, req.user!.id, attachment ? { attachments: [{ type: 'file', url: attachment.localUrl, name: attachment.filename, mimeType: attachment.mimeType }] } : undefined);
      if (channel === 'CALL') await markFirstResponse(customer.id);
      return res.json({ sent: false, status: 'LOGGED' });
    }
    if (channel === 'MESSENGER' || channel === 'INSTAGRAM') {
      const conv = await prisma.conversation.findUnique({ where: { customerId_channel: { customerId: customer.id, channel } } });
      if (!conv?.externalId) throw badRequest(`This customer has not messaged you on ${channel === 'INSTAGRAM' ? 'Instagram' : 'Messenger'}, so you cannot write to them there. Use WhatsApp, email or phone.`);
    }
    if (channel === 'WHATSAPP' && !customer.whatsapp && !customer.phone) throw badRequest('This customer has no phone / WhatsApp number. Add one on the customer profile first.');
    if (channel === 'EMAIL' && !customer.email) throw badRequest('This customer has no email address. Add one on the customer profile first.');
    const result =
      channel === 'WHATSAPP'
        ? await sendWhatsAppToCustomer(customer, text, { userId: req.user!.id, account: parsed.account, attachment })
        : channel === 'EMAIL'
          ? await sendEmailToCustomer(customer, parsed.subject || 'TravelBit Holidays', text, { userId: req.user!.id, chatAttachment: attachment })
          : await sendSocialToCustomer(customer.id, channel, text, { userId: req.user!.id, attachment });
    if (result.sent) await markFirstResponse(customer.id);
    res.json(result);
  }),
);

r.get(
  '/wa-media/:mediaId',
  ah(async (req, res) => {
    const line = typeof req.query.line === 'string' ? req.query.line : undefined;
    // Media ids are not secret: the file must belong to a chat this user may see.
    const mine = await prisma.message.findFirst({ where: { mediaUrl: { startsWith: `/api/inbox/wa-media/${encodeURIComponent(req.params.mediaId)}` }, conversation: { customer: customerScope(req) } }, select: { id: true } });
    if (!mine) throw notFound('Attachment');
    const { buffer, mimeType } = await fetchWhatsAppMedia(req.params.mediaId, line);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buffer);
  }),
);

r.get(
  '/templates',
  ah(async (_req, res) => {
    res.json(await prisma.messageTemplate.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }));
  }),
);

r.post(
  '/sync',
  validate(z.object({ channel: z.enum(['gmail', 'facebook', 'instagram', 'whatsapp']), account: ACCOUNT.optional() })),
  ah(async (req, res) => {
    const { channel, account } = req.body as { channel: 'gmail' | 'facebook' | 'instagram' | 'whatsapp'; account?: 'whatsapp' | 'whatsapp2' | 'smtp' | 'gmail' };
    if (channel === 'gmail') {
      return res.json(
        await runSyncWithTimeout(async () => {
          const targets: ('smtp' | 'gmail')[] = account === 'smtp' || account === 'gmail' ? [account] : ['smtp', 'gmail'];
          const results: Awaited<ReturnType<typeof syncImapEmails>>[] = [];
          for (const t of targets) {
            const c = await getCredentials(t);
            if (c?.status === 'CONNECTED') results.push(await syncImapEmails(t));
          }
          if (!results.length) throw badRequest('No connected email account to sync. Connect Email account 1 or 2 in Settings → Integrations first.');
          const imported = results.reduce((s, r) => s + r.imported, 0);
          const fetched = results.reduce((s, r) => s + r.fetched, 0);
          const leads = results.reduce((s, r) => s + r.newLeads, 0);
          return { ok: true, detail: fetched ? `Synced ${imported} emails (${leads} new leads) from ${fetched} new inbox messages.` : 'No new emails since the last sync.' };
        }),
      );
    }
    if (channel === 'facebook') return res.json(await runSyncWithTimeout(syncFacebook));
    if (channel === 'instagram') return res.json(await runSyncWithTimeout(syncInstagram));
    return res.json({
      ok: false,
      detail: 'WhatsApp Cloud API does not expose pre-webhook chat history via REST. All new messages & leads arrive live once your Meta webhook is connected.',
    });
  }),
);

r.post(
  '/phone-lead',
  validate(
    z.object({
      name: z.string().min(1).max(120),
      phone: z.string().min(6).max(30),
      packageInterest: z.string().max(200).optional(),
      note: z.string().max(2000).optional(),
    }),
  ),
  ah(async (req, res) => {
    const phone = normalizePhone(req.body.phone) || req.body.phone.trim();
    let customer = await prisma.customer.findFirst({ where: { phone } });
    if (!customer) {
      customer = await prisma.customer.create({
        data: { name: req.body.name.trim(), phone },
      });
    }
    const code = await nextEnquiryCode();
    const enq = await prisma.enquiry.create({
      data: {
        code,
        customerId: customer.id,
        source: 'CALL',
        status: 'NEW',
        packageInterest: req.body.packageInterest?.trim() || undefined,
        assignedToId: req.user!.id,
      },
    });
    const noteText = req.body.note?.trim() || `Inbound phone lead${req.body.packageInterest ? ` – ${req.body.packageInterest.trim()}` : ''}`;
    await logCallOrNote(customer.id, 'CALL', noteText, req.user!.id);
    await markFirstResponse(customer.id);
    emitToStaff('enquiry:new', {
      id: enq.id,
      code: enq.code,
      customerName: customer.name,
      phone: customer.phone,
      packageInterest: enq.packageInterest,
      source: enq.source,
      formName: 'Phone Lead',
      createdAt: enq.createdAt,
    });
    emitToStaff('inbox:message', { customerName: customer.name, preview: noteText.slice(0, 80) });
    res.json({ ok: true, customerId: customer.id, code });
  }),
);


// ───────────── Import old WhatsApp chats ("Export chat" .txt / .zip from the phone) ─────────────
function readExport(file: Express.Multer.File | undefined) {
  if (!file) throw badRequest('Choose the exported WhatsApp chat file (.txt or .zip)');
  let text: string;
  try {
    text = exportText(file.buffer, file.originalname);
  } catch (e) {
    throw badRequest((e as Error).message);
  }
  const chat = parseWhatsAppExport(text);
  if (!chat.messages.length) throw badRequest('No messages found. Use WhatsApp → chat → ⋮ → More → Export chat, and upload that file.');
  return chat;
}

/** Step 1: read the file and show who is who, so staff can pick which sender is the business. */
r.post(
  '/import-whatsapp/preview',
  chatUpload.single('file'),
  ah(async (req, res) => {
    const chat = readExport(req.file);
    const partner = partnerFromFilename(req.file!.originalname);
    const names = chat.senders.map((s) => s.name);
    const customerSender = names.find((n) => n === partner) ?? names.find(phoneLike) ?? null;
    const businessSender = names.find((n) => n !== customerSender) ?? null;
    const phoneGuess = [partner, customerSender].map((x) => (x && phoneLike(x) ? normalizePhone(x) : null)).find(Boolean) ?? null;
    res.json({
      total: chat.messages.length,
      from: chat.from,
      to: chat.to,
      senders: chat.senders,
      guess: { businessSender, customerName: partner && !phoneLike(partner) ? partner : null, phone: phoneGuess },
      sample: chat.messages.slice(0, 5).map((m) => ({ at: m.at, sender: m.sender, text: m.text.slice(0, 200) })),
    });
  }),
);

/** Step 2: add the messages to the customer's WhatsApp chat. Re-importing the same file adds nothing twice. */
r.post(
  '/import-whatsapp',
  chatUpload.single('file'),
  ah(async (req, res) => {
    const body = z
      .object({
        phone: z.string().min(6).max(30),
        customerName: z.string().trim().max(120).optional(),
        businessSender: z.string().min(1).max(120),
        line: z.enum(['whatsapp', 'whatsapp2']).optional(),
      })
      .parse(req.body);
    const phone = normalizePhone(body.phone);
    if (!phone) throw badRequest("Enter the customer's WhatsApp number with country code, e.g. +91 98765 43210");
    const chat = readExport(req.file);
    if (!chat.senders.some((s) => s.name === body.businessSender)) throw badRequest('Pick which sender in the file is TravelBit');
    if (chat.messages.length > 20_000) throw badRequest('This chat is too long to import at once (over 20,000 messages)');

    let customer = await prisma.customer.findUnique({ where: { phone } });
    if (customer) {
      const visible = await prisma.customer.count({ where: { id: customer.id, ...customerScope(req) } });
      if (!visible && !customer.deletedAt) throw badRequest('This number belongs to a customer you cannot access');
      if (customer.deletedAt) customer = await prisma.customer.update({ where: { id: customer.id }, data: { deletedAt: null } });
    } else {
      customer = await prisma.customer.create({ data: { name: body.customerName || 'WhatsApp contact', phone, whatsapp: phone, tags: ['whatsapp-import'] } });
    }
    const conv = await getConversation(customer.id, 'WHATSAPP', phone, body.line ?? null);

    const rows = chat.messages.map((m) => {
      const ours = m.sender === body.businessSender;
      return {
        conversationId: conv.id,
        direction: ours ? ('OUTBOUND' as const) : ('INBOUND' as const),
        channel: 'WHATSAPP' as const,
        body: m.text,
        status: ours ? ('SENT' as const) : ('RECEIVED' as const),
        externalId: `waimp:${crypto.createHash('sha256').update(`${phone}|${m.at.toISOString()}|${m.sender}|${m.text}`).digest('hex').slice(0, 40)}`,
        createdAt: m.at,
        meta: { imported: true, sender: m.sender, importedBy: req.user!.id } as Prisma.InputJsonValue,
      };
    });
    let imported = 0;
    for (let i = 0; i < rows.length; i += 1000) imported += (await prisma.message.createMany({ data: rows.slice(i, i + 1000), skipDuplicates: true })).count;
    const last = chat.to && chat.to > conv.lastMessageAt ? chat.to : null;
    if (last) await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: last } });
    await prisma.activity.create({
      data: { type: 'NOTE', title: `Imported ${imported} old WhatsApp messages`, customerId: customer.id, userId: req.user!.id },
    }).catch(() => undefined);
    res.json({ ok: true, imported, skipped: rows.length - imported, customerId: customer.id, conversationId: conv.id });
  }),
);

/** Outbound messages that never left: NOT_SENT, FAILED, or QUEUED and stuck for 15+ minutes. */
const STUCK_QUEUED_MS = 15 * 60_000;
const unsentWhere = (now = new Date()) => ({
  direction: 'OUTBOUND' as const,
  OR: [{ status: { in: ['NOT_SENT', 'FAILED'] as ('NOT_SENT' | 'FAILED')[] } }, { status: 'QUEUED' as const, createdAt: { lt: new Date(now.getTime() - STUCK_QUEUED_MS) } }],
});

// Delete every unsent message with one customer (all channels / lines).
r.delete(
  '/customers/:id/unsent',
  requirePermission('inbox.use'),
  ah(async (req, res) => {
    const visible = await prisma.customer.count({ where: { id: req.params.id, ...customerScope(req) } });
    if (!visible) throw notFound('Customer');
    const convs = await prisma.conversation.findMany({ where: { customerId: req.params.id }, select: { id: true } });
    const ids = convs.map((c) => c.id);
    const { count } = await prisma.message.deleteMany({ where: { conversationId: { in: ids }, ...unsentWhere() } });
    for (const id of ids) {
      const latest = await prisma.message.findFirst({ where: { conversationId: id }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
      if (latest) await prisma.conversation.update({ where: { id }, data: { lastMessageAt: latest.createdAt } });
    }
    if (count) await audit(req, 'MESSAGES_UNSENT_DELETED', 'Customer', req.params.id, { count });
    res.json({ ok: true, deleted: count });
  }),
);

r.delete(
  '/messages/:id',
  requirePermission('inbox.use'),
  ah(async (req, res) => {
    const msg = await prisma.message.findUnique({ where: { id: req.params.id }, include: { conversation: { select: { id: true, customerId: true } } } });
    if (!msg) throw notFound('Message');
    const visible = await prisma.customer.count({ where: { id: msg.conversation.customerId, ...customerScope(req) } });
    if (!visible) throw notFound('Message');
    await prisma.message.delete({ where: { id: msg.id } });
    const latest = await prisma.message.findFirst({ where: { conversationId: msg.conversation.id }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    if (latest) await prisma.conversation.update({ where: { id: msg.conversation.id }, data: { lastMessageAt: latest.createdAt } });
    res.json({ ok: true });
  }),
);

export default r;
