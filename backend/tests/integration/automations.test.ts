/**
 * Built-in automations, end-to-end against the test database.
 * Office hours are opened 24×7 and quiet hours switched off so results do not depend on the clock.
 */
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { resetDatabase, getApp, createUser, login, createWebsiteKey, auth } from './helpers';

let app: Express;
let prisma: typeof import('../../src/lib/prisma').prisma;
let A: typeof import('../../src/services/automation');
let setSetting: typeof import('../../src/lib/settings').setSetting;
let apiKey: string;
const T: Record<string, string> = {};
const U: Record<string, { id: string; email: string }> = {};

const ALWAYS_OPEN = { timezone: 'Asia/Kolkata', days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59', holidays: [] };
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const CLOSED_TODAY = () => ({ timezone: 'Asia/Kolkata', days: [0, 1, 2, 3, 4, 5, 6], start: '09:30', end: '19:30', holidays: [todayIST()] });

beforeAll(async () => {
  await resetDatabase();
  prisma = (await import('../../src/lib/prisma')).prisma;
  A = await import('../../src/services/automation');
  setSetting = (await import('../../src/lib/settings')).setSetting;
  app = await getApp();
  apiKey = await createWebsiteKey();
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'OPERATIONS', 'ACCOUNTS'] as const) {
    U[role] = await createUser(role);
    T[role] = (await login(app, U[role].email)).token;
  }
  U.C1 = await createUser('CONSULTANT', { name: 'Consultant One' });
  T.C1 = (await login(app, U.C1.email)).token;
  await setSetting('automation', { officeHours: ALWAYS_OPEN, quietHours: { enabled: false, start: '21:30', end: '08:30' }, dryRun: false });
});

afterAll(async () => {
  await A?.drainAutomations();
  await prisma?.$disconnect();
});

const submit = (form: string, payload: Record<string, unknown>) =>
  request(app)
    .post('/api/public/enquiries')
    .set('X-Api-Key', apiKey)
    .set('Origin', 'https://travelbitholidays.co')
    .send({ form_id: form, page_url: 'https://travelbitholidays.co/', ...payload });

async function newEnquiry(phone: string, extra: Record<string, unknown> = {}) {
  const res = await submit('planMyTripForm', { name: `Lead ${phone}`, phone, package: 'Kedarnath Yatra', adults: '2 Adults (Couple)', email: `lead${phone}@example.com`, ...extra });
  expect(res.status).toBe(201);
  await A.drainAutomations();
  return prisma.enquiry.findFirstOrThrow({ where: { customer: { phone: `+91${phone}` } }, orderBy: { createdAt: 'desc' } });
}

describe('automation API & permissions', () => {
  it('built-in rules are seeded', async () => {
    const res = await request(app).get('/api/automations/rules').set(auth(T.SUPER_ADMIN));
    expect(res.status).toBe(200);
    const keys = res.body.map((r: { key: string }) => r.key);
    for (const k of ['sales.welcome', 'sales.off_hours', 'sales.quote_drip', 'sales.untouched_escalate', 'sales.cold_revival']) expect(keys).toContain(k);
    expect(await prisma.messageTemplate.count({ where: { key: { in: ['welcome_enquiry', 'welcome_enquiry_en', 'quote_drip_day1', 'quote_drip_day7'] } } })).toBe(4);
  });

  it('consultants cannot open the automation console; managers can read but not change it', async () => {
    expect((await request(app).get('/api/automations/overview').set(auth(T.C1))).status).toBe(403);
    expect((await request(app).get('/api/automations/overview').set(auth(T.SALES_MANAGER))).status).toBe(200);
    expect((await request(app).put('/api/automations/controls').set(auth(T.SALES_MANAGER)).send({ dryRun: true })).status).toBe(403);
  });

  it('validates rules: unknown actions are refused, built-in rules cannot be deleted', async () => {
    const bad = await request(app).post('/api/automations/rules').set(auth(T.SUPER_ADMIN)).send({ name: 'Bad', trigger: 'ENQUIRY_CREATED', actions: [{ type: 'DROP_TABLE' }] });
    expect(bad.status).toBe(422);
    const ok = await request(app)
      .post('/api/automations/rules')
      .set(auth(T.SUPER_ADMIN))
      .send({ name: 'VIP budget alert', trigger: 'ENQUIRY_CREATED', conditions: { minBudget: 200000 }, actions: [{ type: 'NOTIFY_STAFF', to: 'MANAGERS', title: 'VIP lead {{enquiryCode}}' }] });
    expect(ok.status).toBe(201);
    expect((await request(app).delete(`/api/automations/rules/${ok.body.id}`).set(auth(T.SUPER_ADMIN))).status).toBe(200);
    const sys = await prisma.automationRule.findUniqueOrThrow({ where: { key: 'sales.welcome' } });
    expect((await request(app).delete(`/api/automations/rules/${sys.id}`).set(auth(T.SUPER_ADMIN))).status).toBe(400);
  });

  it('settings are validated', async () => {
    expect((await request(app).put('/api/settings/automation').set(auth(T.SUPER_ADMIN)).send({ quietHours: { start: "25:00" } })).status).toBe(422);
    expect((await request(app).put('/api/automations/settings').set(auth(T.SUPER_ADMIN)).send({ rateLimits: { maxOutboundPerCustomerPerDay: 0 } })).status).toBe(422);
    const ok = await request(app).put('/api/automations/settings').set(auth(T.SUPER_ADMIN)).send({ quoteExpiryReminderHours: 24 });
    expect(ok.status).toBe(200);
    expect(ok.body.officeHours.start).toBe('00:00'); // other groups kept
  });
});

