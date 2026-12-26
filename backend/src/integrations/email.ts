import crypto from 'crypto';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import { ImapFlow } from 'imapflow';
import { logger } from '../lib/logger';
import { getSetting } from '../lib/settings';
import { textToGmailHtml } from '../lib/emailHtml';
import { getConnected, getCredentials, type EmailAccount } from './registry';

interface SmtpConfig {
  host: string;
  port: string;
  secure?: string;
  user: string;
  pass: string;
  from: string;
}

function transport(cfg: SmtpConfig) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: Number(cfg.port) || 587,
    secure: cfg.secure === 'true' || Number(cfg.port) === 465,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 15_000,
  });
}

export async function verifySmtp(provider: 'smtp' | 'gmail' = 'smtp'): Promise<{ ok: boolean; detail: string }> {
  const c = await getCredentials<SmtpConfig>(provider);
  if (!c) return { ok: false, detail: 'Credentials not saved' };
  try {
    await transport(c.config).verify();
    return { ok: true, detail: `SMTP ${c.config.host} (${c.config.user}) OK` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

const addressOf = (s?: string) => (s?.match(/[^<\s"]+@[^>\s"]+/)?.[0] ?? '').toLowerCase();

/**
 * The account every email goes out from (customers, suppliers, reports): always the info@ mailbox when there is one,
 * whatever Settings → Company says. Without one: the company's address, then account 1, then 2.
 */
export async function officialEmailAccount(): Promise<{ account: EmailAccount; address: string; connected: boolean } | null> {
  const official = addressOf((await getSetting('company')).email);
  const saved: { account: EmailAccount; user: string; from: string; connected: boolean }[] = [];
  for (const account of ['smtp', 'gmail'] as const) {
    const c = await getCredentials<SmtpConfig>(account).catch(() => null);
    if (c) saved.push({ account, user: addressOf(c.config.user), from: addressOf(c.config.from), connected: c.status === 'CONNECTED' });
  }
  const matches = (test: (address: string) => boolean) => saved.find((s) => test(s.user)) ?? saved.find((s) => test(s.from));
  const isInfo = (x: string) => x.startsWith('info@');
  const pick = matches((x) => isInfo(x) && x === official) ?? matches(isInfo) ?? matches((x) => !!official && x === official) ?? saved.find((s) => s.connected) ?? saved[0];
  if (!pick) return null;
  const address = [pick.user, pick.from].find(isInfo) ?? (pick.user === official ? pick.user : pick.from || pick.user);
  return { account: pick.account, address, connected: pick.connected };
}

export function deriveImapHost(smtpHost: string): string {
  const h = smtpHost.trim().toLowerCase();
  if (h === 'smtp.gmail.com') return 'imap.gmail.com';
  if (h === 'smtp.hostinger.com') return 'imap.hostinger.com';
  if (h === 'smtp.office365.com') return 'outlook.office365.com';
  if (h.startsWith('smtp.')) return `imap.${h.slice(5)}`;
  return smtpHost.trim();
}

/** SMTP does not file a copy, so put one in the mailbox's Sent folder (Gmail does it by itself). Never throws. */
async function saveToSent(cfg: SmtpConfig, raw: Buffer, messageId: string) {
  if (/(^|\.)gmail\.com$/i.test(cfg.host.trim())) return;
  const client = new ImapFlow({ host: deriveImapHost(cfg.host), port: 993, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false, connectionTimeout: 15_000, greetingTimeout: 15_000 });
  client.on('error', (err) => logger.warn({ err }, 'sent-folder connection error'));
  try {
    await client.connect();
    const boxes = await client.list();
    const sent = boxes.find((b) => b.specialUse === '\\Sent') ?? boxes.find((b) => /^(inbox[./])?sent( items| mail| messages)?$/i.test(b.path));
    if (!sent) return logger.warn({ user: cfg.user }, 'no Sent folder found – copy of the email not saved');
    const lock = await client.getMailboxLock(sent.path);
    let exists = false;
    try {
      const hits = await client.search({ header: { 'message-id': messageId } }, { uid: true });
      exists = Array.isArray(hits) && hits.length > 0; // some providers file it themselves
    } finally {
      lock.release();
    }
    if (!exists) await client.append(sent.path, raw, ['\\Seen']);
  } catch (err) {
    logger.warn({ err, user: cfg.user }, 'email was sent, but its copy could not be saved in the Sent folder');
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export type EmailResult = { sent: true; externalId: string; account?: string } | { sent: false; reason: string; fallbackUrl: string; account?: string };

/** Every email leaves from the official (info@) account – never silently from the other one. */
export async function sendEmail(opts: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; content: Buffer; cid?: string; contentDisposition?: 'inline' | 'attachment' }[];
  /** Message-ID of the customer's email this answers, so it stays in the same thread. */
  inReplyTo?: string;
  /** Sent by an automation: tells other mail robots not to answer it (prevents reply loops). */
  automated?: boolean;
}): Promise<EmailResult> {
  const mailto = `mailto:${encodeURIComponent(opts.to)}?subject=${encodeURIComponent(opts.subject)}&body=${encodeURIComponent(opts.text.slice(0, 1500))}`;
  const main = await officialEmailAccount();
  if (!main) return { sent: false, reason: 'Email (SMTP) not connected', fallbackUrl: mailto };
  const cfg = main.connected ? await getConnected<SmtpConfig>(main.account) : null;
  if (!cfg) return { sent: false, reason: `Official email ${main.address} is not connected – check Settings → Integrations`, fallbackUrl: mailto, account: main.account };
  try {
    // the display name stays, the address is always the official one
    const from = addressOf(cfg.from) !== main.address ? { name: cfg.from.split('<')[0].replace(/["']/g, '').trim().replace(/^\S+@\S+$/, '') || (await getSetting('company')).shortName, address: main.address } : cfg.from;
    const messageId = `<${crypto.randomUUID()}@${main.address.split('@')[1] || 'travelbit.local'}>`;
    const raw = await new MailComposer({
      from,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      html: opts.html ?? textToGmailHtml(opts.text),
      attachments: opts.attachments,
      messageId,
      ...(opts.inReplyTo ? { inReplyTo: opts.inReplyTo, references: opts.inReplyTo } : {}),
      ...(opts.automated ? { headers: { 'Auto-Submitted': 'auto-replied' } } : {}),
    })
      .compile()
      .build();
    await transport(cfg).sendMail({ envelope: { from: main.address || cfg.user, to: opts.to }, raw });
    void saveToSent(cfg, raw, messageId);
    return { sent: true, externalId: messageId, account: main.account };
  } catch (e) {
    return { sent: false, reason: (e as Error).message || 'Email send failed', fallbackUrl: mailto, account: main.account };
  }
}
