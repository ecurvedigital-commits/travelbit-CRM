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

export async function verifySmtp(): Promise<{ ok: boolean; detail: string }> {
  const c = await getCredentials<SmtpConfig>('smtp');
  if (!c) return { ok: false, detail: 'Credentials not saved' };
  try {
    await transport(c.config).verify();
    return { ok: true, detail: `SMTP ${c.config.host} OK` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

export type EmailResult = { sent: true; externalId: string } | { sent: false; reason: string; fallbackUrl: string };

export async function sendEmail(opts: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; content: Buffer }[];
}): Promise<EmailResult> {
  const mailto = `mailto:${encodeURIComponent(opts.to)}?subject=${encodeURIComponent(opts.subject)}&body=${encodeURIComponent(opts.text.slice(0, 1500))}`;
  const cfg = await getConnected<SmtpConfig>('smtp');
  if (!cfg) return { sent: false, reason: 'Email (SMTP) not connected', fallbackUrl: mailto };
  try {
    const info = await transport(cfg).sendMail({ from: cfg.from, ...opts });
    return { sent: true, externalId: info.messageId };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: mailto };
  }
}