describe('Phase 1 – lead intake', () => {
  it('a new website enquiry gets a welcome attempt; with no channel connected it is not reported as sent and a manual task is created', async () => {
    const e = await newEnquiry('9811100001');
    const job = await prisma.scheduledAction.findUniqueOrThrow({ where: { idempotencyKey: `rule:sales.welcome:${e.id}` } });
    expect(job.status).toBe('COMPLETED');
    const run = await prisma.automationRun.findFirstOrThrow({ where: { scheduledActionId: job.id } });
    expect(['SKIPPED', 'FAILED', 'PARTIAL']).toContain(run.status);
    expect(await prisma.message.count({ where: { direction: 'OUTBOUND', status: 'SENT', conversation: { customerId: e.customerId! } } })).toBe(0);
    const task = await prisma.followUp.findFirst({ where: { enquiryId: e.id, status: 'PENDING' } });
    expect(task?.title).toMatch(/welcome/i);
    // off-hours rule did not fire inside office hours
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: `rule:sales.off_hours:${e.id}` } })).toBe(0);
  });

  it('the same event twice queues the job once (idempotency key)', async () => {
    const e = await prisma.enquiry.findFirstOrThrow({ where: { customer: { phone: '+919811100001' } } });
    A.emitAutomationEvent('ENQUIRY_CREATED', { entityType: 'Enquiry', entityId: e.id, enquiryId: e.id, customerId: e.customerId!, dedupeKey: e.id });
    A.emitAutomationEvent('ENQUIRY_CREATED', { entityType: 'Enquiry', entityId: e.id, enquiryId: e.id, customerId: e.customerId!, dedupeKey: e.id });
    await A.drainAutomations();
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: `rule:sales.welcome:${e.id}` } })).toBe(1);
  });

  it('outside office hours: off-hours reply attempt plus a call task at the next opening', async () => {
    await setSetting('automation', { officeHours: CLOSED_TODAY() });
    const e = await newEnquiry('9811100002');
    await setSetting('automation', { officeHours: ALWAYS_OPEN });
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: `rule:sales.off_hours:${e.id}` } })).toBe(1);
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: `rule:sales.welcome:${e.id}` } })).toBe(0);
    const tasks = await prisma.followUp.findMany({ where: { enquiryId: e.id, status: 'PENDING' } });
    expect(tasks.some((t) => /call/i.test(t.title ?? "") && t.dueAt > new Date())).toBe(true);
  });

  it('dry-run logs what would happen without sending anything', async () => {
    await setSetting('automation', { dryRun: true });
    const e = await newEnquiry('9811100003');
    await setSetting('automation', { dryRun: false });
    const job = await prisma.scheduledAction.findUniqueOrThrow({ where: { idempotencyKey: `rule:sales.welcome:${e.id}` } });
    const run = await prisma.automationRun.findFirstOrThrow({ where: { scheduledActionId: job.id } });
    expect(run.status).toBe('DRY_RUN');
    expect(await prisma.message.count({ where: { direction: 'OUTBOUND', conversation: { customerId: e.customerId! } } })).toBe(0);
    expect(await prisma.followUp.count({ where: { enquiryId: e.id, status: 'PENDING', title: { contains: 'welcome', mode: 'insensitive' } } })).toBe(0);
  });

  it('the kill switch stops new automation work', async () => {
    await request(app).put('/api/automations/controls').set(auth(T.SUPER_ADMIN)).send({ enabled: false }).expect(200);
    const e = await newEnquiry('9811100004');
    await request(app).put('/api/automations/controls').set(auth(T.SUPER_ADMIN)).send({ enabled: true }).expect(200);
    expect(await prisma.scheduledAction.count({ where: { entityId: e.id } })).toBe(0);
  });
});

describe('Phase 1 – quotation drip', () => {
  let enquiryId: string;
  let customerId: string;
  let quoteId: string;

  it('marking a quotation sent schedules the Day 1/3/7 drip', async () => {
    const e = await newEnquiry('9811100010');
    enquiryId = e.id;
    customerId = e.customerId!;
    await prisma.enquiry.update({ where: { id: e.id }, data: { assignedToId: U.C1.id } });
    const q = await request(app)
      .post('/api/quotations')
      .set(auth(T.C1))
      .send({ enquiryId, title: 'Kedarnath – Standard', adults: 2, items: [{ type: 'HOTEL', description: '3 nights', quantity: 3, unitCost: 2000, unitSell: 2600 }] });
    expect(q.status).toBe(201);
    quoteId = q.body.id;
    expect((await request(app).post(`/api/quotations/${quoteId}/mark-sent`).set(auth(T.C1)).send({ via: 'WHATSAPP_MANUAL' })).status).toBe(200);
    await A.drainAutomations();
    const drips = await prisma.scheduledAction.findMany({ where: { idempotencyKey: { startsWith: `drip:quote:${quoteId}:` } }, orderBy: { runAt: 'asc' } });
    expect(drips.map((d) => d.idempotencyKey)).toEqual([`drip:quote:${quoteId}:day1`, `drip:quote:${quoteId}:day3`, `drip:quote:${quoteId}:day7`]);
    expect(drips.every((d) => d.status === 'PENDING' && d.runAt > new Date())).toBe(true);
    // marking sent again does not duplicate the drip
    await request(app).post(`/api/quotations/${quoteId}/mark-sent`).set(auth(T.C1)).send({ via: 'WHATSAPP_MANUAL' });
    await A.drainAutomations();
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: { startsWith: `drip:quote:${quoteId}:` } } })).toBe(3);
  });

  it('a customer reply cancels the pending drip', async () => {
    const conv = await prisma.conversation.create({ data: { customerId, channel: 'WHATSAPP', externalId: '919811100010' } });
    const m = await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: 'Thoda discount milega?', status: 'RECEIVED' } });
    A.onInboundMessage({ customerId, enquiryId, messageId: m.id, channel: 'WHATSAPP', text: m.body });
    await A.drainAutomations();
    const drips = await prisma.scheduledAction.findMany({ where: { idempotencyKey: { startsWith: `drip:quote:${quoteId}:` } } });
    expect(drips.every((d) => d.status === 'CANCELLED')).toBe(true);
    expect(drips[0].cancelReason).toMatch(/replied/i);
  });

  it('a won/lost enquiry cancels every pending job for it', async () => {
    await prisma.scheduledAction.create({ data: { idempotencyKey: `test:pending:${enquiryId}`, actionType: 'QUOTE_DRIP', entityType: 'Enquiry', entityId: enquiryId, runAt: new Date(Date.now() + 86_400_000) } });
    const res = await request(app).post(`/api/enquiries/${enquiryId}/status`).set(auth(T.C1)).send({ status: 'LOST', lostReason: 'PRICE_TOO_HIGH' });
    expect(res.status).toBe(200);
    await A.drainAutomations();
    expect((await prisma.scheduledAction.findUniqueOrThrow({ where: { idempotencyKey: `test:pending:${enquiryId}` } })).status).toBe('CANCELLED');
  });
});

