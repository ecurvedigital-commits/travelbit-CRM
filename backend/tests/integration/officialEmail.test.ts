/** Customer email leaves from the official info@ account only; every chat message is stored. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApp, resetDatabase } from './helpers';

const sent: { host: string; envelope: { from: string; to: string }; raw: string }[] = [];
let fail = false;
let incoming: Buffer | null = null;
const mime = (id: string, from: string, subject: string) =>
  Buffer.from(
    `Message-ID: ${id}\r\nFrom: Guest <${from}>\r\nTo: info@travelbitholidays.co.in\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<meta http-equiv="refresh" content="0;url=https://evil.example"><script>alert(1)</script><p>Need a <b>Kedarnath</b> package for 4 people</p>\r\n`,
  );
vi.mock('nodemailer', () => ({
  default: {
    createTransport: (o: { host: string }) => ({
      sendMail: async (m: { envelope: { from: string; to: string }; raw: Buffer }) => {
        if (fail) throw new Error('smtp down');
        sent.push({ host: o.host, envelope: m.envelope, raw: m.raw.toString() });
        return {};
      },
    }),
  },
}));
const appended: { path: string; raw: string }[] = [];
vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() {}
    async connect() {}
    async list() {
      return [{ path: 'INBOX' }, { path: 'INBOX.Sent', specialUse: '\\Sent' }];
    }
    async getMailboxLock() {
      return { release() {} };
    }
    mailbox = { exists: 1, uidValidity: 1n, uidNext: incoming ? 9 : 8 };
    async search(q: { header?: Record<string, string> }) {
      return q.header?.['message-id'] === '<old@example.com>' ? [3] : [];
    }
    async fetchOne() {
      return { source: mime('<old@example.com>', 'old@example.com', 'Old mail') };
    }
    async *fetch() {
      yield { uid: incoming ? 8 : 7, source: incoming ?? mime('<new@example.com>', 'new@example.com', 'Kedarnath package enquiry') };
    }
    async append(path: string, raw: Buffer) {
      appended.push({ path, raw: raw.toString() });
    }
    async logout() {}
  },
}));

let prisma: typeof import('../../src/lib/prisma').prisma;
let M: typeof import('../../src/services/messaging.service');
let Q: typeof import('../../src/services/enquiry.service');
let R: typeof import('../../src/integrations/registry');

beforeAll(async () => {
  await resetDatabase();
  await getApp();
  prisma = (await import('../../src/lib/prisma')).prisma;
  M = await import('../../src/services/messaging.service');
  Q = await import('../../src/services/enquiry.service');
  R = await import('../../src/integrations/registry');
  // the info@ mailbox is deliberately account 2
  await R.saveCredentials('smtp', { host: 'smtp.gmail.com', port: '465', user: 'someone@gmail.com', pass: 'x', from: 'TravelBit <someone@gmail.com>' });
  await R.saveCredentials('gmail', { host: 'smtp.hostinger.com', port: '465', user: 'info@travelbitholidays.co.in', pass: 'x', from: 'TravelBit Holidays <info@travelbitholidays.co.in>' });
  await R.setStatus('smtp', true, 'ok');
  await R.setStatus('gmail', true, 'ok');
});
beforeEach(() => {
  sent.length = 0;
  appended.length = 0;
  fail = false;
});
afterAll(async () => prisma?.$disconnect());

describe('official email', () => {
  it('customer mail goes from info@, threads under the customer’s mail and is copied to Sent', async () => {
    const c = await prisma.customer.create({ data: { name: 'Asha', email: 'asha@example.com' } });
    const conv = await M.getConversation(c.id, 'EMAIL', c.email, 'smtp'); // she wrote to the other mailbox
    await prisma.message.create({ data: { conversationId: conv.id, direction: 'INBOUND', channel: 'EMAIL', body: 'Hi', status: 'RECEIVED', externalId: '<abc@example.com>' } });
    const r = await M.sendEmailToCustomer(c, 'Re: Kedarnath', 'Namaste', { meta: { automation: true } });
    expect(r.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].host).toBe('smtp.hostinger.com');
    expect(sent[0].envelope).toEqual({ from: 'info@travelbitholidays.co.in', to: 'asha@example.com' });
    expect(sent[0].raw).toMatch(/From: TravelBit Holidays <info@travelbitholidays\.co\.in>/);
    expect(sent[0].raw).toMatch(/In-Reply-To: <abc@example\.com>/);
    expect(sent[0].raw).toMatch(/Auto-Submitted: auto-replied/);
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    expect(appended[0]).toEqual({ path: 'INBOX.Sent', raw: sent[0].raw });
  });

  it('info@ stays the sender even when the company email in Settings is the Gmail address', async () => {
    const { getSetting, setSetting } = await import('../../src/lib/settings');
    const { sendEmail } = await import('../../src/integrations/email');
    const company = await getSetting('company');
    await setSetting('company', { ...company, email: 'someone@gmail.com' });
    try {
      await sendEmail({ to: 'a@example.com', subject: 'x', text: 'Namaste' });
      expect(sent[0].envelope.from).toBe('info@travelbitholidays.co.in');
      expect(sent[0].host).toBe('smtp.hostinger.com');
    } finally {
      await setSetting('company', company);
    }
  });

  it('is formatted like a mail written in Gmail, with text escaped and links clickable', async () => {
    const { textToGmailHtml } = await import('../../src/lib/emailHtml');
    expect(textToGmailHtml('Hi <b>\n\nSee https://travelbitholidays.co/a?x=1&y=2.')).toBe(
      '<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:small;color:#222222"><div>Hi &lt;b&gt;</div><div><br></div><div>See <a href="https://travelbitholidays.co/a?x=1&amp;y=2" target="_blank">https://travelbitholidays.co/a?x=1&amp;y=2</a>.</div></div>',
    );
    const { sendEmail } = await import('../../src/integrations/email');
    await sendEmail({ to: 'a@example.com', subject: 'x', text: 'Namaste' });
    expect(sent[0].raw).toMatch(/multipart\/alternative/);
    expect(sent[0].raw).toMatch(/text\/plain/);
    expect(sent[0].raw).toMatch(/<div>Namaste<\/div>/);
  });

  it('received mail keeps its formatting without scripts, also for mails imported earlier', async () => {
    const { syncImapEmails } = await import('../../src/integrations/emailSync');
    const c = await prisma.customer.create({ data: { name: 'Old', email: 'old@example.com' } });
    const conv = await M.getConversation(c.id, 'EMAIL', c.email, 'gmail');
    const old = await prisma.message.create({ data: { conversationId: conv.id, direction: 'INBOUND', channel: 'EMAIL', body: 'Old mail', status: 'RECEIVED', externalId: '<old@example.com>', meta: { account: 'gmail', subject: 'Old mail' } } });
    expect(await syncImapEmails('gmail')).toMatchObject({ imported: 1 });
    for (const externalId of ['<new@example.com>', '<old@example.com>']) {
      const m = await prisma.message.findUniqueOrThrow({ where: { externalId }, include: { html: true } });
      expect(m.meta).toMatchObject({ html: true, account: 'gmail' });
      expect(m.html?.html).toBe('<p>Need a <b>Kedarnath</b> package for 4 people</p>');
    }
    const app = await getApp();
    const request = (await import('supertest')).default;
    expect((await request(app).get(`/api/inbox/messages/${old.id}/html`)).status).toBe(401);
  });

  it('files of a received mail are stored and open in the CRM; programs stay a name', async () => {
    const { syncImapEmails } = await import('../../src/integrations/emailSync');
    const { resolveFile, materialise } = await import('../../src/services/files/resolve');
    const pdf = Buffer.from('%PDF-1.4 ticket');
    const part = (name: string, type: string, data: Buffer) => `--b\r\nContent-Type: ${type}; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${data.toString('base64')}\r\n`;
    incoming = Buffer.from(
      `Message-ID: <files@example.com>\r\nFrom: Guest <files@example.com>\r\nTo: info@travelbitholidays.co.in\r\nSubject: Kedarnath tickets\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nKedarnath package for 4 people, tickets attached\r\n${part('ticket.pdf', 'application/pdf', pdf)}${part('setup.exe', 'application/octet-stream', Buffer.from('MZ'))}--b--\r\n`,
    );
    await prisma.customer.create({ data: { name: 'Files', email: 'files@example.com' } });
    try {
      await syncImapEmails('gmail');
    } finally {
      incoming = null;
    }
    const m = await prisma.message.findUniqueOrThrow({ where: { externalId: '<files@example.com>' } });
    const files = (m.meta as { attachments: unknown[] }).attachments;
    expect(files[0]).toMatchObject({ type: 'file', name: 'ticket.pdf', mimeType: 'application/pdf' });
    expect(files[1]).toBe('setup.exe');
    const admin = await prisma.user.findFirstOrThrow({ include: { role: true } });
    const { loadAuthUser } = await import('../../src/middleware/auth');
    const file = await resolveFile({ user: await loadAuthUser(admin.id) } as never, `msg:${m.id}:0`);
    expect((await materialise(file)).size).toBe(pdf.length);
  });

  it('supplier, digest and report mail also goes from info@', async () => {
    const { sendEmail } = await import('../../src/integrations/email');
    expect(await sendEmail({ to: 'hotel@example.com', subject: 'Booking request', text: 'x' })).toMatchObject({ sent: true, account: 'gmail' });
    expect(sent[0].envelope.from).toBe('info@travelbitholidays.co.in');
  });

  it('is never sent from the other account when info@ fails or is disconnected', async () => {
    const c = await prisma.customer.create({ data: { name: 'Ravi', email: 'ravi@example.com' } });
    fail = true;
    expect(await M.sendEmailToCustomer(c, 'Hello', 'x')).toMatchObject({ sent: false, reason: 'smtp down' });
    fail = false;
    await R.setStatus('gmail', false, 'down');
    const r = await M.sendEmailToCustomer(c, 'Hello', 'x');
    expect(r.sent).toBe(false);
    expect(r.reason).toMatch(/info@travelbitholidays\.co\.in is not connected/);
    expect(sent).toHaveLength(0);
    await R.setStatus('gmail', true, 'ok');
  });
});

describe('every message is shown', () => {
  it('a plain "Hi" is kept without opening a lead; a real question then opens one; clear spam is dropped', async () => {
    const hi = await Q.handleInboundWhatsApp('+919800077001', 'New Person', 'Hi');
    expect(hi).toMatchObject({ enquiryId: null, createdEnquiry: false });
    const ask = await Q.handleInboundWhatsApp('+919800077001', 'New Person', 'Kedarnath package price?');
    expect(ask?.customer.id).toBe(hi?.customer.id);
    expect(ask?.createdEnquiry).toBe(true);
    expect(await Q.handleInboundSocial('INSTAGRAM', 'spam-1', 'Promo', 'follow me back, link in bio')).toBeNull();
  });

  it('a known customer’s email is kept even without travel words', async () => {
    const c = await prisma.customer.create({ data: { name: 'Meena', email: 'meena@example.com' } });
    expect(await Q.handleInboundEmail('meena@example.com', 'Meena', 'Thanks', 'Ok received')).toMatchObject({ customer: { id: c.id }, enquiryId: null });
  });
});
