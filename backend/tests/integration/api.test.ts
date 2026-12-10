/**
 * End-to-end API tests against a real PostgreSQL test database.
 * Requires the database from `npm run db:local` (or TEST_DATABASE_URL).
 */
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import type { Express } from 'express';
import { resetDatabase, getApp, createUser, login, createWebsiteKey, auth } from './helpers';
import { WEBSITE_PAYLOADS } from '../fixtures/websitePayloads';

let app: Express;
let prisma: typeof import('../../src/lib/prisma').prisma;
let apiKey: string;
const T: Record<string, string> = {};
const U: Record<string, { id: string; email: string }> = {};

beforeAll(async () => {
  await resetDatabase();
  prisma = (await import('../../src/lib/prisma')).prisma;
  app = await getApp();
  apiKey = await createWebsiteKey();
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'OPERATIONS', 'ACCOUNTS'] as const) {
    U[role] = await createUser(role);
    T[role] = (await login(app, U[role].email)).token;
  }
  U.C1 = await createUser('CONSULTANT', { name: 'Consultant One' });
  U.C2 = await createUser('CONSULTANT', { name: 'Consultant Two' });
  T.C1 = (await login(app, U.C1.email)).token;
  T.C2 = (await login(app, U.C2.email)).token;
});

afterAll(async () => {
  await prisma?.$disconnect();
});

