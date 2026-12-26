/** Website enquiry mails become leads of the real customer; promotions do not reach the lead lists. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { auth, createUser, getApp, login, resetDatabase } from './helpers';

const OWN = 'info@travelbitholidays.co.in';
const row = (l: string, v: string) => `<tr>\n <td class="label">${l}</td>\n <td class="val" style="color:#000">\n ${v}</td>\n</tr>`;
/** Same markup as api/enquiry.php of travelbitholidays.co and the landing pages. */
const siteMail = (ref: string, f: { name: string; phone: string; email?: string; pkg: string; form?: string }) => `<html><body><p>TRAVELBIT HOLIDAYS</p>
<p><strong>Enquiry Reference ID:</strong> ${ref}</p><p><strong>Source / Form:</strong> ${f.form ?? 'Website Inquiry'}</p><table>
${row('Customer Name', f.name)}${row('Mobile / WhatsApp', `<a href="tel:+91${f.phone}">+91 ${f.phone}</a>`)}${row('Email Address', f.email ?? 'Not Provided')}
${row('Package / Destination', f.pkg)}${row('Estimated Travel Date', '15-02-2027')}${row('Travelers Count', '4 Adults')}${row('Special Notes', 'Need houseboat &amp; cab<br />\nVeg food')}</table></body></html>`;
const kashmirMail = `<table><tr><td class='label'>Client Name:</td><td class='value'>Imran</td></tr><tr><td class='label'>Mobile Number:</td><td class='value'><a href='tel:9811200004'>9811200004</a></td></tr>
<tr><td class='label'>Email Address:</td><td class='value'>Not Provided</td></tr><tr><td class='label'>Tour Package:</td><td class='value highlight'>Kashmir Holiday Package</td></tr><tr><td class='label'>Departure City:</td><td class='value'>Delhi NCR</td></tr></table>`;

interface Mail { id: string; from: string; subject: string; html: string; hoursAgo?: number }
const raw = (m: Mail) =>
  Buffer.from(`Message-ID: <${m.id}@x>\r\nFrom: ${m.from}\r\nTo: ${OWN}\r\nSubject: =?UTF-8?B?${Buffer.from(m.subject).toString('base64')}?=\r\nDate: ${new Date(Date.now() - (m.hoursAgo ?? 0) * 3_600_000).toUTCString()}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(m.html).toString('base64')}\r\n`);
let earlier: Mail[] = [];
let fresh: Mail[] = [];
let uid = 10;
vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() {}
    async connect() {}
    async getMailboxLock() { return { release() {} }; }
    get mailbox() { return { exists: 50, uidValidity: 1n, uidNext: uid + 1000 }; }
    async search(q: { subject?: string }) { return q.subject ? earlier.map((_, i) => i + 1) : []; }
    async fetchOne(id: string) { return { source: raw(earlier[Number(id) - 1]) }; }
    async *fetch() { for (const m of fresh) yield { uid: ++uid, source: raw(m) }; }
    async logout() {}
  },
}));
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: async () => ({}) }) } }));

let app: Express;
let token: string;
let prisma: typeof import('../../src/lib/prisma').prisma;
let S: typeof import('../../src/integrations/emailSync');
const lead = (phone: string) => prisma.enquiry.findMany({ where: { customer: { phone } }, include: { customer: true, destination: true } });
const names = async (path: string) => {
  const r = await request(app).get(path).set(auth(token));
  expect(r.status).toBe(200);
  return { names: r.body.items.map((i: { customer: { name: string } }) => i.customer.name) as string[] };
};

beforeAll(async () => {
  await resetDatabase();
  prisma = (await import('../../src/lib/prisma')).prisma;
  app = await getApp();
  token = (await login(app, (await createUser('SUPER_ADMIN')).email)).token;
  S = await import('../../src/integrations/emailSync');
  const R = await import('../../src/integrations/registry');
  await R.saveCredentials('smtp', { host: 'smtp.hostinger.com', port: '465', user: OWN, pass: 'x', from: OWN });
  await R.saveCredentials('gmail', { host: 'smtp.gmail.com', port: '465', user: 'travelbitholidays@gmail.com', pass: 'x', from: 'travelbitholidays@gmail.com' });
  await R.setStatus('smtp', true, 'ok');
  await R.setStatus('gmail', true, 'ok');
});
afterAll(async () => prisma?.$disconnect());