describe('queue', () => {
  it('two workers never claim the same job (SKIP LOCKED)', async () => {
    const { claimDueActions } = await import('../../src/services/automation/queue');
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const sa = await prisma.scheduledAction.create({ data: { idempotencyKey: `test:claim:${i}`, actionType: 'NOOP_TEST', entityType: 'System', entityId: 'x', runAt: new Date(Date.now() - 1000) } });
      ids.push(sa.id);
    }
    const [a, b] = await Promise.all([claimDueActions(8), claimDueActions(8)]);
    const claimed = [...a, ...b].map((x) => x.id).filter((id) => ids.includes(id));
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(claimed.length).toBe(12);
    await prisma.scheduledAction.updateMany({ where: { id: { in: ids } }, data: { status: 'CANCELLED', lockedAt: null } });
  });

  it('a failing job backs off and is retried, then lands FAILED; Retry re-queues it', async () => {
    const sa = await prisma.scheduledAction.create({ data: { idempotencyKey: 'test:nohandler', actionType: 'NO_SUCH_JOB', entityType: 'System', entityId: 'x', runAt: new Date() } });
    await A.processScheduledActions();
    const after = await prisma.scheduledAction.findUniqueOrThrow({ where: { id: sa.id } });
    expect(after.status).toBe('FAILED');
    const run = await prisma.automationRun.findFirstOrThrow({ where: { scheduledActionId: sa.id } });
    expect(run.status).toBe('FAILED');
    const retry = await request(app).post(`/api/automations/runs/${run.id}/retry`).set(auth(T.SUPER_ADMIN));
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe('PENDING');
    await A.drainAutomations();
    await request(app).post(`/api/automations/scheduled/${sa.id}/cancel`).set(auth(T.SUPER_ADMIN)).send({}).expect(200);
  });
});

describe('Phase 2 – AI (optional)', () => {
  it('without a Gemini key: rule-based lead score still works and AI status says why', async () => {
    const status = await request(app).get('/api/automations/ai/status').set(auth(T.C1));
    expect(status.status).toBe(200);
    expect(status.body.available).toBe(false);
    const e = await newEnquiry('9811100020');
    const after = await prisma.enquiry.findUniqueOrThrow({ where: { id: e.id } });
    expect(after.leadScore).not.toBeNull();
    expect(['HOT', 'WARM', 'COLD']).toContain(after.leadTier);
    const run = await prisma.automationRun.findFirstOrThrow({ where: { entityId: e.id, rule: { key: 'ai.enrich_new' } } });
    expect(run.status).not.toBe('FAILED');
  });

  it('with Gemini (mocked): extraction fills only empty fields, never ID numbers', async () => {
    const { saveCredentials, setStatus } = await import('../../src/integrations/registry');
    const { __setGeminiTransport } = await import('../../src/services/automation/gemini');
    await saveCredentials('automation', { geminiApiKey: 'AIza-integration-test' });
    await setStatus('automation', true);
    const answers: Record<string, unknown> = {
      extract: { destination: 'Kedarnath', packageInterest: 'Overwritten?', adults: 3, children: 1, budget: 90000, departureCity: 'Delhi', specialRequirements: 'Senior needs wheelchair', intent: 'BOOKING', urgency: 'HIGH', language: 'hinglish', summary: 'Kedarnath 4 pax' },
      score: { score: 80, reason: 'Ready to book, dates near' },
    };
    let bodies = '';
    __setGeminiTransport(async (_url, init) => {
      bodies += init.body;
      const which = init.body.includes('You score sales leads') ? 'score' : 'extract';
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(answers[which]) }] } }] }), text: async () => '' };
    });
    try {
      const e = await newEnquiry('9811100021', { message: 'Kedarnath 3 adults 1 child, budget 90k. Aadhaar 1234 5678 9012' });
      const after = await prisma.enquiry.findUniqueOrThrow({ where: { id: e.id } });
      expect(after.packageInterest).toBe('Kedarnath Yatra'); // human/form value kept
      expect(after.adults).toBe(e.adults ?? 3);
      expect(after.children).toBe(1);
      expect(Number(after.budget)).toBe(90000);
      expect(after.aiExtractedAt).not.toBeNull();
      expect(JSON.stringify(after.aiExtractedJson)).not.toMatch(/1234\s?5678\s?9012/);
      expect(bodies).not.toMatch(/1234 5678 9012/);
      expect(after.leadScoreReason).toBe('Ready to book, dates near');

      const manual = await request(app).post(`/api/enquiries/${e.id}/ai-analyze`).set(auth(T.SUPER_ADMIN)).send({});
      expect(manual.status).toBe(200);
      expect(manual.body.score.via).toBe('ai');
    } finally {
      __setGeminiTransport(null);
      await setStatus('automation', false, 'test done');
    }
  });

  it('AI draft quote falls back to catalogue prices: 3 DRAFT tiers priced by the calculator', async () => {
    const pkg = await prisma.package.findFirstOrThrow({ where: { isActive: true, deletedAt: null, startingPrice: { gt: 0 } } });
    const e = await newEnquiry('9811100022');
    await prisma.enquiry.update({ where: { id: e.id }, data: { assignedToId: U.C1.id, packageId: pkg.id, adults: 2, children: 0, seniors: 0 } });
    const res = await request(app).post('/api/quotations/ai-draft').set(auth(T.C1)).send({ enquiryId: e.id, tiers: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.source).toBe('catalogue');
    expect(res.body.quotations).toHaveLength(3);
    for (const q of res.body.quotations) {
      expect(q.status).toBe('DRAFT');
      expect(Number(q.grandTotal)).toBeGreaterThan(0);
      expect(Number(q.gstAmount)).toBeGreaterThanOrEqual(0);
    }
    const totals = res.body.quotations.map((q: { grandTotal: string }) => Number(q.grandTotal));
    expect(totals[0]).toBeLessThanOrEqual(totals[1]);
    expect(totals[1]).toBeLessThanOrEqual(totals[2]);
    const preview = await request(app).post('/api/quotations/ai-draft').set(auth(T.C1)).send({ enquiryId: e.id, tiers: false, save: false });
    expect(preview.status).toBe(200);
    expect(preview.body.saved).toBe(false);
    expect(await prisma.quotation.count({ where: { enquiryId: e.id } })).toBe(3);
  });

  it('inbox: reply copilot explains when AI is off; thread shows the 24-hour window', async () => {
    const e = await prisma.enquiry.findFirstOrThrow({ where: { customer: { phone: '+919811100022' } } });
    const conv = await prisma.conversation.create({ data: { customerId: e.customerId!, channel: 'WHATSAPP', externalId: '919811100022' } });
    await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: 'Price kya hai?', status: 'RECEIVED' } });
    const sug = await request(app).post(`/api/inbox/conversations/${conv.id}/ai-replies`).set(auth(T.SUPER_ADMIN));
    expect(sug.status).toBe(200);
    expect(sug.body.ok).toBe(false);
    expect(sug.body.reason).toMatch(/Gemini|verified|key/i);
    const thread = await request(app).get(`/api/inbox/customers/${e.customerId}/thread`).set(auth(T.SUPER_ADMIN));
    expect(thread.body.serviceWindow.WHATSAPP.open).toBe(true);
  });

  it('an Instagram lead without a phone: a number in the reply is captured', async () => {
    const cust = await prisma.customer.create({ data: { name: 'Insta Lead' } });
    const conv = await prisma.conversation.create({ data: { customerId: cust.id, channel: 'INSTAGRAM', externalId: 'ig-123' } });
    const m = await prisma.message.create({ data: { conversationId: conv.id, channel: 'INSTAGRAM', direction: 'INBOUND', body: 'mera number 98111 00099 hai', status: 'RECEIVED' } });
    A.onInboundMessage({ customerId: cust.id, messageId: m.id, channel: 'INSTAGRAM', text: m.body });
    await A.drainAutomations();
    const after = await prisma.customer.findUniqueOrThrow({ where: { id: cust.id } });
    expect(after.phone).toBe('+919811100099');
  });
});

