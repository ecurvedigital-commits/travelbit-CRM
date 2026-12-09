import { ImapFlow } from 'imapflow';
import { prisma } from '../lib/prisma';
import { getCredentials } from './registry';
import { getConversation } from '../services/messaging.service';
import { nextEnquiryCode } from '../lib/codes';

interface SmtpConfig {
  host: string;
  port: string;
  user: string;
  pass: string;
  from: string;
}

function deriveImapHost(smtpHost: string): string {
  const h = smtpHost.trim().toLowerCase();
  if (h === 'smtp.gmail.com') return 'imap.gmail.com';
  if (h === 'smtp.hostinger.com') return 'imap.hostinger.com';
  if (h === 'smtp.office365.com') return 'outlook.office365.com';
  if (h.startsWith('smtp.')) return `imap.${h.slice(5)}`;
  return smtpHost.trim();
}

function extractTextFromSource(raw: Buffer | undefined): string {
  if (!raw) return '';
  const str = raw.toString('utf8');
  const sepIdx = str.search(/\r?\n\r?\n/);
  let body = sepIdx >= 0 ? str.slice(sepIdx).trim() : str;
  // If multipart, grab the first text/plain section if present
  const plainMatch = body.match(/Content-Type:\s*text\/plain[^\r\n]*[\r\n]+(?:Content-Transfer-Encoding:[^\r\n]*[\r\n]+)?[\r\n]+([\s\S]*?)(?:\r?\n--[^\r\n]+|$)/i);
  if (plainMatch?.[1]) body = plainMatch[1];
  return body
    .replace(/=\r?\n/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500);
}

/** Pulls recent emails (up to 30) from INBOX over IMAP into CRM Inbox & Enquiries. */
export async function syncImapEmails(account: 'smtp' | 'gmail'): Promise<{ account: string; fetched: number; imported: number; skipped: number }> {
  const creds = await getCredentials<SmtpConfig>(account);
  if (!creds?.config?.host || !creds.config.user || !creds.config.pass) {
    throw new Error(`${account === 'gmail' ? 'Email account 2' : 'Email account 1'} is not configured`);
  }

  const host = deriveImapHost(creds.config.host);
  const client = new ImapFlow({
    host,
    port: 993,
    secure: true,
    auth: { user: creds.config.user, pass: creds.config.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });

  let fetched = 0;
  let imported = 0;
  let skipped = 0;

  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const total = client.mailbox && typeof client.mailbox === 'object' ? client.mailbox.exists : 0;
      if (!total) return { account, fetched: 0, imported: 0, skipped: 0 };

      const startSeq = Math.max(1, total - 29);
      const ownEmail = creds.config.user.toLowerCase();

      for await (const msg of client.fetch(`${startSeq}:*`, { envelope: true, source: true, uid: true })) {
        fetched++;
        const env = msg.envelope;
        const fromAddr = env?.from?.[0]?.address?.trim().toLowerCase();
        if (!fromAddr || fromAddr === ownEmail) {
          skipped++;
          continue;
        }

        const extId = (env?.messageId && env.messageId.trim()) || `imap:${account}:${msg.uid}`;
        const exists = await prisma.message.findUnique({ where: { externalId: extId }, select: { id: true } });
        if (exists) {
          skipped++;
          continue;
        }

        const fromName = env?.from?.[0]?.name?.trim() || fromAddr.split('@')[0];
        const subject = env?.subject?.trim() || '(No subject)';
        const createdAt = env?.date ? new Date(env.date) : new Date();
        const snippet = extractTextFromSource(msg.source);
        const body = snippet ? `${subject}\n\n${snippet}` : subject;

        let customer = await prisma.customer.findFirst({ where: { email: { equals: fromAddr, mode: 'insensitive' } } });
        if (!customer) {
          customer = await prisma.customer.create({
            data: { name: fromName, email: fromAddr },
          });
          const code = await nextEnquiryCode();
          await prisma.enquiry.create({
            data: {
              code,
              customerId: customer.id,
              source: 'EMAIL',
              status: 'NEW',
              packageInterest: subject.slice(0, 120),
              rawPayload: { subject, from: fromAddr, syncedFrom: account } as never,
            },
          });
        }

        const conv = await getConversation(customer.id, 'EMAIL', fromAddr, account);
        await prisma.message.create({
          data: {
            conversationId: conv.id,
            direction: 'INBOUND',
            channel: 'EMAIL',
            body,
            status: 'RECEIVED',
            externalId: extId,
            createdAt,
            meta: { subject, from: fromAddr, account, synced: true },
          },
        });
        if (createdAt > conv.lastMessageAt) {
          await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: createdAt } });
        }
        imported++;
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }

  return { account, fetched, imported, skipped };
}
