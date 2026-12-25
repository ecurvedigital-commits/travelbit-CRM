/** Follow-ups with files that send themselves, and "message me after 2-3 days" from a customer. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { auth, createUser, getApp, login, resetDatabase } from './helpers';

const wa: { kind: 'text' | 'template' | 'media'; to: string; text: string }[] = [];
const mails: string[] = [];
vi.mock('../../src/integrations/whatsapp', async (orig) => {
  const real = await orig<typeof import('../../src/integrations/whatsapp')>();
  let n = 0;
  const ok = (kind: 'text' | 'template' | 'media', to: string, text: string) => (wa.push({ kind, to, text }), { sent: true as const, externalId: `wamid.${++n}` });
  return {
    ...real,
    resolveLine: async () => ({ key: 'whatsapp', cfg: {} }),
    sendWhatsAppText: async (to: string, text: string) => ok('text', to, text),
    sendWhatsAppTemplate: async (to: string, name: string) => ok('template', to, name),
    sendWhatsAppMedia: async (to: string, _b: Buffer, _m: string, filename: string) => ok('media', to, filename),
  };
});
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: async (m: { raw: Buffer }) => void mails.push(m.raw.toString()) }) } }));
vi.mock('imapflow', () => ({ ImapFlow: class { on() {} async connect() {} async list() { return []; } async logout() {} } }));

let app: Express;
let prisma: typeof import('../../src/lib/prisma').prisma;
let A: typeof import('../../src/services/automation');
let token: string;
let seq = 0;

beforeAll(async () => {
  await resetDatabase();
  prisma = (await import('../../src/lib/prisma')).prisma;
  A = await import('../../src/services/automation');
  app = await getApp();
  token = (await login(app, (await createUser('SUPER_ADMIN')).email)).token;
  const { setSetting } = await import('../../src/lib/settings');
  await setSetting('automation', { quietHours: { enabled: false, start: '21:30', end: '08:30' }, dryRun: false } as never);
  await A.seedAutomationDefaults();
  const R = await import('../../src/integrations/registry');
  await R.saveCredentials('smtp', { host: 'smtp.hostinger.com', port: '465', user: 'info@travelbitholidays.co.in', pass: 'x', from: 'info@travelbitholidays.co.in' });
  await R.setStatus('smtp', true, 'ok');
});
beforeEach(() => {
  wa.length = 0;
  mails.length = 0;
});
afterAll(async () => {
  await A?.drainAutomations();
  await prisma?.$disconnect();
});

async function lead(email: string | null = null) {
  const phone = `+9198${String(11200000 + ++seq)}`;
  const customer = await prisma.customer.create({ data: { name: 'Rohit Sharma', phone, whatsapp: phone, email } });
  const enquiry = await prisma.enquiry.create({ data: { code: `T-${seq}`, customerId: customer.id, source: 'WHATSAPP', status: 'CONTACTED', packageInterest: 'Kedarnath Yatra' } });
  return { customer, enquiry };
}
async function inbound(customerId: string, enquiryId: string, body: string, hoursAgo = 0) {
  const conv = await prisma.conversation.upsert({ where: { customerId_channel: { customerId, channel: 'WHATSAPP' } }, create: { customerId, channel: 'WHATSAPP' }, update: {} });
  const m = await prisma.message.create({ data: { conversationId: conv.id, direction: 'INBOUND', channel: 'WHATSAPP', body, status: 'RECEIVED', createdAt: new Date(Date.now() - hoursAgo * 3_600_000) } });
  if (!hoursAgo) {
    A.onInboundMessage({ customerId, enquiryId, messageId: m.id, channel: 'WHATSAPP', text: body, at: m.createdAt });
    await A.drainAutomations();
  }
  return m;
}
const create = (enquiryId: string, fields: Record<string, string>, file = true) => {
  const r = request(app).post('/api/follow-ups').set(auth(token)).field('enquiryId', enquiryId).field('dueAt', new Date(Date.now() + 86_400_000).toISOString());
  for (const [k, v] of Object.entries(fields)) r.field(k, v);
  return file ? r.attach('files', Buffer.from('%PDF-1.4'), { filename: 'Kedarnath.pdf', contentType: 'application/pdf' }) : r;
};
/** Time passes: the follow-up becomes due. */
async function due(id: string) {
  const at = new Date(Date.now() - 1000);
  await prisma.followUp.update({ where: { id }, data: { dueAt: at } });
  await prisma.scheduledAction.updateMany({ where: { entityId: id, actionType: 'FOLLOWUP_SEND', status: 'PENDING' }, data: { runAt: at, payload: { trigger: 'FOLLOW_UP', dueAt: at.toISOString() } } });
  await A.drainAutomations();
  return prisma.followUp.findUniqueOrThrow({ where: { id } });
}

