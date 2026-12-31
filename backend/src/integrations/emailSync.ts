/**
 * Email inbox sync over IMAP for the two email accounts (smtp = account 1, gmail = account 2).
 *
 * - Runs every few minutes from the job scheduler and on "Sync" in Settings / Inbox.
 * - Incremental: remembers the last IMAP UID per account, so each mail is read once.
 * - Only real people become leads. Newsletters, OTPs, bank alerts, no-reply senders,
 *   bounces, staff and suppliers are skipped.
 * - Enquiry mails our own websites and landing pages send to us become leads of the customer in them.
 */
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { storableHtml } from '../lib/emailHtml';
import { getCredentials } from './registry';
import { deriveImapHost, officialEmailAccount } from './email';
import { isBulkMail } from './leadVerifier';
import { reviewOldEmailLeads } from './emailLeadReview';
import { isOwnSender, parseWebsiteLead, websiteLeadRef, type WebsiteLead } from './websiteLeadMail';
import { getConversation } from '../services/messaging.service';
import { createEnquiryFromSubmission, handleInboundEmail } from '../services/enquiry.service';
import { onInboundMessage } from '../services/automation';
import { storeChatFile } from '../services/chatFiles';
import { cleanName } from '../services/files/types';
import { emitToStaff } from '../lib/socket';
import { normalizePhone } from '../lib/phone';

interface SmtpConfig {
  host: string;
  port: string;
  user: string;
  pass: string;
  from: string;
}

type Account = 'smtp' | 'gmail';
const FIRST_RUN = 30;
const PER_RUN = 100;
const HTML_BACKFILL = 25;
const MAX_MAIL_FILES = 20;
const MAX_MAIL_FILE = 25 * 1024 * 1024;
const BLOCKED_MAIL_FILE = /\.(exe|bat|cmd|com|msi|sh|ps1|vbs|vbe|js|jse|wsf|hta|lnk|jar|dll|scr|pif)$/i;

const AUTOMATED_SENDER =
  /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?|notify|alerts?|security|digest|newsletter|news|updates?|info-noreply|marketing|promotions?|offers?|billing|invoice|statements?|support-noreply|accounts?-noreply)([+._-].*)?@/i;
const AUTOMATED_DOMAIN =
  /@([a-z0-9-]+\.)*(facebookmail\.com|instagram\.com|linkedin\.com|google\.com|accounts\.google\.com|youtube\.com|amazonses\.com|sendgrid\.net|mailchimp\.com|mcsv\.net|hubspot(email)?\.(com|net)|zoho(mail)?\.com|razorpay\.com|paytm\.com|phonepe\.com|hostinger\.com|github\.com|supabase\.(io|com)|meta\.com|quora\.com|makemytrip\.com|goibibo\.com|cleartrip\.com|angelone\.in|angelbroking\.com|twitter\.com|x\.com)$/i;

/** Why a mail is not a customer enquiry, or null when it looks like a real person writing. */
export function skipReason(mail: Pick<ParsedMail, 'headers' | 'subject'>, from: string): string | null {
  const h = mail.headers;
  if (h.has('list') || h.has('list-unsubscribe') || h.has('list-id')) return 'mailing list';
  const precedence = String(h.get('precedence') ?? '').toLowerCase();
  if (['bulk', 'list', 'junk', 'auto_reply'].includes(precedence)) return 'bulk';
  const auto = String(h.get('auto-submitted') ?? '').toLowerCase();
  if (auto && auto !== 'no') return 'auto-submitted';
  if (h.has('x-autoreply') || h.has('x-autorespond')) return 'auto-reply';
  if (AUTOMATED_SENDER.test(from)) return 'automated sender';
  if (AUTOMATED_DOMAIN.test(from)) return 'automated domain';
  const subject = mail.subject ?? '';
  if (/\*{3}\s*spam|\b(otp|one[- ]time password|verification code|password reset|delivery status notification|undeliverable|out of office|automatic reply)\b/i.test(subject))
    return 'automated subject';
  return null;
}

function bodyText(mail: ParsedMail): string {
  let text = mail.text ?? '';
  if (!text && typeof mail.html === 'string') text = mail.html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  // Drop the quoted history of a reply ("On ... wrote:" and "> " lines).
  const cut = text.search(/\n\s*On .{5,200}wrote:\s*\n|\n-{2,}\s*Original Message\s*-{2,}|\n_{5,}\s*\nFrom:/i);
  if (cut > 0) text = text.slice(0, cut);
  return text
    .split('\n')
    .filter((l) => !l.trim().startsWith('>'))
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 3000);
}