describe('Phase 3 – operations & accounts', () => {
  let bookingId: string;
  let customerId: string;
  const dayKey = (offset: number) => new Date(Date.now() + offset * 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10);

  it('a confirmed booking gets its operations checklist once', async () => {
    const e = await newEnquiry('9811100030');
    customerId = e.customerId!;
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(T.SUPER_ADMIN))
      .send({ enquiryId: e.id, title: 'Kedarnath Yatra with helicopter', startDate: dayKey(7), endDate: dayKey(11), paxCount: 2, totalAmount: 50000 });
    expect(res.status).toBe(201);
    bookingId = res.body.id;
    await A.drainAutomations();
    const services = await prisma.bookingService.findMany({ where: { bookingId } });
    const types = services.map((s) => s.type);
    for (const t of ['HOTEL', 'TRANSPORT', 'PERMIT', 'DARSHAN_PASS', 'HELICOPTER']) expect(types).toContain(t);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).checklistCreatedAt).not.toBeNull();
    expect(await prisma.followUp.count({ where: { bookingId, title: { startsWith: 'Confirm' } } })).toBe(1);
    // drips on the enquiry were cancelled when it became BOOKED
    expect(await prisma.scheduledAction.count({ where: { entityType: 'Enquiry', entityId: e.id, status: 'PENDING' } })).toBe(0);
    A.emitAutomationEvent('BOOKING_CONFIRMED', { entityType: 'Booking', entityId: bookingId, bookingId, customerId, dedupeKey: `${bookingId}:again` });
    await A.drainAutomations();
    expect(await prisma.bookingService.count({ where: { bookingId } })).toBe(services.length);
  });

  it('adding a service with a supplier sends the request directly – no approval (manual task when email is off)', async () => {
    const sup = await prisma.supplier.create({ data: { name: 'Hotel Shivalik', type: 'HOTEL', email: 'res@shivalik.example', phone: '+919811100031' } });
    const svc = await request(app).post(`/api/bookings/${bookingId}/services`).set(auth(T.OPERATIONS)).send({ type: 'HOTEL', description: 'Guptkashi 2N deluxe', supplierId: sup.id, serviceDate: dayKey(7) });
    expect(svc.status).toBe(201);
    await A.drainAutomations();
    expect(await prisma.automationApproval.count({ where: { kind: 'SUPPLIER_REQUEST', entityId: svc.body.id } })).toBe(0);
    const job = await prisma.scheduledAction.findFirstOrThrow({ where: { idempotencyKey: { startsWith: 'rule:ops.supplier_request:' }, entityId: svc.body.id } });
    const run = await prisma.automationRun.findFirstOrThrow({ where: { scheduledActionId: job.id }, orderBy: { createdAt: 'desc' } });
    expect(run.summary).toMatch(/not sent|manual task/i); // SMTP not connected in tests
    expect(await prisma.followUp.count({ where: { bookingId, title: { contains: 'Hotel Shivalik' } } })).toBe(1);
    // manual button
    const manual = await request(app).post(`/api/bookings/${bookingId}/services/${svc.body.id}/request-supplier`).set(auth(T.OPERATIONS)).send({});
    expect(manual.status).toBe(200);
    expect(manual.body.status).toBe('NOT_SENT');
  });

  it('T-7 scan queues the pre-trip message once per booking and date', async () => {
    const { scanPreTrip } = await import('../../src/services/automation/workflows/operations');
    await scanPreTrip();
    await scanPreTrip();
    await A.drainAutomations();
    const jobs = await prisma.scheduledAction.findMany({ where: { idempotencyKey: { startsWith: `rule:ops.pretrip_t7:${bookingId}:t7:` } } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe('COMPLETED');
  });

  it('T-1 without driver details is held (deferred), not sent', async () => {
    const b = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    await prisma.booking.update({ where: { id: bookingId }, data: { startDate: new Date(`${dayKey(1)}T00:00:00.000Z`) } });
    const { scanPreTrip } = await import('../../src/services/automation/workflows/operations');
    await scanPreTrip();
    await A.drainAutomations();
    const job = await prisma.scheduledAction.findFirstOrThrow({ where: { idempotencyKey: { startsWith: `rule:ops.pretrip_t1:${bookingId}:` } } });
    const istHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(new Date()));
    if (istHour < 18) {
      expect(job.status).toBe('PENDING');
      expect(job.lastError).toMatch(/DRIVER_DETAILS_MISSING/);
      expect(await prisma.notification.count({ where: { title: { contains: 'Driver details missing' } } })).toBeGreaterThan(0);
    } else {
      expect(job.status).toBe('COMPLETED');
    }
    await prisma.scheduledAction.update({ where: { id: job.id }, data: { status: 'CANCELLED' } });
    await prisma.booking.update({ where: { id: bookingId }, data: { startDate: b.startDate } });
  });

  it('a mid-trip negative reply raises an urgent alert', async () => {
    const { classifyTripReply } = await import('../../src/services/automation/workflows/operations');
    expect(classifyTripReply('Sab badhiya 👍')).toBe('positive');
    expect(classifyTripReply('driver nahi aaya, bahut dikkat ho rahi hai')).toBe('negative');
    expect(classifyTripReply('kal kitne baje nikalna hai?')).toBe('neutral');
    await prisma.booking.update({ where: { id: bookingId }, data: { startDate: new Date(`${dayKey(-1)}T00:00:00.000Z`), endDate: new Date(`${dayKey(3)}T00:00:00.000Z`), status: 'ON_TRIP' } });
    const conv = await prisma.conversation.create({ data: { customerId, channel: 'WHATSAPP', externalId: '919811100030' } });
    await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'OUTBOUND', body: 'Sab smooth chal raha hai?', status: 'SENT', meta: { automation: true, rule: 'ops.midtrip_checkin' } } });
    const m = await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: 'Hotel me hot water nahi hai, bahut problem', status: 'RECEIVED' } });
    A.onInboundMessage({ customerId, messageId: m.id, channel: 'WHATSAPP', text: m.body });
    await A.drainAutomations();
    const job = await prisma.scheduledAction.findUniqueOrThrow({ where: { idempotencyKey: `rule:ops.midtrip_negative:${m.id}` } });
    expect(job.status).toBe('COMPLETED');
    expect(await prisma.followUp.count({ where: { bookingId, title: { startsWith: 'URGENT' } } })).toBe(1);
    expect(await prisma.notification.count({ where: { title: { startsWith: 'URGENT: problem reported' } } })).toBeGreaterThan(0);
  });

  it('payment → receipt attempt; full payment → GST invoice waits for Accounts approval; approving issues it', async () => {
    const pay = await request(app).post('/api/accounts/payments').set(auth(T.ACCOUNTS)).send({ bookingId, amount: 50000, mode: 'UPI', reference: 'UTR123456', paidAt: new Date().toISOString() });
    expect(pay.status).toBe(201);
    await A.drainAutomations();
    const receiptRun = await prisma.automationRun.findFirstOrThrow({ where: { entityId: pay.body.id, rule: { key: 'accounts.receipt' } } });
    expect(receiptRun.status).not.toBe('SUCCESS'); // no channel connected → honestly not sent
    const ap = await prisma.automationApproval.findFirstOrThrow({ where: { kind: 'INVOICE_ISSUE', entityId: bookingId, status: 'PENDING' } });
    const ok = await request(app).post(`/api/automations/approvals/${ap.id}/approve`).set(auth(T.ACCOUNTS)).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await prisma.invoice.count({ where: { bookingId, isCancelled: false } })).toBe(1);
  });

  it('payment reminder fires on the configured day before the balance due date', async () => {
    const e = await newEnquiry('9811100032');
    const res = await request(app).post('/api/bookings').set(auth(T.SUPER_ADMIN)).send({ enquiryId: e.id, title: 'Manali family trip', startDate: dayKey(30), endDate: dayKey(35), paxCount: 4, totalAmount: 80000, balanceDueDate: dayKey(3) });
    expect(res.status).toBe(201);
    await A.drainAutomations();
    const { scanPaymentsDue } = await import('../../src/services/automation/workflows/accounts');
    await scanPaymentsDue();
    await A.drainAutomations();
    const jobs = await prisma.scheduledAction.findMany({ where: { idempotencyKey: { startsWith: `rule:accounts.payment_reminder:${res.body.id}:` } } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].idempotencyKey).toContain(':d3');
  });

  it('cancelling a booking cancels everything still queued for it', async () => {
    const b2 = await prisma.booking.findFirstOrThrow({ where: { title: 'Manali family trip' } });
    await prisma.scheduledAction.create({ data: { idempotencyKey: `test:bk:${b2.id}`, actionType: 'RULE', entityType: 'Booking', entityId: b2.id, runAt: new Date(Date.now() + 86_400_000) } });
    const c = await request(app).post(`/api/bookings/${b2.id}/cancel`).set(auth(T.SUPER_ADMIN)).send({ reason: 'Customer changed plans' });
    expect(c.status).toBe(200);
    expect((await prisma.scheduledAction.findUniqueOrThrow({ where: { idempotencyKey: `test:bk:${b2.id}` } })).status).toBe('CANCELLED');
  });

  it('broadcast: preview first (no side effects), then queue one alert per live booking', async () => {
    const preview = await request(app).post('/api/automations/broadcast').set(auth(T.OPERATIONS)).send({ filter: { bookingIds: [bookingId] }, message: 'Kedarnath route closed due to landslide near Sonprayag; expect 4-hour delay.' });
    expect(preview.status).toBe(200);
    expect(preview.body.preview).toBe(true);
    expect(preview.body.count).toBe(1);
    expect(preview.body.sample).toContain('landslide');
    expect(await prisma.scheduledAction.count({ where: { actionType: 'BROADCAST' } })).toBe(0);
    const sent = await request(app).post('/api/automations/broadcast').set(auth(T.OPERATIONS)).send({ filter: { bookingIds: [bookingId] }, message: 'Kedarnath route closed due to landslide near Sonprayag; expect 4-hour delay.', preview: false, urgent: true });
    expect(sent.status).toBe(200);
    expect(sent.body.queued).toBe(1);
    await A.drainAutomations();
    expect(await prisma.automationRun.count({ where: { trigger: 'MANUAL_BROADCAST' } })).toBe(1);
    expect((await request(app).post('/api/automations/broadcast').set(auth(T.C1)).send({ message: 'hello there all' })).status).toBe(403);
  });
});

