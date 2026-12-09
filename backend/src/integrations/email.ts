import nodemailer from 'nodemailer';
import { getConnected, getCredentials } from './registry';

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

export type EmailResult = { sent: true; externalId: string; account?: string } | { sent: false; reason: string; fallbackUrl: string; account?: string };

export async function sendEmail(opts: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; content: Buffer }[];
  /** Preferred account; the other connected one is used if it is offline or fails. */
  provider?: 'smtp' | 'gmail' | null;
}): Promise<EmailResult> {
  const mailto = `mailto:${encodeURIComponent(opts.to)}?subject=${encodeURIComponent(opts.subject)}&body=${encodeURIComponent(opts.text.slice(0, 1500))}`;
  const order: ('smtp' | 'gmail')[] = opts.provider === 'gmail' ? ['gmail', 'smtp'] : ['smtp', 'gmail'];
  const configs: (SmtpConfig & { account: string })[] = [];
  for (const p of order) {
    const c = await getConnected<SmtpConfig>(p);
    if (c) configs.push({ ...c, account: p });
  }
  if (!configs.length) return { sent: false, reason: 'Email (SMTP) not connected', fallbackUrl: mailto };
  let lastErr = '';
  for (const cfg of configs) {
    try {
      const info = await transport(cfg).sendMail({ from: cfg.from, to: opts.to, subject: opts.subject, text: opts.text, html: opts.html, attachments: opts.attachments });
      return { sent: true, externalId: info.messageId, account: cfg.account };
    } catch (e) {
      lastErr = (e as Error).message;
    }
  }
  return { sent: false, reason: lastErr || 'Email send failed', fallbackUrl: mailto };
}