describe('follow-ups with files', () => {
  it('sends the message and the file at the due time, once', async () => {
    const { customer, enquiry } = await lead();
    await inbound(customer.id, enquiry.id, 'Hello', 1);
    const res = await create(enquiry.id, { type: 'WHATSAPP', message: 'Namaste, itinerary attached', autoSend: 'true' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.attachments).toMatchObject([{ name: 'Kedarnath.pdf', mimeType: 'application/pdf' }]);
    await A.drainAutomations();
    expect(wa).toHaveLength(0); // not before its time
    const f = await due(res.body.id);
    expect(wa.map((x) => [x.kind, x.text])).toEqual([['text', 'Namaste, itinerary attached'], ['media', 'Kedarnath.pdf']]);
    expect(f).toMatchObject({ status: 'COMPLETED', filesPending: false });
    await A.drainAutomations();
    expect(wa).toHaveLength(2);
  });

  it('outside 24 hours: the approved template first, message and file once the customer replies', async () => {
    await prisma.messageTemplate.update({ where: { key: 'scheduled_followup' }, data: { waTemplateName: 'tb_followup' } });
    const { customer, enquiry } = await lead();
    const res = await create(enquiry.id, { type: 'WHATSAPP', message: 'Full details', autoSend: 'true' });
    expect(await due(res.body.id)).toMatchObject({ status: 'COMPLETED', filesPending: true });
    expect(wa).toMatchObject([{ kind: 'template', text: 'tb_followup' }]);
    const shown = await prisma.message.findFirstOrThrow({ where: { conversation: { customerId: customer.id }, direction: 'OUTBOUND' } });
    expect(shown.body).toMatch(/^Namaste Rohit 🙏/); // the inbox shows what WhatsApp really delivered
    await inbound(customer.id, enquiry.id, 'haan bhejo');
    expect(wa.slice(1, 3).map((x) => x.text)).toEqual(['Full details', 'Kedarnath.pdf']);
    await prisma.messageTemplate.update({ where: { key: 'scheduled_followup' }, data: { waTemplateName: null } });
  });

  it('without a template it goes by email with the file; without email it stays open with the reason', async () => {
    const a = await lead('rohit@example.com');
    const r1 = await create(a.enquiry.id, { type: 'WHATSAPP', message: 'Hi by mail', autoSend: 'true' });
    expect(await due(r1.body.id)).toMatchObject({ status: 'COMPLETED' });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatch(/filename=Kedarnath\.pdf/);
    const b = await lead();
    const r2 = await create(b.enquiry.id, { type: 'WHATSAPP', message: 'Hi', autoSend: 'true' });
    const f = await due(r2.body.id);
    expect(f.status).toBe('PENDING');
    expect(f.sendError).toBeTruthy();
  });

  it('validates, edits files, and does not send a cancelled or switched-off one', async () => {
    const { enquiry } = await lead('x@example.com');
    expect((await create(enquiry.id, { type: 'WHATSAPP', autoSend: 'true' }, false)).status).toBe(400);
    expect((await create(enquiry.id, { type: 'CALL', message: 'x', autoSend: 'true' }, false)).status).toBe(400);
    const json = await request(app).post('/api/follow-ups').set(auth(token)).send({ enquiryId: enquiry.id, type: 'CALL', dueAt: new Date().toISOString() });
    expect(json.status).toBe(201); // the plain JSON call still works
    const f = await create(enquiry.id, { type: 'EMAIL', message: 'Hi', autoSend: 'true' });
    const e = await request(app).patch(`/api/follow-ups/${f.body.id}`).set(auth(token)).field('keepFiles', '[]').field('autoSend', 'false').attach('files', Buffer.from('x'), 'new.txt');
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect(e.body.attachments.map((x: { name: string }) => x.name)).toEqual(['new.txt']);
    await due(f.body.id);
    expect(mails).toHaveLength(0);
    const now = await request(app).post(`/api/follow-ups/${f.body.id}/send`).set(auth(token));
    expect(now.body).toMatchObject({ sent: true });
    expect(mails).toHaveLength(1);
  });
});

describe('customer asks to be messaged later', () => {
  it('schedules, confirms, moves and sends by itself', async () => {
    const { customer, enquiry } = await lead();
    const m = await inbound(customer.id, enquiry.id, 'muze 2-3 din baad msg karna');
    const f = await prisma.followUp.findFirstOrThrow({ where: { customerId: customer.id } });
    expect(f).toMatchObject({ autoSend: true, status: 'PENDING', channel: 'WHATSAPP', enquiryId: enquiry.id, sourceMessageId: m.id });
    expect(Math.round((f.dueAt.getTime() - Date.now()) / 86_400_000)).toBeGreaterThanOrEqual(1);
    expect((await prisma.enquiry.findUniqueOrThrow({ where: { id: enquiry.id } })).nextFollowUpAt).toEqual(f.dueAt);

    await prisma.scheduledAction.updateMany({ where: { entityId: m.id, status: 'PENDING' }, data: { runAt: new Date() } }); // the 1-minute auto-reply
    await A.drainAutomations();
    expect(wa.at(-1)?.text).toMatch(/^Zaroor 🙏 Hum aapko .* message karenge/);

    await inbound(customer.id, enquiry.id, '5 din baad message karna');
    const all = await prisma.followUp.findMany({ where: { customerId: customer.id } });
    expect(all).toHaveLength(1);
    expect(all[0].dueAt.getTime()).toBeGreaterThan(f.dueAt.getTime());

    wa.length = 0;
    await prisma.scheduledAction.updateMany({ where: { entityId: f.id }, data: { status: 'CANCELLED' } });
    const { scheduleFollowUpSend } = await import('../../src/services/automation/workflows/followups');
    const at = new Date(Date.now() - 500);
    await prisma.followUp.update({ where: { id: f.id }, data: { dueAt: at } });
    await scheduleFollowUpSend({ id: f.id, dueAt: at });
    await A.drainAutomations();
    expect(wa.map((x) => x.text)).toEqual([expect.stringMatching(/Aapne aaj message karne ke liye kaha tha/)]);
    expect((await prisma.followUp.findUniqueOrThrow({ where: { id: f.id } })).status).toBe('COMPLETED');
  });

  it('a travel date is not a request, and a closed lead is not messaged', async () => {
    const { customer, enquiry } = await lead();
    await inbound(customer.id, enquiry.id, '2 din baad jana hai');
    expect(await prisma.followUp.count({ where: { customerId: customer.id, sourceMessageId: { not: null } } })).toBe(0);
    await inbound(customer.id, enquiry.id, '2 din baad msg karna');
    const f = await prisma.followUp.findFirstOrThrow({ where: { customerId: customer.id, sourceMessageId: { not: null } } });
    await prisma.enquiry.update({ where: { id: enquiry.id }, data: { status: 'LOST' } });
    wa.length = 0;
    expect(await due(f.id)).toMatchObject({ status: 'CANCELLED' });
    expect(wa).toHaveLength(0);
  });
});