async function waitFor(check: () => Promise<boolean>, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const submit = (form: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  request(app)
    .post('/api/public/enquiries')
    .set('X-Api-Key', apiKey)
    .set('Origin', 'https://travelbitholidays.co')
    .send({ form_id: form, page_url: 'https://travelbitholidays.co/', ...payload, ...extra });

describe('health & auth', () => {
  it('health endpoint pings the DB', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.db).toBe('ok');
  });

  it('rejects bad credentials and unauthenticated calls', async () => {
    expect((await request(app).post('/api/auth/login').send({ email: U.C1.email, password: 'nope' })).status).toBe(401);
    expect((await request(app).get('/api/enquiries')).status).toBe(401);
    expect((await request(app).get('/api/enquiries').set('Authorization', 'Bearer garbage')).status).toBe(401);
  });

  it('seeded Super Admin can sign in and sees all permissions', async () => {
    const { token } = await login(app, 'admin@travelbitholidays.co.in', 'Admin@123456');
    const me = await request(app).get('/api/auth/me').set(auth(token));
    expect(me.body.user.role).toBe('SUPER_ADMIN');
    expect(me.body.user.permissions).toContain('settings.system');
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const { cookie } = await login(app, U.C1.email);
    const r1 = await request(app).post('/api/auth/refresh').set('Cookie', cookie);
    expect(r1.status).toBe(200);
    expect(r1.body.accessToken).toBeTruthy();
    // replaying the old cookie after the concurrency grace window revokes the whole family
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31_000);
      const replay = await request(app).post('/api/auth/refresh').set('Cookie', cookie);
      expect(replay.status).toBe(401);
      const newer = await request(app).post('/api/auth/refresh').set('Cookie', r1.headers['set-cookie'] as unknown as string[]);
      expect(newer.status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });

  it('two tabs refreshing with the same cookie both stay signed in', async () => {
    const { cookie } = await login(app, U.C1.email);
    const [a, b] = await Promise.all([
      request(app).post('/api/auth/refresh').set('Cookie', cookie),
      request(app).post('/api/auth/refresh').set('Cookie', cookie),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    // both new cookies keep working
    expect((await request(app).post('/api/auth/refresh').set('Cookie', a.headers['set-cookie'] as unknown as string[])).status).toBe(200);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', b.headers['set-cookie'] as unknown as string[])).status).toBe(200);
  });

  it('a logged-out session cannot be revived inside the grace window', async () => {
    const { cookie } = await login(app, U.C1.email);
    const r1 = await request(app).post('/api/auth/refresh').set('Cookie', cookie);
    await request(app).post('/api/auth/logout').set('Cookie', r1.headers['set-cookie'] as unknown as string[]);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', cookie)).status).toBe(401);
  });
});

describe('website lead capture (POST /api/public/enquiries)', () => {
  it('rejects a missing or wrong API key', async () => {
    expect((await request(app).post('/api/public/enquiries').send({ form_id: 'heroLeadForm', phone: '9876500001' })).status).toBe(401);
    expect((await request(app).post('/api/public/enquiries').set('X-Api-Key', 'tbk_wrong').send({ form_id: 'heroLeadForm', phone: '9876500001' })).status).toBe(401);
  });

  it('allows CORS only from the website', async () => {
    const ok = await request(app).options('/api/public/enquiries').set('Origin', 'https://travelbitholidays.co').set('Access-Control-Request-Method', 'POST');
    expect(ok.headers['access-control-allow-origin']).toBe('https://travelbitholidays.co');
    const bad = await request(app).options('/api/public/enquiries').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each([
    'heroLeadForm',
    'landingBookingForm',
    'bookingPageForm',
    'planMyTripForm',
    'welcomePopupForm',
    'contactPageForm',
    'chardhamEnquiryForm',
    'kashmirQuoteForm',
    'himachalQuoteForm',
    'uttarakhandQuoteForm',
    'thailandQuickQuote',
    'ayodhyaQuoteForm',
    'servicesPlanTripForm',
  ])('%s creates an enquiry with the form recorded', async (form) => {
    const res = await submit(form, WEBSITE_PAYLOADS[form]);
    expect(res.status).toBe(201);
    expect(res.body.type).toBe('enquiry');
    expect(res.body.ref).toMatch(/^TB-ENQ-\d{6}$/);
    const e = await prisma.enquiry.findUniqueOrThrow({ where: { code: res.body.ref }, include: { customer: true } });
    expect(e.formId).toBe(form);
    expect(e.customer?.phone).toMatch(/^\+91[6-9]\d{9}$/);
    expect(e.status).toBe('NEW');
  });

  it('auto-assigns website enquiries round-robin across consultants', async () => {
    const assigned = await prisma.enquiry.groupBy({ by: ['assignedToId'], where: { source: 'WEBSITE_FORM' }, _count: true });
    expect(assigned.map((a) => a.assignedToId).sort()).toEqual([U.C1.id, U.C2.id].sort());
    expect(Math.abs(assigned[0]._count - assigned[1]._count)).toBeLessThanOrEqual(1);
  });

  it('maps package text to a catalogue package and destination', async () => {
    const e = await prisma.enquiry.findFirstOrThrow({ where: { formId: 'landingBookingForm' }, include: { package: true, destination: true } });
    expect(e.package?.name).toBe('Char Dham Yatra Ex Haridwar');
    expect(e.destination?.slug).toBe('char-dham');
    expect(e.groupSize).toBe('FAMILY_3_4');
  });

  it('merges a repeat submission from the same phone into the open enquiry', async () => {
    const first = await prisma.enquiry.findFirstOrThrow({ where: { formId: 'heroLeadForm' } });
    const res = await submit('planMyTripForm', { name: 'Same Person', phone: '+91 98765-43210', travel_date: 'June 2027', adults: '2' });
    expect(res.status).toBe(200);
    expect(res.body.merged).toBe(true);
    expect(res.body.ref).toBe(first.code);
    const after = await prisma.enquiry.findUniqueOrThrow({ where: { id: first.id }, include: { customer: true } });
    expect(after.mergeCount).toBe(1);
    expect(after.travelDateText).toBe('June 2027'); // filled because it was empty
    expect(after.customer?.name).toBe('Same Person'); // placeholder name replaced
    expect(await prisma.customer.count({ where: { phone: '+919876543210' } })).toBe(1);
  });

  it('stores UTM / gclid attribution and derives the Google Ads source', async () => {
    const res = await submit('heroLeadForm', { phone: '9876500100', package: 'Kedarnath or Do Dham' }, { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'chardham-2027', gclid: 'Cj0KCQ-test' });
    const e = await prisma.enquiry.findUniqueOrThrow({ where: { code: res.body.ref } });
    expect(e).toMatchObject({ source: 'GOOGLE_ADS', utmCampaign: 'chardham-2027', gclid: 'Cj0KCQ-test' });
  });

  it('honeypot submissions are accepted silently and not stored', async () => {
    const before = await prisma.enquiry.count();
    const res = await submit('contactPageForm', { name: 'Bot', phone: '9876500200', message: 'spam' }, { _hp: 'http://spam' });
    expect(res.status).toBe(200);
    expect(await prisma.enquiry.count()).toBe(before);
  });

  it('rejects an enquiry form with an invalid phone and no email', async () => {
    const res = await submit('ayodhyaQuoteForm', { mobile: '12345' });
    expect(res.status).toBe(400);
  });

  it('newsletter → subscriber, search forms → search intent, WhatsApp click → stub', async () => {
    expect((await submit('newsletterForm', WEBSITE_PAYLOADS.newsletterForm)).body.type).toBe('subscriber');
    expect(await prisma.subscriber.count({ where: { email: 'reader@example.com' } })).toBe(1);
    for (const f of ['holidifyHeroSearchForm', 'chardhamSearchForm', 'kashmirSearchForm', 'toursPlanTripForm']) expect((await submit(f, WEBSITE_PAYLOADS[f])).body.type).toBe('search_intent');
    expect(await prisma.searchIntent.count()).toBe(4);
    const stub = await submit('whatsappClick', WEBSITE_PAYLOADS.whatsappClick);
    expect(stub.body.type).toBe('whatsapp_click');
    const e = await prisma.enquiry.findUniqueOrThrow({ where: { code: stub.body.ref } });
    expect(e).toMatchObject({ isStub: true, customerId: null, packageInterest: 'Kedarnath Yatra' });
  });

  it('accepts text/plain JSON bodies (sendBeacon)', async () => {
    const res = await request(app)
      .post('/api/public/enquiries')
      .set('X-Api-Key', apiKey)
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify({ form_id: 'welcomePopupForm', phone: '9876500300', package: 'Kerala' }));
    expect(res.status).toBe(201);
  });
});

describe('RBAC & record-level scoping', () => {
  it('consultants only see their own enquiries', async () => {
    const list = await request(app).get('/api/enquiries?pageSize=200').set(auth(T.C1));
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThan(0);
    expect(list.body.items.every((e: { assignedTo: { id: string } }) => e.assignedTo?.id === U.C1.id)).toBe(true);
    const other = await prisma.enquiry.findFirstOrThrow({ where: { assignedToId: U.C2.id } });
    expect((await request(app).get(`/api/enquiries/${other.id}`).set(auth(T.C1))).status).toBe(404);
    expect((await request(app).post(`/api/enquiries/${other.id}/status`).set(auth(T.C1)).send({ status: 'CONTACTED' })).status).toBe(404);
  });

  it('managers see all; consultants cannot export, assign, delete or open settings', async () => {
    const all = await request(app).get('/api/enquiries?pageSize=200').set(auth(T.SALES_MANAGER));
    const total = await prisma.enquiry.count({ where: { isStub: false, deletedAt: null } });
    expect(all.body.total).toBe(total);
    expect((await request(app).get('/api/enquiries?format=csv').set(auth(T.C1))).status).toBe(400);
    expect((await request(app).post('/api/enquiries/bulk-assign').set(auth(T.C1)).send({ ids: ['x'], assignedToId: U.C1.id })).status).toBe(403);
    expect((await request(app).get('/api/settings/users').set(auth(T.C1))).status).toBe(403);
    expect((await request(app).get('/api/settings/integrations').set(auth(T.SALES_MANAGER))).status).toBe(403);
    expect((await request(app).get('/api/settings/integrations').set(auth(T.SUPER_ADMIN))).status).toBe(200);
  });

  it('verifying an integration with no saved credentials reports not connected (never Connected, never 404)', async () => {
    const res = await request(app).post('/api/settings/integrations/smtp/verify').set(auth(T.SUPER_ADMIN));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    const view = await request(app).get('/api/settings/integrations').set(auth(T.SUPER_ADMIN));
    expect(view.body.find((p: { provider: string }) => p.provider === 'smtp').status).not.toBe('CONNECTED');
  });

  it('CSV export works for managers and is audited', async () => {
    const res = await request(app).get('/api/enquiries?format=csv').set(auth(T.SALES_MANAGER));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text).toContain('Enquiry ID');
    expect(await prisma.auditLog.count({ where: { action: 'EXPORT', entity: 'Enquiry' } })).toBe(1);
  });

  it('operations and accounts cannot read enquiries', async () => {
    expect((await request(app).get('/api/enquiries').set(auth(T.OPERATIONS))).status).toBe(403);
    expect((await request(app).get('/api/enquiries').set(auth(T.ACCOUNTS))).status).toBe(403);
  });

  it('lost status requires a reason', async () => {
    const e = await prisma.enquiry.findFirstOrThrow({ where: { assignedToId: U.C1.id, status: 'NEW' } });
    expect((await request(app).post(`/api/enquiries/${e.id}/status`).set(auth(T.C1)).send({ status: 'LOST' })).status).toBe(400);
    const ok = await request(app).post(`/api/enquiries/${e.id}/status`).set(auth(T.C1)).send({ status: 'LOST', lostReason: 'PRICE_TOO_HIGH' });
    expect(ok.status).toBe(200);
    expect(await prisma.activity.count({ where: { enquiryId: e.id, type: 'STATUS_CHANGE' } })).toBe(1);
  });

  it('quick add detects duplicates by phone before saving', async () => {
    const dup = await request(app).post('/api/enquiries').set(auth(T.C1)).send({ name: 'Dup', phone: '98111 22334', source: 'CALL' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.openEnquiries.length).toBe(1);
    const forced = await request(app).post('/api/enquiries').set(auth(T.C1)).send({ name: 'Dup', phone: '98111 22334', source: 'CALL', force: true });
    expect(forced.status).toBe(201);
  });
});

describe('quotation → booking → payment', () => {
  let enquiryId: string;
  let quoteId: string;
  let bookingId: string;

  it('consultant drafts a quotation; discount over the limit needs approval', async () => {
    const e = await prisma.enquiry.findFirstOrThrow({ where: { assignedToId: U.C1.id, status: { in: ['NEW', 'CONTACTED'] }, customerId: { not: null } } });
    enquiryId = e.id;
    const res = await request(app)
      .post('/api/quotations')
      .set(auth(T.C1))
      .send({
        enquiryId,
        title: 'Do Dham Yatra – Deluxe',
        adults: 2,
        items: [
          { type: 'HOTEL', description: '5 nights deluxe', quantity: 5, unitCost: 3000, unitSell: 4000 },
          { type: 'TRANSPORT', description: 'Innova Crysta', quantity: 1, unitCost: 22000, unitSell: 28000 },
          { type: 'HELICOPTER', description: 'Kedarnath helicopter', quantity: 2, unitCost: 6000, unitSell: 7000 },
        ],
        discountType: 'PERCENT',
        discountValue: 15,
      });
    expect(res.status).toBe(201);
    quoteId = res.body.id;
    expect(res.body).toMatchObject({ version: 1, subtotalSell: 62000, discountAmount: 9300, taxableAmount: 52700, gstAmount: 2635, grandTotal: 55335, approvalStatus: 'PENDING' });
    const send = await request(app).post(`/api/quotations/${quoteId}/send`).set(auth(T.C1)).send({ channels: ['WHATSAPP'] });
    expect(send.status).toBe(403);
    expect((await request(app).post(`/api/quotations/${quoteId}/approve`).set(auth(T.C1)).send({ approve: true })).status).toBe(403);
  });

  it('sales manager approves; sending without WhatsApp connected is NOT reported as sent', async () => {
    expect((await request(app).post(`/api/quotations/${quoteId}/approve`).set(auth(T.SALES_MANAGER)).send({ approve: true })).status).toBe(200);
    const send = await request(app).post(`/api/quotations/${quoteId}/send`).set(auth(T.C1)).send({ channels: ['WHATSAPP'] });
    expect(send.status).toBe(200);
    expect(send.body.results.WHATSAPP.sent).toBe(false);
    expect(send.body.results.WHATSAPP.fallbackUrl).toMatch(/^https:\/\/wa\.me\/91\d{10}\?text=/);
    const q = await prisma.quotation.findUniqueOrThrow({ where: { id: quoteId } });
    expect(q.status).toBe('DRAFT');
    const msg = await prisma.message.findFirstOrThrow({ where: { templateName: 'quotation' } });
    expect(msg.status).toBe('NOT_SENT');
  });

  it('PDF renders', async () => {
    const pdf = await request(app).get(`/api/quotations/${quoteId}/pdf`).set(auth(T.C1)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('manual share marks it sent and moves the enquiry to Quote Sent', async () => {
    expect((await request(app).post(`/api/quotations/${quoteId}/mark-sent`).set(auth(T.C1)).send({ via: 'WHATSAPP_MANUAL' })).status).toBe(200);
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quoteId } })).status).toBe('SENT');
    expect((await prisma.enquiry.findUniqueOrThrow({ where: { id: enquiryId } })).status).toBe('QUOTE_SENT');
  });

  it('public view link tracks the first view', async () => {
    const q = await prisma.quotation.findUniqueOrThrow({ where: { id: quoteId } });
    expect((await request(app).get(`/api/public/quotations/${q.viewToken}`)).status).toBe(200);
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quoteId } })).status).toBe('VIEWED');
  });

  it('converts to a booking with services copied from the quotation', async () => {
    const res = await request(app).post(`/api/bookings/from-quotation/${quoteId}`).set(auth(T.C1)).send({ startDate: '2027-05-20', endDate: '2027-05-25' });
    expect(res.status).toBe(201);
    bookingId = res.body.id;
    expect(res.body).toMatchObject({ code: expect.stringMatching(/^TB-BKG-\d{6}$/), totalAmount: 55335, balanceAmount: 55335, paymentStatus: 'UNPAID' });
    expect(await prisma.bookingService.count({ where: { bookingId } })).toBe(3);
    expect((await prisma.enquiry.findUniqueOrThrow({ where: { id: enquiryId } })).status).toBe('BOOKED');
    expect((await request(app).post(`/api/bookings/from-quotation/${quoteId}`).set(auth(T.C1)).send({ startDate: '2027-05-20', endDate: '2027-05-25' })).status).toBe(400);
  });

  it('accounts records payments; balance and status update; overpayment rejected', async () => {
    expect((await request(app).post('/api/accounts/payments').set(auth(T.OPERATIONS)).send({ bookingId, amount: 1000, mode: 'CASH' })).status).toBe(403);
    expect((await request(app).post('/api/accounts/payments').set(auth(T.ACCOUNTS)).send({ bookingId, amount: 14000, mode: 'UPI' })).status).toBe(400); // UTR required
    const p1 = await request(app).post('/api/accounts/payments').set(auth(T.ACCOUNTS)).send({ bookingId, amount: 14000, mode: 'UPI', reference: 'UTR123' });
    expect(p1.status).toBe(201);
    expect(p1.body.receiptNo).toMatch(/^TB-RCT-\d{6}$/);
    let b = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(Number(b.paidAmount)).toBe(14000);
    expect(Number(b.balanceAmount)).toBe(41335);
    expect(b.paymentStatus).toBe('PARTIALLY_PAID');
    expect((await request(app).post('/api/accounts/payments').set(auth(T.ACCOUNTS)).send({ bookingId, amount: 50000, mode: 'CASH' })).status).toBe(400);
    await request(app).post('/api/accounts/payments').set(auth(T.ACCOUNTS)).send({ bookingId, amount: 41335, mode: 'CASH' });
    b = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(b.paymentStatus).toBe('FULLY_PAID');
    expect(Number(b.balanceAmount)).toBe(0);
    const c = await prisma.customer.findUniqueOrThrow({ where: { id: b.customerId } });
    expect(Number(c.lifetimeValue)).toBe(55335);
    expect(await prisma.auditLog.count({ where: { action: 'PAYMENT_RECORDED' } })).toBe(2);
  });

  it('voiding a payment reopens the balance', async () => {
    const p = await prisma.payment.findFirstOrThrow({ where: { bookingId, mode: 'CASH' } });
    expect((await request(app).post(`/api/accounts/payments/${p.id}/void`).set(auth(T.ACCOUNTS)).send({ reason: 'Duplicate entry' })).status).toBe(200);
    const b = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(Number(b.balanceAmount)).toBe(41335);
    expect(b.paymentStatus).toBe('PARTIALLY_PAID');
  });

  it('GST invoice splits CGST/SGST for Delhi customers', async () => {
    const res = await request(app).post('/api/accounts/invoices').set(auth(T.ACCOUNTS)).send({ bookingId, placeOfSupply: 'Delhi' });
    expect(res.status).toBe(201);
    expect(res.body.number).toMatch(/^TB\/\d{4}-\d{2}\/0001$/);
    expect(res.body).toMatchObject({ taxableAmount: 52700, cgst: 1317.5, sgst: 1317.5, igst: 0, total: 55335 });
  });

  it('cancellation applies the policy and creates a pending refund', async () => {
    const res = await request(app).post(`/api/bookings/${bookingId}/cancel`).set(auth(T.SALES_MANAGER)).send({ reason: 'Family emergency' });
    expect(res.status).toBe(200);
    expect(res.body.charge).toBeGreaterThan(0);
    const refund = await prisma.refund.findFirst({ where: { bookingId } });
    expect(Number(refund?.amount ?? 0)).toBe(Math.max(0, 14000 - res.body.charge));
  });
});

