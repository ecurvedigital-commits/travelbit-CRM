/** Every WhatsApp message type is readable in the chat: media sent apart from the history, edits, deletes, places, contacts… */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-wa-'));
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { auth, createUser, getApp, login, resetDatabase } from './helpers';

let app: Express;
let prisma: typeof import('../../src/lib/prisma').prisma;
let token: string;
const secret = 'wa-test-secret';
const OWN = '918882471930';
const CUST = '919811223344';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Meta gets its answer before the work is done, so the event log says when it is. */
async function post(field: string, value: object) {
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'W', changes: [{ field, value: { metadata: { phone_number_id: 'PN', display_phone_number: OWN }, ...value } }] }] });
  const sig = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
  expect((await request(app).post('/api/webhooks/meta').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sig).send(raw)).status).toBe(200);
  await new Promise((r) => setTimeout(r, 150));
  for (let i = 0; i < 100 && (await prisma.webhookEvent.count({ where: { status: 'RECEIVED' } })); i++) await new Promise((r) => setTimeout(r, 50));
}
const live = (m: object) => post('messages', { contacts: [{ wa_id: CUST, profile: { name: 'Asha' } }], messages: [{ from: CUST, timestamp: '1765000000', ...m }] });
const history = (messages: object[]) => post('history', { history: [{ metadata: { chunk_order: 1 }, threads: [{ id: CUST, context: { wa_id: CUST }, messages }] }] });
const msg = (externalId: string) => prisma.message.findUnique({ where: { externalId } });
const meta = async (id: string) => (await msg(id))!.meta as Record<string, any>;

beforeAll(async () => {
  app = await getApp();
  ({ prisma } = await import('../../src/lib/prisma'));
  await resetDatabase();
  const u = await createUser('SUPER_ADMIN');
  ({ token } = await login(app, u.email));
  const { saveCredentials, setStatus } = await import('../../src/integrations/registry');
  await saveCredentials('meta_app', { appId: '1', appSecret: secret, verifyToken: 'v' });
  await saveCredentials('whatsapp', { phoneNumberId: 'PN', businessAccountId: 'W', accessToken: 'tok' });
  await setStatus('whatsapp', true);
});
beforeEach(() => vi.stubGlobal('fetch', async () => Promise.reject(new Error('no network in tests'))));
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => prisma.$disconnect());

describe('shared history', () => {
  it('the photo Meta sends later replaces [media], for both sides, and opens no lead', async () => {
    await history([
      { from: CUST, id: 'h1', timestamp: '1765000000', type: 'media_placeholder' },
      { from: OWN, id: 'h2', timestamp: '1765000100', type: 'media_placeholder', history_context: { status: 'READ' } },
    ]);
    expect((await msg('h1'))!.body).toBe('[media]');
    await post('history', { messages: [{ from: CUST, id: 'h1', timestamp: '1765000999', type: 'image', image: { id: 'M1', mime_type: 'image/png', caption: 'Hotel' } }] });
    await post('history', { messages: [{ from: OWN, id: 'h2', type: 'document', document: { id: 'M2', mime_type: 'application/pdf', filename: 'Plan.pdf' } }] });
    const h1 = (await msg('h1'))!;
    expect([h1.body, h1.mediaUrl, h1.createdAt.getTime()]).toEqual(['Hotel', '/api/inbox/wa-media/M1?line=whatsapp', 1765000000_000]);
    const h2 = (await msg('h2'))!;
    expect([h2.direction, h2.status, (await meta('h2')).attachments[0].name]).toEqual(['OUTBOUND', 'READ', 'Plan.pdf']);
    expect(await prisma.enquiry.count()).toBe(0);
    expect((await prisma.conversation.findFirstOrThrow()).unreadCount).toBe(0);
  });

  it('our own file whose chat is unknown waits for the history instead of making a customer of our number', async () => {
    await post('history', { messages: [{ from: OWN, id: 'h9', type: 'image', image: { id: 'M9' } }] });
    expect(await prisma.customer.count({ where: { phone: `+${OWN}` } })).toBe(0);
    expect((await prisma.webhookEvent.findFirstOrThrow({ where: { eventId: 'media:h9' } })).status).toBe('FAILED');
  });

  it('an edit that arrives before its message is folded into it', async () => {
    await history([{ from: OWN, id: 'e1', timestamp: '1765000300', type: 'edit', edit: { original_message_id: 'o1', message: { type: 'text', text: { body: 'Rs 20,000' } } } }]);
    expect((await msg('e1'))!.body).toBe('Rs 20,000');
    await history([{ from: OWN, id: 'o1', timestamp: '1765000200', type: 'text', text: { body: 'Rs 25,000' } }]);
    expect(await msg('e1')).toBeNull();
    expect((await msg('o1'))!.body).toBe('Rs 20,000');
    expect((await meta('o1')).bodyBefore).toBe('Rs 25,000');
  });
});