describe('website enquiry mails', () => {
  it('earlier ones are imported once with their own date and without a welcome message', async () => {
    earlier = [
      { id: 'e1', from: `TravelBit Holidays <${OWN}>`, subject: 'New Tour Enquiry [TBH-LEAD-261225-C8B8A9] - Kerala - Shashank', html: siteMail('TBH-LEAD-261225-C8B8A9', { name: 'Shashank', phone: '9811200001', pkg: 'Kerala' }), hoursAgo: 20 },
      { id: 'e2', from: 'Someone <x@example.com>', subject: 'Fwd [TBH-LEAD-261225-AAAAAA]', html: siteMail('TBH-LEAD-261225-AAAAAA', { name: 'Fake', phone: '9811200009', pkg: 'Kerala' }), hoursAgo: 20 },
    ];
    expect(await S.syncImapEmails('smtp')).toMatchObject({ newLeads: 1 });
    const [e] = await lead('+919811200001');
    expect(e).toMatchObject({ source: 'WEBSITE_FORM', status: 'NEW', packageInterest: 'Kerala', paxCount: 4, destination: { slug: 'kerala' }, customer: { name: 'Shashank', email: null } });
    expect(e.specialRequirements).toContain('Need houseboat & cab');
    expect(Date.now() - e.createdAt.getTime()).toBeGreaterThan(19 * 3_600_000);
    const A = await import('../../src/services/automation');
    await A.drainAutomations();
    expect(await prisma.automationRun.count({ where: { entityId: e.id } })).toBe(0);
    expect(await lead('+919811200009')).toHaveLength(0); // only our own addresses are trusted
    earlier = [];
  });

  it('new ones from both mailboxes and every landing page become one lead each', async () => {
    const uk = { id: 'n1', from: 'TravelBit Holidays <travelbitholidays@gmail.com>', subject: '🔥 New Lead Alert [TBH-LEAD-261224-F82CFA]: Uttarakhand holiday - Guest Traveler', html: siteMail('TBH-LEAD-261224-F82CFA', { name: 'Guest Traveler', phone: '9811200002', email: 'guest@example.com', pkg: 'Uttarakhand holiday', form: 'uttarakhand' }) };
    fresh = [uk, { id: 'n2', from: 'TravelBit Holidays (Kashmir DMC) <travelbitholidays@gmail.com>', subject: '[New Kashmir Lead #TBH-KASH-1A2B3C] Imran - Kashmir Holiday Package (9811200004)', html: kashmirMail }];
    expect(await S.syncImapEmails('gmail')).toMatchObject({ imported: 2, newLeads: 2 });
    fresh = [{ ...uk, id: 'n3' }];
    expect(await S.syncImapEmails('smtp')).toMatchObject({ imported: 0 });
    const [e] = await lead('+919811200002');
    expect(e).toMatchObject({ formName: 'Website – uttarakhand', destination: { slug: 'uttarakhand' }, customer: { email: 'guest@example.com' }, mergeCount: 0 });
    expect((await lead('+919811200004'))[0]).toMatchObject({ departureCity: 'Delhi NCR', destination: { slug: 'kashmir' }, customer: { name: 'Imran' } });
    // shown in the Gmail tab under info@, whichever mailbox received it
    const tab = await names('/api/inbox/contacts?tab=gmail&account=smtp');
    expect(tab.names).toEqual(expect.arrayContaining(['Shashank', 'Imran']));
  });
});