const cursorKey = (account: Account) => `emailSync:${account}`;

async function readCursor(account: Account): Promise<{ uidValidity: string; lastUid: number } | null> {
  const row = await prisma.setting.findUnique({ where: { key: cursorKey(account) } });
  const v = row?.value as { uidValidity?: string; lastUid?: number } | undefined;
  return v?.uidValidity && typeof v.lastUid === 'number' ? { uidValidity: v.uidValidity, lastUid: v.lastUid } : null;
}

async function writeCursor(account: Account, uidValidity: string, lastUid: number) {
  const value = { uidValidity, lastUid };
  await prisma.setting.upsert({ where: { key: cursorKey(account) }, create: { key: cursorKey(account), value }, update: { value } });
}

/** Addresses that must never turn into leads: the mailboxes themselves, staff and suppliers. */
async function internalAddresses(): Promise<Set<string>> {
  const [users, suppliers] = await Promise.all([
    prisma.user.findMany({ select: { email: true } }),
    prisma.supplier.findMany({ where: { email: { not: null } }, select: { email: true } }),
  ]);
  const set = new Set<string>();
  for (const r of [...users, ...suppliers]) if (r.email) set.add(r.email.toLowerCase());
  for (const acc of ['smtp', 'gmail'] as const) {
    const c = await getCredentials<SmtpConfig>(acc);
    if (c?.config?.user) set.add(c.config.user.toLowerCase());
    const from = c?.config?.from?.match(/[^<\s]+@[^>\s]+/)?.[0];
    if (from) set.add(from.toLowerCase());
  }
  return set;
}

export interface EmailSyncResult {
  account: Account;
  fetched: number;
  imported: number;
  newLeads: number;
  skipped: number;
}