describe('live messages', () => {
  it('shows stickers, places, contact cards, reactions, orders and forms', async () => {
    await live({ id: 'l1', type: 'sticker', sticker: { id: 'S1', mime_type: 'image/webp' } });
    await live({ id: 'l2', type: 'location', location: { latitude: 34.08, longitude: 74.79, name: 'Dal Lake', address: 'Srinagar' } });
    await live({ id: 'l3', type: 'contacts', contacts: [{ name: { formatted_name: 'Ravi' }, phones: [{ phone: '+91 98000 00000' }] }] });
    await live({ id: 'l4', type: 'reaction', reaction: { message_id: 'x', emoji: '👍' } });
    await live({ id: 'l5', type: 'order', order: { product_items: [{ product_retailer_id: 'KASH', quantity: 2, item_price: 500, currency: 'INR' }] } });
    await live({ id: 'l6', type: 'interactive', interactive: { nfm_reply: { response_json: '{"flow_token":"t","travel_date":"5 May"}' } } });
    await live({ id: 'l7', type: 'unsupported' });
    expect((await meta('l1')).attachments[0].type).toBe('sticker');
    expect((await msg('l2'))!.body).toBe('📍 Dal Lake\nSrinagar');
    expect((await meta('l2')).attachments[0].url).toBe('https://www.google.com/maps?q=34.08,74.79');
    expect((await msg('l3'))!.body).toBe('👤 Ravi\n+91 98000 00000');
    expect((await msg('l4'))!.body).toBe('Reacted 👍');
    expect((await msg('l5'))!.body).toBe('🛒 Order\n2 × KASH – INR 500');
    expect((await msg('l6'))!.body).toBe('Travel date: 5 May');
    expect((await msg('l7'))!.body).toBe('[unsupported message]');
  });

  it('an edit changes the message, a delete marks it, and neither counts as a new message', async () => {
    await live({ id: 't1', type: 'text', text: { body: 'Trip for 4 people' } });
    const before = (await prisma.conversation.findFirstOrThrow()).unreadCount;
    await live({ id: 't2', type: 'edit', edit: { original_message_id: 't1', message: { type: 'text', text: { body: 'Trip for 5 people' } } } });
    await live({ id: 't3', type: 'revoke', revoke: { original_message_id: 't1' } });
    expect((await msg('t1'))!.body).toBe('Trip for 5 people');
    expect((await meta('t1')).deleted).toBe(true);
    expect(await prisma.message.count({ where: { externalId: { in: ['t2', 't3'] } } })).toBe(0);
    expect((await prisma.conversation.findFirstOrThrow()).unreadCount).toBe(before);
  });

  it('a customer cannot edit what we wrote; our own edit from the phone works', async () => {
    await live({ id: 'x1', type: 'edit', edit: { original_message_id: 'o1', message: { type: 'text', text: { body: 'Free!' } } } });
    expect((await msg('o1'))!.body).toBe('Rs 20,000');
    await post('smb_message_echoes', { message_echoes: [{ from: OWN, to: CUST, id: 'x2', timestamp: '1765000900', type: 'edit', edit: { original_message_id: 'o1', message: { type: 'text', text: { body: 'Rs 19,000' } } } }] });
    expect((await msg('o1'))!.body).toBe('Rs 19,000');
  });
});

describe('messages already in the CRM', () => {
  it('are repaired from the webhook log, once', async () => {
    const { repairWhatsAppMessages } = await import('../../src/services/waMessages');
    const conv = await prisma.conversation.findFirstOrThrow();
    const add = (externalId: string, body: string, type: string, sec: number, history = true) => prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'OUTBOUND', status: 'READ', externalId, body, createdAt: new Date(1764000000_000 + sec * 1000), meta: { type, history } } });
    await add('r1', '[media]', 'media_placeholder', 1);
    await add('r2', 'Old price', 'text', 2);
    await add('r3', '[edit message]', 'edit', 3);
    await add('r4', '[location message]', 'location', 4);
    await add('r5', '[media]', 'media_placeholder', 5);
    const log = (eventId: string, type: string, payload: object) => prisma.webhookEvent.create({ data: { provider: 'whatsapp', eventId, type, signatureValid: true, status: 'PROCESSED', payload } });
    await log('msg:r1', 'message', { line: 'whatsapp', message: { id: 'r1', from: OWN, type: 'video', video: { id: 'V1', mime_type: 'video/mp4' } } });
    await log('history:old', 'history', { line: 'whatsapp', thread: { id: CUST, messages: [{ id: 'r1', from: OWN, type: 'media_placeholder' }, { id: 'r3', from: OWN, type: 'edit', edit: { original_message_id: 'r2', message: { type: 'text', text: { body: 'New price' } } } }, { id: 'r4', from: OWN, type: 'location', location: { latitude: 1, longitude: 2 } }, { id: 'r5', from: OWN, type: 'media_placeholder' }] } });
    expect(await repairWhatsAppMessages()).toBeGreaterThanOrEqual(3);
    expect((await meta('r1')).attachments[0]).toMatchObject({ type: 'video', mimeType: 'video/mp4' });
    expect((await msg('r2'))!.body).toBe('New price');
    expect(await msg('r3')).toBeNull();
    expect((await msg('r4'))!.body).toBe('📍 Location');
    expect((await msg('r5'))!.body).toBe('[media]');
    expect(await repairWhatsAppMessages()).toBe(0);
  });

  it("WhatsApp's files are copied into private storage and still open after Meta deletes them", async () => {
    const { keepWhatsAppMedia } = await import('../../src/services/waMessages');
    vi.stubGlobal('fetch', async (u: string | URL) => {
      const url = String(u);
      if (url.includes('/M1')) return new Response(JSON.stringify({ url: 'https://lookaside.fbsbx.com/file', mime_type: 'image/png' }), { headers: { 'content-type': 'application/json' } });
      if (url.startsWith('https://lookaside')) return new Response(PNG);
      return new Response(JSON.stringify({ error: { message: 'gone' } }), { status: 400 });
    });
    expect(await keepWhatsAppMedia()).toBe(1);
    const h1 = (await msg('h1'))!;
    expect(h1.mediaUrl).toMatch(/^\/api\/public\/chat-media\/[\w-]+\.png$/);
    expect((await meta('h2')).mediaTries).toBe(1);
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
    const open = await request(app).post('/api/files/open').set(auth(token)).send({ ref: `msg:${h1.id}:0` });
    expect(open.status).toBe(200);
    expect(open.body.category).toBe('image');
  });
});