describe('only genuine leads', () => {
  it('a customer’s own mail is a lead; a hotel’s mailing, sellers and booking sites are not', async () => {
    fresh = [
      { id: 'g1', from: 'Shivam <shivam@example.com>', subject: 'Uttarakhand Tour Package Query - TravelBit Holidays', html: '<p>Hello, please share the price for 4 people in March.</p>' },
      { id: 'g2', from: 'STAYCONNECT HOTELS <sales@stay.example>', subject: 'Goa Rooms Available For New Year', html: '<p>Goa hotel package, best price</p><p>This message was sent to you. <a href="#">Unsubscribe</a></p>' },
      { id: 'g3', from: 'Pearl <info@pearl.example>', subject: 'Dubai packages', html: '<p>Dear Travel Partner, our net rates for Dubai hotel and tour package are attached.</p>' },
    ];
    expect(await S.syncImapEmails('smtp')).toMatchObject({ imported: 1, newLeads: 1 });
    expect(await prisma.customer.count({ where: { email: { in: ['sales@stay.example', 'info@pearl.example'] } } })).toBe(0);
  });

  it('old promotional leads are marked Invalid once, real and worked-on ones stay', async () => {
    const old = async (name: string, body: string, status: 'NEW' | 'CONTACTED' = 'NEW') => {
      const c = await prisma.customer.create({ data: { name, email: `${name.toLowerCase()}@example.com` } });
      const conv = await prisma.conversation.create({ data: { customerId: c.id, channel: 'EMAIL', account: 'smtp', unreadCount: 1 } });
      await prisma.message.create({ data: { conversationId: conv.id, direction: 'INBOUND', channel: 'EMAIL', body, status: 'RECEIVED' } });
      return prisma.enquiry.create({ data: { code: `OLD-${name}`, source: 'EMAIL', customerId: c.id, status } });
    };
    const promo = await old('Promo', 'Goa hotel rooms. This message was sent to you, unsubscribe');
    const real = await old('Real', 'We want a Kerala package for 2 adults');
    const worked = await old('Worked', 'Goa hotel, unsubscribe', 'CONTACTED');
    const { reviewOldEmailLeads } = await import('../../src/integrations/emailLeadReview');
    let n = 0;
    for (let i = 0; i < 5; i++) n += await reviewOldEmailLeads();
    expect(n).toBe(1);
    const status = async (id: string) => (await prisma.enquiry.findUniqueOrThrow({ where: { id } })).status;
    expect([await status(promo.id), await status(real.id), await status(worked.id)]).toEqual(['INVALID', 'NEW', 'CONTACTED']);

    const Q = await import('../../src/services/enquiry.service');
    await Q.handleInboundWhatsApp('+919800088001', 'Just Hi', 'Hi').then((r) => prisma.conversation.create({ data: { customerId: r!.customer.id, channel: 'WHATSAPP' } }));
    const main = await names('/api/inbox/contacts?tab=all');
    expect(main.names).toEqual(expect.arrayContaining(['Real', 'Worked', 'Shivam']));
    expect(main.names).not.toContain('Promo');
    expect(main.names).not.toContain('Just Hi');
    // not listed, but a search still finds them
    expect((await names('/api/inbox/contacts?tab=all&q=Just Hi')).names).toEqual(['Just Hi']);
    expect((await names('/api/inbox/contacts?tab=all&q=Promo')).names).toEqual(['Promo']);
    expect((await names('/api/enquiries')).names).not.toContain('Promo');
    expect((await names('/api/enquiries?status=INVALID')).names).toEqual(['Promo']);
    expect(await Q.handleInboundEmail('promo@example.com', 'Promo', 'Goa again', 'offer', { bulk: true })).toBeNull();
  });

  it('hidden customers who had asked something become leads again, silently; promotions and staff decisions stay', async () => {
    const chat = async (name: string, channel: 'MESSENGER' | 'EMAIL', bodies: string[], invalid?: string) => {
      const c = await prisma.customer.create({ data: { name } });
      const conv = await prisma.conversation.create({ data: { customerId: c.id, channel, externalId: `h-${name}` } });
      for (const [i, body] of bodies.entries()) await prisma.message.create({ data: { conversationId: conv.id, direction: 'INBOUND', channel, body, status: 'RECEIVED', createdAt: new Date(Date.now() - (50 - i) * 3_600_000) } });
      if (invalid) await prisma.enquiry.create({ data: { code: `H-${name}`, source: 'EMAIL', customerId: c.id, status: 'INVALID', lostNote: invalid } });
      return c.id;
    };
    const auto = 'Not a customer enquiry: x';
    const asked = await chat('HAsked', 'MESSENGER', ['Hi', 'Sir 5 logo ke liye batao', 'ok']);
    const greeting = await chat('HGreeting', 'MESSENGER', ['Hello sir']);
    const mail = await chat('HMail', 'EMAIL', ['Trip\n\nWe are looking for a Kerala tour package for 4 adults'], auto);
    const promo = await chat('HPromo', 'EMAIL', ['Goa hotel package, best price. Unsubscribe'], auto);
    const staff = await chat('HStaff', 'EMAIL', ['We want a Kerala tour package'], 'wrong number');
    const { reviewHiddenChats } = await import('../../src/integrations/hiddenChatReview');
    let n = 0;
    for (let i = 0; i < 3; i++) n += await reviewHiddenChats();
    expect(n).toBeGreaterThanOrEqual(2);
    const st = async (customerId: string) => (await prisma.enquiry.findMany({ where: { customerId } })).map((e) => e.status);
    expect([await st(asked), await st(greeting), await st(mail), await st(promo), await st(staff)]).toEqual([['NEW'], [], ['NEW'], ['INVALID'], ['INVALID']]);
    const e = await prisma.enquiry.findFirstOrThrow({ where: { customerId: asked } });
    expect(e).toMatchObject({ source: 'FACEBOOK', specialRequirements: 'Sir 5 logo ke liye batao' });
    const A = await import('../../src/services/automation');
    await A.drainAutomations();
    expect(await prisma.automationRun.count({ where: { entityId: e.id } })).toBe(0); // nobody is messaged
  });

  it('no automatic message goes out on Facebook while it is switched off', async () => {
    const c = await prisma.customer.create({ data: { name: 'FB Person' } });
    const conv = await prisma.conversation.create({ data: { customerId: c.id, channel: 'MESSENGER', externalId: 'fb-1' } });
    await prisma.message.create({ data: { conversationId: conv.id, direction: 'INBOUND', channel: 'MESSENGER', body: 'Kedarnath price?', status: 'RECEIVED' } });
    const { deliverToCustomer } = await import('../../src/services/automation/deliver');
    const r = await deliverToCustomer({ customerId: c.id, text: 'Hello', channels: ['MESSENGER'], category: 'SERVICE', respectQuietHours: false, vars: {}, dryRun: false });
    expect(r).toMatchObject({ status: 'SKIPPED', code: 'PAUSED' });
    expect(await prisma.message.count({ where: { conversationId: conv.id, direction: 'OUTBOUND' } })).toBe(0); // no "Not sent" bubble either
  });
});