describe('Phase 4 – retention, digest, attachment parser', () => {
  let bookingId: string;
  let customerId: string;

  async function completedBookingWithReview(phone: string) {
    const e = await newEnquiry(phone);
    const d = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
    const b = await request(app).post('/api/bookings').set(auth(T.SUPER_ADMIN)).send({ enquiryId: e.id, title: 'Shimla Manali family tour', startDate: d(-6), endDate: d(-1), paxCount: 3, totalAmount: 45000 });
    expect(b.status).toBe(201);
    await A.drainAutomations();
    const review = await prisma.review.create({ data: { bookingId: b.body.id, customerId: e.customerId!, token: `tok-${phone}` } });
    return { bookingId: b.body.id as string, customerId: e.customerId!, review };
  }

  it('5★ review: Google invite needs the URL; referral code is created and the offer scheduled', async () => {
    await setSetting('automation', { reviews: { googleReviewUrl: 'https://g.page/r/travelbit-test/review', tripAdvisorUrl: '', referralEnabled: true, referralDelayDays: 10, referralCodePrefix: 'TBREF', referralOfferText: '' } });
    const r = await completedBookingWithReview('9811100040');
    bookingId = r.bookingId;
    customerId = r.customerId;
    const res = await request(app).post(`/api/public/reviews/${r.review.token}`).send({ rating: 5, comment: 'Excellent!' });
    expect(res.status).toBe(200);
    await A.drainAutomations();
    const rv = await prisma.review.findUniqueOrThrow({ where: { id: r.review.id } });
    expect(rv.referralCode).toMatch(/^TBREF[0-9A-F]{5}$/);
    const offer = await prisma.scheduledAction.findUniqueOrThrow({ where: { idempotencyKey: `referral:${rv.id}` } });
    expect(offer.status).toBe('PENDING');
    expect(offer.runAt.getTime()).toBeGreaterThan(Date.now() + 9 * 86_400_000);
    const invite = await prisma.scheduledAction.findUniqueOrThrow({ where: { idempotencyKey: `rule:retention.review_positive:${rv.id}` } });
    expect(invite.status).toBe('COMPLETED');
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: `rule:retention.review_negative:${rv.id}` } })).toBe(0);
  });

  it('2★ review: manager call task, no Google invite', async () => {
    const r = await completedBookingWithReview('9811100041');
    await request(app).post(`/api/public/reviews/${r.review.token}`).send({ rating: 2, comment: 'Driver was late' }).expect(200);
    await A.drainAutomations();
    expect(await prisma.followUp.count({ where: { title: { startsWith: 'Low rating 2★' } } })).toBe(1);
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: `rule:retention.review_positive:${r.review.id}` } })).toBe(0);
    expect((await prisma.review.findUniqueOrThrow({ where: { id: r.review.id } })).flagged).toBe(true);
  });

  it('birthday wishes only for customers with marketing consent, once a year', async () => {
    await setSetting('automation', { wishes: { birthdayEnabled: true, anniversaryEnabled: false, yatraLaunchEnabled: false, yatraNoticeDays: 30, yatraOpenings: [] } });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const dob = new Date(`1980-${today.slice(5)}T00:00:00.000Z`);
    const yes = await prisma.customer.create({ data: { name: 'Bday Yes', phone: '+919811100042', dob, marketingOptIn: true } });
    const no = await prisma.customer.create({ data: { name: 'Bday No', phone: '+919811100043', dob, marketingOptIn: false } });
    const { scanWishes } = await import('../../src/services/automation/workflows/retention');
    await scanWishes();
    await scanWishes();
    await A.drainAutomations();
    expect(await prisma.scheduledAction.count({ where: { idempotencyKey: `rule:retention.birthday:${yes.id}:birthday:${today.slice(0, 4)}` } })).toBe(1);
    expect(await prisma.scheduledAction.count({ where: { entityId: no.id } })).toBe(0);
  });

  it('digest preview and send-now (honest result when email is not connected)', async () => {
    const pv = await request(app).post('/api/automations/digest/send-now').set(auth(T.SUPER_ADMIN)).send({ kind: 'morning', preview: true });
    expect(pv.status).toBe(200);
    expect(pv.body.text).toMatch(/Follow-ups due today/);
    const ev = await request(app).post('/api/automations/digest/send-now').set(auth(T.SUPER_ADMIN)).send({ kind: 'evening' });
    expect(ev.status).toBe(200);
    expect(ev.body.recipients).toBeGreaterThan(0);
    expect(ev.body.sent).toBe(0);
    expect(ev.body.results[0].reason).toMatch(/not connected/i);
    expect((await request(app).post('/api/automations/digest/send-now').set(auth(T.SALES_MANAGER)).send({})).status).toBe(403);
  });

  it('payment screenshot → pending suggestion; approving records the payment; ID proof keeps only the last 4', async () => {
    const { saveCredentials, setStatus } = await import('../../src/integrations/registry');
    const { __setGeminiTransport } = await import('../../src/services/automation/gemini');
    await saveCredentials('automation', { geminiApiKey: 'AIza-integration-test' });
    await setStatus('automation', true);
    // the finished trip is completed; a live booking with a balance remains
    await prisma.booking.update({ where: { id: bookingId }, data: { status: 'COMPLETED' } });
    const d = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
    const live = await request(app).post('/api/bookings').set(auth(T.SUPER_ADMIN)).send({ customerId, title: 'Kerala backwaters', startDate: d(40), endDate: d(45), paxCount: 2, totalAmount: 60000 });
    expect(live.status).toBe(201);
    const upload = await import('fs/promises');
    const pathMod = await import('path');
    const { env } = await import('../../src/config/env');
    await upload.mkdir(pathMod.resolve(env.UPLOAD_DIR, 'chat-media'), { recursive: true });
    await upload.writeFile(pathMod.resolve(env.UPLOAD_DIR, 'chat-media', 'test-shot.png'), Buffer.from('89504e47', 'hex'));
    const conv = await prisma.conversation.create({ data: { customerId, channel: 'WHATSAPP', externalId: '919811100040' } });
    const mk = (body: string) => prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body, status: 'RECEIVED', meta: { attachments: [{ type: 'image', url: '/api/public/chat-media/test-shot.png', mimeType: 'image/png' }] } } });
    const answers = [
      { docType: 'PAYMENT_SCREENSHOT', summary: 'UPI payment', payment: { amount: 20000, reference: 'UTR998877', paidOn: d(0), method: 'UPI', payerName: 'Lead' } },
      { docType: 'ID_PROOF', summary: 'Aadhaar 1234 5678 9012 of Ramesh', idProof: { idType: 'Aadhaar', name: 'Ramesh Kumar', age: 64, gender: 'M', last4: '1234 5678 9012' } },
    ];
    __setGeminiTransport(async (_u, init) => {
      const which = init.body.includes('Caption from the customer: payment done') ? answers[0] : init.body.includes('Caption from the customer: aadhaar') ? answers[1] : { score: 50, reason: 'n/a', intent: 'OTHER', summary: '' };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(which) }] } }] }), text: async () => '' };
    });
    try {
      const m1 = await mk('payment done');
      const p1 = await request(app).post(`/api/inbox/messages/${m1.id}/ai-parse`).set(auth(T.SUPER_ADMIN));
      expect(p1.status, JSON.stringify(p1.body)).toBe(200);
      expect(p1.body.docType).toBe('PAYMENT_SCREENSHOT');
      expect(p1.body.suggestion.bookingId).toBe(live.body.id);
      expect(await prisma.payment.count({ where: { bookingId: live.body.id } })).toBe(0); // nothing until approved
      expect((await request(app).post(`/api/automations/approvals/${p1.body.approvalId}/approve`).set(auth(T.OPERATIONS)).send({})).status).toBe(403);
      const ok = await request(app).post(`/api/automations/approvals/${p1.body.approvalId}/approve`).set(auth(T.ACCOUNTS)).send({});
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      const pays = await prisma.payment.findMany({ where: { bookingId: live.body.id } });
      expect(pays).toHaveLength(1);
      expect(Number(pays[0].amount)).toBe(20000);
      expect(pays[0].reference).toBe('UTR998877');

      const m2 = await mk('aadhaar');
      const p2 = await request(app).post(`/api/inbox/messages/${m2.id}/ai-parse`).set(auth(T.SUPER_ADMIN));
      expect(p2.status).toBe(200);
      expect(p2.body.ok, JSON.stringify(p2.body)).toBe(true);
      expect(p2.body.suggestion.idLast4).toBe('9012');
      expect(JSON.stringify(p2.body)).not.toMatch(/1234\s?5678\s?9012/);
      const ap = await prisma.automationApproval.findUniqueOrThrow({ where: { id: p2.body.approvalId } });
      expect(JSON.stringify(ap.payload)).not.toMatch(/1234\s?5678\s?9012/);
      const msg = await prisma.message.findUniqueOrThrow({ where: { id: m2.id } });
      expect(JSON.stringify(msg.meta)).not.toMatch(/1234\s?5678\s?9012/);
      expect((await request(app).post(`/api/automations/approvals/${ap.id}/approve`).set(auth(T.OPERATIONS)).send({})).status).toBe(200);
      const t = await prisma.traveller.findFirstOrThrow({ where: { customerId, name: 'Ramesh Kumar' } });
      expect(t.idNumberLast4).toBe('9012');
      expect(t.idNumberEnc).toBeNull();
    } finally {
      __setGeminiTransport(null);
      await setStatus('automation', false, 'test done');
    }
    expect(bookingId).toBeTruthy();
  });
});

