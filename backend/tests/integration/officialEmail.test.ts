/** Customer email leaves from the official info@ account only; every chat message is stored. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApp, resetDatabase } from './helpers';

const sent: { host: string; envelope: { from: string; to: string }; raw: string }[] = [];
let fail = false;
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
    async search() {
      return [];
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