describe('dashboard & reports', () => {
  it('dashboard numbers come from the database', async () => {
    const res = await request(app).get('/api/dashboard').set(auth(T.SALES_MANAGER));
    expect(res.status).toBe(200);
    const enquiries = await prisma.enquiry.count({ where: { isStub: false, deletedAt: null } });
    expect(res.body.kpis.newEnquiries).toBe(enquiries);
    expect(res.body.kpis.quotationsSent).toBe(1);
    expect(res.body.enquiriesByMonth).toHaveLength(12);
    expect(res.body.funnel[0].count).toBe(enquiries);
    expect(res.body.funnel[4].count).toBe(1);
  });

  it('consultant dashboard is scoped to their own enquiries', async () => {
    const res = await request(app).get('/api/dashboard').set(auth(T.C2));
    const mine = await prisma.enquiry.count({ where: { isStub: false, deletedAt: null, assignedToId: U.C2.id } });
    expect(res.body.kpis.newEnquiries).toBe(mine);
  });

  it('reports return rows and export to CSV, Excel and PDF', async () => {
    const src = await request(app).get('/api/reports/enquiries-by/source').set(auth(T.SALES_MANAGER));
    expect(src.status).toBe(200);
    expect(src.body.rows.find((r: { key: string }) => r.key === 'GOOGLE_ADS').enquiries).toBe(1);
    expect((await request(app).get('/api/reports/consultants?format=xlsx').set(auth(T.SALES_MANAGER))).headers['content-type']).toContain('spreadsheetml');
    expect((await request(app).get('/api/reports/lost-reasons?format=pdf').set(auth(T.SALES_MANAGER))).headers['content-type']).toContain('pdf');
    expect((await request(app).get('/api/reports/consultants').set(auth(T.C1))).status).toBe(403);
  });
});