describe('owner lead report, auto-reply, unsent messages', () => {
  it('lead report lists today’s leads by source and status; consultants cannot send it', async () => {
    await newEnquiry('9811100091');
    expect((await request(app).post('/api/automations/lead-report/send-now').set(auth(T.C1)).send({ preview: true })).status).toBe(403);
    const pv = await request(app).post('/api/automations/lead-report/send-now').set(auth(T.SUPER_ADMIN)).send({ preview: true });
    expect(pv.status).toBe(200);
    expect(pv.body.total).toBeGreaterThanOrEqual(1);
    expect(pv.body.bySource['Website form']).toBeGreaterThanOrEqual(1);
    expect(Object.keys(pv.body.byStatus).length).toBeGreaterThanOrEqual(1);
    expect(pv.body.text).toMatch(/Total leads today: \d+/);
    expect(pv.body.html).toContain('By source');
    expect(pv.body.to).toContain(U.SUPER_ADMIN.email.toLowerCase()); // no owner email set → admins
    await setSetting('automation', { leadReport: { enabled: true, time: '21:00', emails: ['owner@example.com'] } });
    const sent = await request(app).post('/api/automations/lead-report/send-now').set(auth(T.SUPER_ADMIN)).send({});
    expect(sent.status).toBe(200);
    expect(sent.body.recipients).toBe(1);
    expect(sent.body.results[0]).toMatchObject({ to: 'owner@example.com', sent: false }); // honest: SMTP not connected in tests
    expect(await prisma.auditLog.count({ where: { action: 'AUTOMATION_LEAD_REPORT' } })).toBe(1);
  });

  it('settings reject a bad owner email', async () => {
    const bad = await request(app).put('/api/automations/settings').set(auth(T.SUPER_ADMIN)).send({ leadReport: { emails: ['not-an-email'] } });
    expect(bad.status).toBeGreaterThanOrEqual(400);
  });

  it('every customer message gets one auto-reply on the same channel, without approval; a burst gets one reply', async () => {
    const e = await newEnquiry('9811100092');
    const conv = await prisma.conversation.create({ data: { customerId: e.customerId!, channel: 'WHATSAPP', externalId: '919811100092' } });
    // any welcome reply from the enquiry is cleared so only the auto-reply is measured
    await prisma.message.deleteMany({ where: { conversation: { customerId: e.customerId! }, direction: 'OUTBOUND' } });
    const m1 = await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: 'Kedarnath ka package kitne ka hai?', status: 'RECEIVED', createdAt: new Date(Date.now() - 2000) } });
    const m2 = await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: '2 log hain', status: 'RECEIVED' } });
    A.onInboundMessage({ customerId: e.customerId!, enquiryId: e.id, messageId: m1.id, channel: 'WHATSAPP', text: m1.body });
    A.onInboundMessage({ customerId: e.customerId!, enquiryId: e.id, messageId: m2.id, channel: 'WHATSAPP', text: m2.body });
    await A.drainAutomations();
    const jobs = await prisma.scheduledAction.findMany({ where: { idempotencyKey: { startsWith: 'rule:sales.auto_reply:' }, entityId: { in: [m1.id, m2.id] } } });
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => j.runAt > new Date())).toBe(true); // waits ~1 minute for the customer to finish typing
    await prisma.scheduledAction.updateMany({ where: { id: { in: jobs.map((j) => j.id) } }, data: { runAt: new Date(Date.now() - 1000) } });
    await A.drainAutomations();
    const runs = await prisma.automationRun.findMany({ where: { scheduledActionId: { in: jobs.map((j) => j.id) } } });
    expect(runs.find((r) => r.scheduledActionId === jobs.find((j) => j.entityId === m1.id)!.id)?.summary).toMatch(/newer customer message/i);
    const latest = runs.find((r) => r.scheduledActionId === jobs.find((j) => j.entityId === m2.id)!.id)!;
    // one reply for the burst (AI off in tests → acknowledgement); WhatsApp is not connected in tests, reported honestly
    expect(latest.summary).toMatch(/Auto-reply \(acknowledgement\)/);
    expect(latest.summary).toMatch(/not connected/i);
    expect(JSON.stringify(latest.details)).toContain('Thank you for your message');
    expect(await prisma.automationApproval.count({ where: { entityId: { in: [m1.id, m2.id] } } })).toBe(0);
  });

  it('the off-hours text never says the office is closed', async () => {
    const t = await prisma.messageTemplate.findMany({ where: { key: { in: ['off_hours_reply', 'off_hours_reply_en'] } } });
    expect(t).toHaveLength(2);
    for (const x of t) expect(x.body).not.toMatch(/band|closed|offline|nextOpenTime/i);
  });

  it('replies are not held back by the daily customer cap, and a failed send does not count as an answer', async () => {
    const e = await newEnquiry('9811100095');
    const conv = await prisma.conversation.create({ data: { customerId: e.customerId!, channel: 'WHATSAPP', externalId: '919811100095' } });
    for (let i = 0; i < 6; i++) await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'OUTBOUND', body: `r${i}`, status: 'SENT', createdAt: new Date(Date.now() - 60_000), meta: { automation: true, rule: 'sales.auto_reply' } } });
    const m = await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: 'Aur hotel?', status: 'RECEIVED', createdAt: new Date(Date.now() - 5000) } });
    await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'OUTBOUND', body: 'did not go', status: 'NOT_SENT' } });
    A.onInboundMessage({ customerId: e.customerId!, enquiryId: e.id, messageId: m.id, channel: 'WHATSAPP', text: m.body });
    await A.drainAutomations();
    const where = { idempotencyKey: { startsWith: 'rule:sales.auto_reply:' }, entityId: m.id };
    await prisma.scheduledAction.updateMany({ where, data: { runAt: new Date(Date.now() - 1000) } });
    await A.drainAutomations();
    const job = await prisma.scheduledAction.findFirstOrThrow({ where });
    const run = await prisma.automationRun.findFirstOrThrow({ where: { scheduledActionId: job.id } });
    expect(run.summary).toMatch(/Auto-reply \(acknowledgement\).*not connected/i); // tried now: not deferred, not "already answered"
  });

  it('no auto-reply when a consultant already answered', async () => {
    const e = await newEnquiry('9811100093');
    const conv = await prisma.conversation.create({ data: { customerId: e.customerId!, channel: 'WHATSAPP', externalId: '919811100093' } });
    const m = await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: 'Hello, dates?', status: 'RECEIVED', createdAt: new Date(Date.now() - 5000) } });
    await prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'OUTBOUND', body: 'Ji, 12 May se', status: 'SENT' } });
    A.onInboundMessage({ customerId: e.customerId!, enquiryId: e.id, messageId: m.id, channel: 'WHATSAPP', text: m.body });
    await A.drainAutomations();
    await prisma.scheduledAction.updateMany({ where: { idempotencyKey: { startsWith: 'rule:sales.auto_reply:' }, entityId: m.id }, data: { runAt: new Date(Date.now() - 1000) } });
    await A.drainAutomations();
    const job = await prisma.scheduledAction.findFirstOrThrow({ where: { idempotencyKey: { startsWith: 'rule:sales.auto_reply:' }, entityId: m.id } });
    const run = await prisma.automationRun.findFirstOrThrow({ where: { scheduledActionId: job.id } });
    expect(run.summary).toMatch(/already answered/i);
  });

  it('unsent messages can be deleted one by one or all at once; sent ones stay', async () => {
    const e = await newEnquiry('9811100094');
    const conv = await prisma.conversation.create({ data: { customerId: e.customerId!, channel: 'WHATSAPP', externalId: '919811100094' } });
    const mk = (status: 'NOT_SENT' | 'FAILED' | 'QUEUED' | 'SENT', ageMin = 0) => prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'OUTBOUND', body: status, status, createdAt: new Date(Date.now() - ageMin * 60_000) } });
    const a = await mk('NOT_SENT');
    await mk('FAILED');
    await mk('QUEUED', 30); // stuck
    const fresh = await mk('QUEUED'); // may still go out
    const ok = await mk('SENT');
    expect((await request(app).delete(`/api/inbox/messages/${a.id}`).set(auth(T.SUPER_ADMIN))).status).toBe(200);
    const bulk = await request(app).delete(`/api/inbox/customers/${e.customerId}/unsent`).set(auth(T.SUPER_ADMIN));
    expect(bulk.status).toBe(200);
    expect(bulk.body.deleted).toBe(2);
    const left = await prisma.message.findMany({ where: { conversationId: conv.id }, select: { id: true } });
    expect(left.map((x) => x.id).sort()).toEqual([fresh.id, ok.id].sort());
    expect((await request(app).delete('/api/inbox/customers/nope/unsent').set(auth(T.SUPER_ADMIN))).status).toBe(404);
  });
});