/** Pulls new mail from INBOX into the CRM Inbox, opening leads only for real enquiries. */
export async function syncImapEmails(account: Account): Promise<EmailSyncResult> {
  const creds = await getCredentials<SmtpConfig>(account);
  if (!creds?.config?.host || !creds.config.user || !creds.config.pass) {
    throw new Error(`${account === 'gmail' ? 'Email account 2' : 'Email account 1'} is not configured`);
  }

  const client = new ImapFlow({
    host: deriveImapHost(creds.config.host),
    port: 993,
    secure: true,
    auth: { user: creds.config.user, pass: creds.config.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
  client.on('error', (err) => logger.warn({ err, account }, 'imap connection error'));

  const res: EmailSyncResult = { account, fetched: 0, imported: 0, newLeads: 0, skipped: 0 };
  const internal = await internalAddresses();

  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const box = client.mailbox && typeof client.mailbox === 'object' ? client.mailbox : null;
      if (!box || !box.exists) return res;
      await importEarlierWebsiteLeads(client, account, internal, res).catch((err) => logger.warn({ err, account }, 'earlier website leads could not be read'));
      await backfillHtml(client, account).catch((err) => logger.warn({ err, account }, 'email formatting backfill failed'));
      const uidValidity = String(box.uidValidity);
      const cursor = await readCursor(account);

      let range: string;
      let useUid = true;
      if (cursor && cursor.uidValidity === uidValidity) {
        if (box.uidNext && box.uidNext <= cursor.lastUid + 1) return res;
        range = `${cursor.lastUid + 1}:*`;
      } else {
        range = `${Math.max(1, box.exists - FIRST_RUN + 1)}:*`;
        useUid = false;
      }

      let lastUid = cursor?.uidValidity === uidValidity ? cursor.lastUid : 0;
      for await (const msg of client.fetch(range, { uid: true, source: true, envelope: true }, { uid: useUid })) {
        if (cursor && msg.uid <= cursor.lastUid) continue; // "N:*" always returns the newest mail
        if (res.fetched >= PER_RUN) break;
        res.fetched++;
        lastUid = Math.max(lastUid, msg.uid);
        try {
          const outcome = await importMessage(account, msg.uid, msg.source, internal);
          if (outcome === 'skipped') res.skipped++;
          else {
            res.imported++;
            if (outcome === 'lead') res.newLeads++;
          }
        } catch (err) {
          res.skipped++;
          logger.warn({ err, account, uid: msg.uid }, 'email import failed');
        }
      }
      if (lastUid) await writeCursor(account, uidValidity, lastUid);
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
  return res;
}

const WEBSITE_LEAD_DAYS = 30;

/** Once per mailbox: website enquiries of the last 30 days that were skipped before the CRM could read them. */
async function importEarlierWebsiteLeads(client: ImapFlow, account: Account, internal: Set<string>, res: EmailSyncResult) {
  const key = `websiteLeadImport:${account}`;
  if (await prisma.setting.findUnique({ where: { key } })) return;
  const uids = await client.search({ subject: 'TBH-', since: new Date(Date.now() - WEBSITE_LEAD_DAYS * 86_400_000) }, { uid: true });
  for (const uid of Array.isArray(uids) ? uids : []) {
    const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
    if (!msg || !msg.source) continue;
    try {
      const mail = await simpleParser(msg.source);
      const from = mail.from?.value?.[0]?.address?.trim().toLowerCase();
      const lead = from && isOwnSender(from, internal) ? parseWebsiteLead(mail.subject, mail.html) : null;
      if (lead && (await importWebsiteLead(lead, mail)) === 'lead') {
        res.imported++;
        res.newLeads++;
      }
    } catch (err) {
      logger.warn({ err, account, uid }, 'earlier website lead not imported');
    }
  }
  await prisma.setting.create({ data: { key, value: { at: new Date().toISOString() } } });
}

/** Opens (or adds to) the lead of the customer named in a website enquiry mail and shows the mail in their chat. */
async function importWebsiteLead(lead: WebsiteLead, mail: ParsedMail): Promise<'skipped' | 'message' | 'lead'> {
  const externalId = `website-lead:${lead.ref}`; // the same enquiry can reach both mailboxes
  if (await prisma.message.findUnique({ where: { externalId }, select: { id: true } })) return 'skipped';
  const receivedAt = mail.date && !Number.isNaN(mail.date.getTime()) && mail.date <= new Date() ? mail.date : new Date();
  const old = Date.now() - receivedAt.getTime() > 3_600_000;
  const phone = normalizePhone(lead.sub.phoneRaw);
  if (old) {
    // entered by hand or received another way in the meantime
    const who = [...(phone ? [{ phone }] : []), ...(lead.sub.email ? [{ email: lead.sub.email }] : [])];
    if (who.length && (await prisma.enquiry.count({ where: { customer: { OR: who }, createdAt: { gte: new Date(receivedAt.getTime() - 600_000) } } }))) return 'skipped';
  }
  const out = await createEnquiryFromSubmission(lead.sub, {}, { rawPayload: lead.payload, sourceOverride: lead.source, receivedAt, silent: old });
  if (!out.customerId) return 'skipped';
  const account = (await officialEmailAccount())?.account ?? 'smtp';
  const conv = await getConversation(out.customerId, 'EMAIL', lead.sub.email, account);
  const html = storableHtml(mail.html);
  await prisma.message.create({
    data: {
      conversationId: conv.id,
      direction: 'INBOUND',
      channel: 'EMAIL',
      body: lead.text,
      status: 'RECEIVED',
      externalId,
      createdAt: receivedAt,
      meta: { subject: `${lead.sub.packageInterest ?? 'Tour'} enquiry – TravelBit Holidays`, from: lead.sub.email ?? mail.from?.value?.[0]?.address, account, synced: true, websiteLead: lead.ref, ...(html ? { html: true } : {}) },
      html: { create: { html } },
    },
  });
  await prisma.conversation.update({ where: { id: conv.id }, data: { unreadCount: { increment: 1 }, ...(receivedAt > conv.lastMessageAt || conv.createdAt > receivedAt ? { lastMessageAt: receivedAt } : {}) } });
  emitToStaff('inbox:message', { conversationId: conv.id });
  return out.merged ? 'message' : 'lead';
}

/** Emails imported before formatting was kept: fetch them once more, a few per run, newest first. */
async function backfillHtml(client: ImapFlow, account: Account) {
  const rows = await prisma.message.findMany({
    where: { channel: 'EMAIL', direction: 'INBOUND', html: null, externalId: { startsWith: '<' }, meta: { path: ['account'], equals: account } },
    orderBy: { createdAt: 'desc' },
    take: HTML_BACKFILL,
    select: { id: true, externalId: true, meta: true },
  });
  for (const row of rows) {
    const uids = await client.search({ header: { 'message-id': row.externalId! } }, { uid: true });
    const msg = Array.isArray(uids) && uids.length ? await client.fetchOne(String(uids[0]), { source: true }, { uid: true }) : null;
    const html = msg && msg.source ? storableHtml((await simpleParser(msg.source)).html) : '';
    // an empty row marks the mail as looked at (plain text, or no longer in the mailbox)
    await prisma.messageHtml.create({ data: { messageId: row.id, html } });
    if (html) await prisma.message.update({ where: { id: row.id }, data: { meta: { ...((row.meta as Prisma.JsonObject) ?? {}), html: true } } });
  }
}

/** Keeps the files of a mail so they can be opened in the CRM. What may not or cannot be stored stays as a name. */
async function storeAttachments(mail: ParsedMail): Promise<(string | { type: string; url: string; name: string; mimeType: string; size: number })[]> {
  const out: Awaited<ReturnType<typeof storeAttachments>> = [];
  for (const a of mail.attachments.filter((x) => !x.related)) {
    const name = cleanName(a.filename ?? 'attachment');
    if (out.length >= MAX_MAIL_FILES || a.size > MAX_MAIL_FILE || BLOCKED_MAIL_FILE.test(name)) {
      out.push(name);
      continue;
    }
    try {
      const f = await storeChatFile({ originalname: name, mimetype: a.contentType, buffer: a.content });
      const kind = f.mimeType.split('/')[0];
      out.push({ type: ['image', 'audio', 'video'].includes(kind) ? kind : 'file', url: f.url, name: f.name, mimeType: f.mimeType, size: f.size });
    } catch (e) {
      logger.warn({ err: e }, 'mail attachment not stored');
      out.push(name);
    }
  }
  return out;
}

async function importMessage(account: Account, uid: number, source: Buffer | undefined, internal: Set<string>): Promise<'skipped' | 'message' | 'lead'> {
  if (!source) return 'skipped';
  const mail = await simpleParser(source);
  const fromAddr = mail.from?.value?.[0]?.address?.trim().toLowerCase();
  if (!fromAddr) return 'skipped';
  if (websiteLeadRef(mail.subject) && isOwnSender(fromAddr, internal)) {
    const lead = parseWebsiteLead(mail.subject, mail.html);
    if (lead) return importWebsiteLead(lead, mail);
    logger.warn({ account, uid }, 'website enquiry mail without readable contact details');
  }
  if (internal.has(fromAddr)) return 'skipped';
  if (skipReason(mail, fromAddr)) return 'skipped';

  const extId = mail.messageId?.trim() || `imap:${account}:${uid}`;
  if (await prisma.message.findUnique({ where: { externalId: extId }, select: { id: true } })) return 'skipped';

  const fromName = mail.from?.value?.[0]?.name?.trim() || undefined;
  const subject = mail.subject?.trim() || '(No subject)';
  const text = bodyText(mail);
  const html = storableHtml(mail.html);
  const createdAt = mail.date && !Number.isNaN(mail.date.getTime()) && mail.date <= new Date() ? mail.date : new Date();

  const res = await handleInboundEmail(fromAddr, fromName, subject, text, { bulk: isBulkMail(text, html) });
  if (!res) return 'skipped';
  const { customer, createdEnquiry } = res;
  const conv = await getConversation(customer.id, 'EMAIL', fromAddr, account);
  const attachments = await storeAttachments(mail);
  const stored = await prisma.message.create({
    data: {
      conversationId: conv.id,
      direction: 'INBOUND',
      channel: 'EMAIL',
      body: text ? `${subject}\n\n${text}` : subject,
      status: 'RECEIVED',
      externalId: extId,
      createdAt,
      meta: { subject, from: fromAddr, account, synced: true, ...(html ? { html: true } : {}), attachments },
      html: { create: { html } },
    },
  });
  if (createdAt > conv.lastMessageAt) {
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: createdAt, unreadCount: { increment: 1 } } });
  } else {
    await prisma.conversation.update({ where: { id: conv.id }, data: { unreadCount: { increment: 1 } } });
  }
  emitToStaff('inbox:message', { conversationId: conv.id, customerName: customer.name, preview: (text || subject).slice(0, 80) });
  // only fresh mail drives automations (a first sync of an old mailbox must not message anyone)
  if (Date.now() - createdAt.getTime() < 3_600_000) onInboundMessage({ customerId: customer.id, enquiryId: res.enquiryId, messageId: stored.id, channel: 'EMAIL', text: `${subject}\n${text}`, at: createdAt });
  return createdEnquiry ? 'lead' : 'message';
}

/** Scheduler entry point: sync every connected email account; never throws. */
export async function pollEmailInboxes() {
  await reviewOldEmailLeads().catch((err) => logger.warn({ err }, 'review of old email leads failed'));
  for (const account of ['smtp', 'gmail'] as const) {
    const creds = await getCredentials<SmtpConfig>(account).catch(() => null);
    if (creds?.status !== 'CONNECTED' || !creds.config?.host || !creds.config.user || !creds.config.pass) continue;
    try {
      const r = await syncImapEmails(account);
      if (r.imported) logger.info(r, 'email inbox synced');
    } catch (err) {
      logger.warn({ err, account }, 'email inbox poll failed');
    }
  }
}