describe('webhooks', () => {
  const appSecret = 'test-app-secret';
  const sign = (body: string) => 'sha256=' + crypto.createHmac('sha256', appSecret).update(body).digest('hex');

  beforeAll(async () => {
    const { saveCredentials, setStatus } = await import('../../src/integrations/registry');
    await saveCredentials('whatsapp', { phoneNumberId: '123', businessAccountId: '456', accessToken: 'x', appSecret, verifyToken: 'verify-me' });
    await setStatus('whatsapp', false, 'not verified in tests');
  });

  it('verification handshake', async () => {
    const res = await request(app).get('/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42');
    expect(res.text).toBe('42');
    expect((await request(app).get('/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42')).status).toBe(403);
  });

  it('a forged WhatsApp delivery cannot block the genuine one for the same message', async () => {
    const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '919812300077', profile: { name: 'Forge Test' } }], messages: [{ id: 'wamid.FORGE1', from: '919812300077', type: 'text', text: { body: 'Hi' } }] } }] }] });
    const forged = await request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', 'sha256=deadbeef').send(body);
    expect(forged.status).toBe(401);
    const real = await request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
    expect(real.status).toBe(200);
    await waitFor(async () => (await prisma.webhookEvent.findFirst({ where: { provider: 'whatsapp', eventId: 'msg:wamid.FORGE1' } }))?.status === 'PROCESSED');
    expect(await prisma.message.count({ where: { externalId: 'wamid.FORGE1' } })).toBe(1);
    const ev = await prisma.webhookEvent.findFirstOrThrow({ where: { provider: 'whatsapp', eventId: 'msg:wamid.FORGE1' } });
    expect(ev.signatureValid).toBe(true);
    expect(ev.status).toBe('PROCESSED');
  });

  it('an oversized upload is a 413, not a server error', async () => {
    const res = await request(app)
      .post('/api/documents')
      .set(auth(T.SUPER_ADMIN))
      .field('kind', 'OTHER')
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1), { filename: 'big.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(413);
  });

  it('rejects an invalid signature', async () => {
    const body = JSON.stringify({ entry: [] });
    const res = await request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', 'sha256=deadbeef').send(body);
    expect(res.status).toBe(401);
  });

  it('inbound WhatsApp matches the website click stub, and duplicate deliveries are ignored', async () => {
    const body = JSON.stringify({
      entry: [{ changes: [{ value: { contacts: [{ wa_id: '919812345678', profile: { name: 'Kavita' } }], messages: [{ id: 'wamid.TEST1', from: '919812345678', type: 'text', text: { body: 'Hello TravelBit Holidays, I am interested in booking the Kedarnath Yatra package. Please share pricing and itinerary details.' } }] } }] }],
    });
    for (let i = 0; i < 2; i++) {
      const res = await request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
      expect(res.status).toBe(200);
    }
    await waitFor(async () => (await prisma.message.count({ where: { externalId: 'wamid.TEST1' } })) === 1);
    expect(await prisma.message.count({ where: { externalId: 'wamid.TEST1' } })).toBe(1);
    expect(await prisma.webhookEvent.count({ where: { provider: 'whatsapp', eventId: 'msg:wamid.TEST1' } })).toBe(1);
    const stub = await prisma.enquiry.findFirstOrThrow({ where: { source: 'WHATSAPP_CLICK' }, include: { customer: true } });
    expect(stub.isStub).toBe(false);
    expect(stub.customer?.name).toBe('Kavita');
    expect(stub.customer?.phone).toBe('+919812345678');
  });

  it('delivery status webhooks update message status', async () => {
    const msg = await prisma.message.findFirstOrThrow({ where: { status: 'NOT_SENT' } });
    await prisma.message.update({ where: { id: msg.id }, data: { externalId: 'wamid.OUT1', status: 'SENT' } });
    const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.OUT1', status: 'read' }] } }] }] });
    await request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
    await waitFor(async () => (await prisma.message.findUniqueOrThrow({ where: { id: msg.id } })).status === 'READ');
    expect((await prisma.message.findUniqueOrThrow({ where: { id: msg.id } })).status).toBe('READ');
  });
});

describe('one Meta app: Messenger, Instagram, two WhatsApp numbers', () => {
  const secret = 'single-meta-app-secret';
  const sign = (body: string) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
  const post = (body: object) => {
    const raw = JSON.stringify(body);
    return request(app).post('/api/webhooks/meta').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(raw)).send(raw);
  };
  const dm = (object: 'page' | 'instagram', from: string, to: string, mid: string, text: string, echo = false) => ({
    object,
    entry: [{ id: to, messaging: [{ sender: { id: echo ? to : from }, recipient: { id: echo ? from : to }, timestamp: Date.now(), message: { mid, text, ...(echo ? { is_echo: true } : {}) } }] }],
  });

  beforeAll(async () => {
    const { saveCredentials, setStatus } = await import('../../src/integrations/registry');
    await saveCredentials('meta_app', { appId: '1', appSecret: secret, verifyToken: 'one-app-token' });
    await saveCredentials('whatsapp2', { phoneNumberId: 'PN2', businessAccountId: 'WABA2', displayNumber: '+91 88824 71930' });
    await setStatus('whatsapp2', false, 'not verified in tests');
  });

  it('the shared verify token completes the handshake on every Meta webhook URL', async () => {
    for (const path of ['meta', 'whatsapp', 'meta-leads']) {
      const res = await request(app).get(`/api/webhooks/${path}?hub.mode=subscribe&hub.verify_token=one-app-token&hub.challenge=7`);
      expect(res.text).toBe('7');
    }
    expect((await request(app).get('/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=7')).status).toBe(403);
  });

  it('rejects a Meta delivery that is not signed with a configured app secret', async () => {
    const raw = JSON.stringify(dm('page', 'PSID-X', 'PAGE1', 'm_forged', 'hi'));
    const res = await request(app).post('/api/webhooks/meta').set('Content-Type', 'application/json').set('X-Hub-Signature-256', 'sha256=deadbeef').send(raw);
    expect(res.status).toBe(401);
    expect(await prisma.message.count({ where: { externalId: 'm_forged' } })).toBe(0);
  });

  it('a Messenger message creates a Facebook lead and chat; the same sender stays one customer', async () => {
    expect((await post(dm('page', 'PSID-1', 'PAGE1', 'm_fb_1', 'Hi, planning a Kashmir trip for 4'))).status).toBe(200);
    await waitFor(async () => (await prisma.message.count({ where: { externalId: 'm_fb_1' } })) === 1);
    const conv = await prisma.conversation.findFirstOrThrow({ where: { channel: 'MESSENGER', externalId: 'PSID-1' }, include: { customer: { include: { enquiries: true } } } });
    expect(conv.unreadCount).toBe(1);
    expect(conv.customer.enquiries).toHaveLength(1);
    expect(conv.customer.enquiries[0].source).toBe('FACEBOOK');

    await post(dm('page', 'PSID-1', 'PAGE1', 'm_fb_2', 'Any update?'));
    await waitFor(async () => (await prisma.message.count({ where: { externalId: 'm_fb_2' } })) === 1);
    expect(await prisma.conversation.count({ where: { channel: 'MESSENGER', externalId: 'PSID-1' } })).toBe(1);
    expect(await prisma.enquiry.count({ where: { customerId: conv.customerId } })).toBe(1);

    // A reply typed in the Page inbox arrives as an echo and is shown as outbound.
    await post(dm('page', 'PSID-1', 'PAGE1', 'm_fb_echo', 'Sharing options shortly', true));
    await waitFor(async () => (await prisma.message.count({ where: { externalId: 'm_fb_echo' } })) === 1);
    expect((await prisma.message.findUniqueOrThrow({ where: { externalId: 'm_fb_echo' } })).direction).toBe('OUTBOUND');

    // Replying from the CRM without a connected Page is saved as not sent, never as sent.
    const reply = await request(app).post('/api/inbox/start').set(auth(T.SUPER_ADMIN)).send({ customerId: conv.customerId, channel: 'MESSENGER', text: 'Hello!' });
    expect(reply.status).toBe(200);
    expect(reply.body.sent).toBe(false);
    expect(reply.body.status).toBe('NOT_SENT');
  });

  it('an Instagram DM lands in the Instagram tab as an Instagram lead', async () => {
    await post(dm('instagram', 'IGSID-1', 'IG1', 'm_ig_1', 'Price for Ladakh bike trip?'));
    await waitFor(async () => (await prisma.message.count({ where: { externalId: 'm_ig_1' } })) === 1);
    const conv = await prisma.conversation.findFirstOrThrow({ where: { channel: 'INSTAGRAM', externalId: 'IGSID-1' }, include: { customer: { include: { enquiries: true } } } });
    expect(conv.customer.enquiries[0].source).toBe('INSTAGRAM');
    const tab = await request(app).get('/api/inbox/contacts?tab=instagram').set(auth(T.SUPER_ADMIN));
    expect(tab.body.items.some((i: { customer: { id: string } }) => i.customer.id === conv.customerId)).toBe(true);
    // Messenger and Instagram cannot be cold-messaged: only people who wrote first.
    const other = await prisma.customer.create({ data: { name: 'No DM yet' } });
    const res = await request(app).post('/api/inbox/start').set(auth(T.SUPER_ADMIN)).send({ customerId: other.id, channel: 'INSTAGRAM', text: 'Hi' });
    expect(res.status).toBe(400);
  });

  it('a message to WhatsApp number 2 is filed on that line', async () => {
    await post({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PN2' }, contacts: [{ wa_id: '919800011122', profile: { name: 'Line Two' } }], messages: [{ id: 'wamid.LINE2', from: '919800011122', type: 'text', text: { body: 'Hello' } }] } }] }],
    });
    await waitFor(async () => (await prisma.message.count({ where: { externalId: 'wamid.LINE2' } })) === 1);
    const msg = await prisma.message.findUniqueOrThrow({ where: { externalId: 'wamid.LINE2' }, include: { conversation: true } });
    expect(msg.conversation.account).toBe('whatsapp2');
    const status = await request(app).get('/api/inbox/status').set(auth(T.SUPER_ADMIN));
    expect(status.body.whatsappLines.map((l: { key: string }) => l.key)).toEqual(['whatsapp', 'whatsapp2']);
  });

  it('coexistence: replies typed on the phone app and shared history land in the chat without opening leads', async () => {
    const enquiriesBefore = await prisma.enquiry.count();
    await post({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'WABA2',
          changes: [
            {
              field: 'smb_message_echoes',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: 'PN2' },
                message_echoes: [{ from: '918882471930', to: '919800033344', id: 'wamid.ECHO1', timestamp: '1765000000', type: 'text', text: { body: 'Sent from the phone' } }],
              },
            },
            {
              field: 'history',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: 'PN2' },
                history: [
                  {
                    metadata: { phase: 1, chunk_order: 1, progress: 100 },
                    threads: [
                      {
                        id: '919800055566',
                        context: { wa_id: '919800055566' },
                        messages: [
                          { from: '919800055566', id: 'wamid.H1', timestamp: '1760000000', type: 'text', text: { body: 'Old question' }, history_context: { status: 'READ' } },
                          { from: '918882471930', id: 'wamid.H2', timestamp: '1760000100', type: 'text', text: { body: 'Old answer' }, history_context: { status: 'DELIVERED' } },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await waitFor(async () => (await prisma.message.count({ where: { externalId: { in: ['wamid.ECHO1', 'wamid.H1', 'wamid.H2'] } } })) === 3);
    const echo = await prisma.message.findUniqueOrThrow({ where: { externalId: 'wamid.ECHO1' }, include: { conversation: { include: { customer: true } } } });
    expect(echo.direction).toBe('OUTBOUND');
    expect(echo.conversation.account).toBe('whatsapp2');
    expect(echo.conversation.customer.phone).toBe('+919800033344');
    const h1 = await prisma.message.findUniqueOrThrow({ where: { externalId: 'wamid.H1' } });
    const h2 = await prisma.message.findUniqueOrThrow({ where: { externalId: 'wamid.H2' } });
    expect([h1.direction, h2.direction, h2.status]).toEqual(['INBOUND', 'OUTBOUND', 'DELIVERED']);
    expect(h1.conversationId).toBe(h2.conversationId);
    expect(await prisma.enquiry.count()).toBe(enquiriesBefore);
  });

  it('coexistence: Meta removing the CRM marks that WhatsApp line as disconnected', async () => {
    const { setStatus, getCredentials } = await import('../../src/integrations/registry');
    await setStatus('whatsapp2', true);
    await post({
      object: 'whatsapp_business_account',
      entry: [{ id: 'WABA2', changes: [{ field: 'account_update', value: { event: 'PARTNER_REMOVED', disconnection_info: { reason: 'PRIMARY_INACTIVITY' } } }] }],
    });
    await waitFor(async () => (await getCredentials('whatsapp2'))?.status === 'ERROR');
    await setStatus('whatsapp2', false, 'not verified in tests');
  });
});

describe('chat workspace (sidebar channels)', () => {
  let custId: string;
  beforeAll(async () => {
    const c = await prisma.customer.create({ data: { name: 'Insta Lead Priya', phone: '+919811100001' } });
    custId = c.id;
    await prisma.enquiry.create({ data: { code: 'TB-ENQ-IG0001', source: 'INSTAGRAM', customerId: c.id, assignedToId: U.C1.id, packageInterest: 'Kashmir' } });
  });

  it('an Instagram lead shows in the Instagram tab before anyone has messaged them', async () => {
    const res = await request(app).get('/api/inbox/contacts?tab=instagram').set(auth(T.C1));
    expect(res.status).toBe(200);
    const row = res.body.items.find((i: { customer: { id: string } }) => i.customer.id === custId);
    expect(row).toBeTruthy();
    expect(row.enquiry.code).toBe('TB-ENQ-IG0001');
    expect(row.lastMessage).toBeNull();
    // not in an unrelated tab
    const gmail = await request(app).get('/api/inbox/contacts?tab=gmail').set(auth(T.C1));
    expect(gmail.body.items.some((i: { customer: { id: string } }) => i.customer.id === custId)).toBe(false);
  });

  it('consultants only see their own customers', async () => {
    const res = await request(app).get('/api/inbox/contacts?tab=instagram').set(auth(T.C2));
    expect(res.body.items.some((i: { customer: { id: string } }) => i.customer.id === custId)).toBe(false);
    expect((await request(app).get(`/api/inbox/customers/${custId}/thread`).set(auth(T.C2))).status).toBe(404);
  });

  it('starting a chat with an unfilled {{placeholder}} is refused', async () => {
    const res = await request(app).post('/api/inbox/start').set(auth(T.C1)).send({ customerId: custId, channel: 'WHATSAPP', text: 'Hi, your {{packageName}} quote is ready' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('placeholders');
  });

  it('replying, logging a call and adding a note all land in one thread', async () => {
    const wa = await request(app).post('/api/inbox/start').set(auth(T.C1)).send({ customerId: custId, channel: 'WHATSAPP', text: 'Namaste Priya, thanks for your Kashmir enquiry!' });
    expect(wa.status).toBe(200);
    expect(wa.body.sent).toBe(false); // WhatsApp not connected in tests → saved with a manual-send link
    expect(wa.body.fallbackUrl).toContain('wa.me');
    expect((await request(app).post('/api/inbox/start').set(auth(T.C1)).send({ customerId: custId, channel: 'CALL', text: 'No answer' })).body.status).toBe('LOGGED');
    expect((await request(app).post('/api/inbox/start').set(auth(T.C1)).send({ customerId: custId, channel: 'NOTE', text: 'Prefers evening calls' })).body.status).toBe('LOGGED');

    const thread = await request(app).get(`/api/inbox/customers/${custId}/thread`).set(auth(T.C1));
    expect(thread.status).toBe(200);
    expect(thread.body.messages.map((m: { channel: string }) => m.channel)).toEqual(['WHATSAPP', 'CALL', 'NOTE']);
    // now also listed under WhatsApp and Phone, with the latest message as preview
    const waTab = await request(app).get('/api/inbox/contacts?tab=whatsapp').set(auth(T.C1));
    expect(waTab.body.items.find((i: { customer: { id: string } }) => i.customer.id === custId)?.lastMessage?.channel).toBe('CALL');
    expect((await request(app).get('/api/inbox/contacts?tab=phone').set(auth(T.C1))).body.items.some((i: { customer: { id: string } }) => i.customer.id === custId)).toBe(true);
  });

  it('emailing a customer without an email address is a clear 400, not a server error', async () => {
    const res = await request(app).post('/api/inbox/start').set(auth(T.C1)).send({ customerId: custId, channel: 'EMAIL', text: 'Hello' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/no email/i);
  });
});

describe('public legal pages (Meta app settings links)', () => {
  it('privacy policy, data deletion and terms are public HTML with the company details', async () => {
    for (const path of ['/privacy-policy', '/data-deletion', '/terms']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('TravelBit');
    }
    expect((await request(app).get('/privacy-policy')).text).toContain('WhatsApp');
  });
});

describe('import old WhatsApp chats', () => {
  const file = Buffer.from(`10/12/26, 3:45 pm - +91 98000 77788: Hi, Goa trip?
10/12/26, 3:47 pm - TravelBit Holidays: Sure, sending options
11/12/26, 10:00 am - +91 98000 77788: Thanks`);

  it('previews the senders, then files the messages in the customer chat; importing twice adds nothing', async () => {
    const pre = await request(app).post('/api/inbox/import-whatsapp/preview').set(auth(T.SUPER_ADMIN)).attach('file', file, 'WhatsApp Chat with +91 98000 77788.txt');
    expect(pre.status).toBe(200);
    expect(pre.body.total).toBe(3);
    expect(pre.body.guess).toMatchObject({ businessSender: 'TravelBit Holidays', phone: '+919800077788' });

    const send = () =>
      request(app)
        .post('/api/inbox/import-whatsapp')
        .set(auth(T.SUPER_ADMIN))
        .field('phone', '+91 98000 77788')
        .field('customerName', 'Goa Lead')
        .field('businessSender', 'TravelBit Holidays')
        .attach('file', file, 'WhatsApp Chat with +91 98000 77788.txt');
    const first = await send();
    expect(first.status).toBe(200);
    expect(first.body.imported).toBe(3);
    const msgs = await prisma.message.findMany({ where: { conversationId: first.body.conversationId }, orderBy: { createdAt: 'asc' } });
    expect(msgs.map((m) => m.direction)).toEqual(['INBOUND', 'OUTBOUND', 'INBOUND']);
    expect((await send()).body).toMatchObject({ imported: 0, skipped: 3 });
  });
});
