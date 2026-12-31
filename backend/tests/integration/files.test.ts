/** The file viewer's API: access rules, signed links, validation, encryption, archives, conversions, audit. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-files-'));
process.env.UPLOAD_DIR = uploads;
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { zipSync, strToU8 } from 'fflate';
import type { Express } from 'express';
import { auth, createUser, getApp, login, resetDatabase } from './helpers';

let app: Express;
let prisma: typeof import('../../src/lib/prisma').prisma;
const T: Record<string, string> = {};
const U: Record<string, string> = {};
let customerId: string;
let enquiryId: string;
let bookingLess: string; // a customer of nobody

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const upload = (who: string, name: string, data: Buffer, fields: Record<string, string> = {}) => {
  const r = request(app).post('/api/documents').set(auth(T[who])).field('kind', fields.kind ?? 'OTHER');
  for (const [k, v] of Object.entries(Object.keys(fields).some((f) => f.endsWith('Id')) ? fields : { ...fields, enquiryId })) if (k !== 'kind') r.field(k, v);
  return r.attach('file', data, { filename: name });
};
const open = (who: string, ref: string) => request(app).post('/api/files/open').set(auth(T[who])).send({ ref });
const buf = (url: string, headers: Record<string, string> = {}) =>
  request(app)
    .get(url)
    .set(headers)
    .buffer(true)
    .parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => cb(null, Buffer.concat(parts)));
    });
const audits = (action: string, entityId: string) => prisma.auditLog.count({ where: { action, entityId } });

beforeAll(async () => {
  await resetDatabase();
  prisma = (await import('../../src/lib/prisma')).prisma;
  app = await getApp();
  for (const [key, role] of [['ADMIN', 'SUPER_ADMIN'], ['C1', 'CONSULTANT'], ['C2', 'CONSULTANT'], ['OPS', 'OPERATIONS'], ['ACC', 'ACCOUNTS'], ['MGR', 'SALES_MANAGER']] as const) {
    const u = await createUser(role);
    U[key] = u.id;
    T[key] = (await login(app, u.email)).token;
  }
  customerId = (await prisma.customer.create({ data: { name: 'Asha', phone: '+919800000001' } })).id;
  bookingLess = (await prisma.customer.create({ data: { name: 'Other', phone: '+919800000002' } })).id;
  enquiryId = (await prisma.enquiry.create({ data: { code: 'ENQ-F1', customerId, source: 'CALL', status: 'NEW', assignedToId: U.C1 } })).id;
});
afterAll(async () => {
  await prisma?.$disconnect();
  fs.rmSync(uploads, { recursive: true, force: true });
});

describe('upload', () => {
  it('keeps the original name (also Hindi), corrects the MIME type, numbers duplicates', async () => {
    const a = await upload('C1', 'टिकट.pdf', PDF);
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ name: 'टिकट.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, encrypted: false });
    expect((await upload('C1', 'टिकट.pdf', PDF)).body.name).toBe('टिकट (2).pdf');
    expect(await audits('FILE_UPLOAD', a.body.id)).toBe(1);
    expect(await prisma.activity.count({ where: { enquiryId, type: 'DOCUMENT' } })).toBe(2);
  });

  it('refuses disguised, executable, empty and foreign files and leaves nothing behind', async () => {
    for (const [name, data] of [['x.pdf', Buffer.from('<script>1</script>')], ['x.exe', Buffer.from('MZ\0\0')], ['x.txt', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(80)])], ['x.pdf', Buffer.alloc(0)]] as const) {
      expect((await upload('C1', name, data)).status, name).toBe(400);
    }
    expect((await upload('C2', 'a.pdf', PDF)).status).toBe(404); // not this consultant's enquiry
    expect((await upload('C1', 'a.pdf', PDF, { customerId: bookingLess })).status).toBe(404);
    expect(fs.readdirSync(path.join(uploads, 'incoming'))).toEqual([]);
  });

  it('renames within the rules and deletes with its previews', async () => {
    const d = (await upload('C1', 'plan.png', PNG)).body;
    const link = (await request(app).post('/api/files/links').set(auth(T.C1)).send({ refs: [`doc:${d.id}`] })).body.files[0];
    expect((await buf(link.thumb)).headers['content-type']).toBe('image/webp');
    const cache = () => fs.readdirSync(path.join(uploads, 'preview-cache')).filter((n) => n.endsWith('-thumb')).length;
    expect(cache()).toBe(1);
    expect((await request(app).patch(`/api/documents/${d.id}`).set(auth(T.C1)).send({ name: '../final plan' })).body.name).toBe('final plan.png');
    expect((await request(app).patch(`/api/documents/${d.id}`).set(auth(T.C1)).send({ kind: 'ID_PROOF' })).status).toBe(400);
    expect((await request(app).patch(`/api/documents/${d.id}`).set(auth(T.MGR)).send({ name: 'x' })).status).toBe(403);
    expect((await request(app).delete(`/api/documents/${d.id}`).set(auth(T.MGR))).status).toBe(403);
    expect((await request(app).delete(`/api/documents/${d.id}`).set(auth(T.C1))).status).toBe(200);
    expect(cache()).toBe(0);
    expect((await buf(link.view)).status).toBe(404);
  });
});

describe('opening', () => {
  let id: string;
  beforeAll(async () => {
    id = (await upload('C1', 'voucher.pdf', PDF)).body.id;
  });

  it('only for people who may see the record; previews and downloads are audited', async () => {
    const r = await open('C1', `doc:${id}`);
    expect(r.body).toMatchObject({ name: 'voucher.pdf', category: 'pdf', size: PDF.length });
    expect(r.body).not.toHaveProperty('storagePath');
    expect((await open('C2', `doc:${id}`)).status).toBe(404);
    expect((await open('ACC', `doc:${id}`)).status).toBe(403);
    expect((await request(app).post('/api/files/open').send({ ref: `doc:${id}` })).status).toBe(401);
    expect(await audits('FILE_PREVIEW', id)).toBe(1);
    const dl = await buf(r.body.urls.download);
    expect(dl.body).toEqual(PDF);
    expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="voucher\.pdf"/);
    expect(await audits('FILE_DOWNLOAD', id)).toBe(1);
    expect((await request(app).get(`/api/documents/${id}/download`).set(auth(T.C1))).status).toBe(200); // the old route still works
  });

  it('serves ranges for video and PDF.js', async () => {
    const { view } = (await open('C1', `doc:${id}`)).body.urls;
    const part = await buf(view, { Range: 'bytes=5-9' });
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 5-9/${PDF.length}`);
    expect(part.body).toEqual(PDF.subarray(5, 10));
    expect((await buf(view, { Range: 'bytes=-4' })).body).toEqual(PDF.subarray(-4));
    expect((await buf(view, { Range: 'bytes=99999-' })).status).toBe(416);
  });

  it('a link stops working when tampered with, expired, or when the user loses access', async () => {
    const { view } = (await open('C1', `doc:${id}`)).body.urls;
    const { signLink } = await import('../../src/services/files/links');
    const [data, sig] = view.split('/').pop()!.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(data, 'base64url').toString()), u: U.ADMIN })).toString('base64url');
    expect((await buf(`/api/files/c/${forged}.${sig}`)).status).toBe(403);
    expect((await buf(`/api/files/c/${data}`)).status).toBe(403);
    expect((await buf(signLink({ u: U.C1, r: `doc:${id}`, v: 'view' }, -1))).status).toBe(410);
    // a file link is no session
    expect((await request(app).get('/api/auth/me').set(auth(view.split('/').pop()!))).status).toBe(401);
    await prisma.enquiry.update({ where: { id: enquiryId }, data: { assignedToId: U.C2 } });
    expect((await buf(view)).status).toBe(404);
    await prisma.enquiry.update({ where: { id: enquiryId }, data: { assignedToId: U.C1 } });
    await prisma.user.update({ where: { id: U.C1 }, data: { isActive: false } });
    expect((await buf(view)).status).toBe(401);
    await prisma.user.update({ where: { id: U.C1 }, data: { isActive: true } });
  });

  it('HTML, SVG and scripts can never run', async () => {
    const html = (await upload('C1', 'page.html', Buffer.from('<!doctype html><script>alert(1)</script>'))).body;
    const h = await buf((await open('C1', `doc:${html.id}`)).body.urls.view);
    expect(h.headers['content-type']).toMatch(/^text\/plain/);
    const svg = (await upload('C1', 'logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'))).body;
    const s = await buf((await open('C1', `doc:${svg.id}`)).body.urls.view);
    expect(s.headers['content-type']).toMatch(/^image\/svg/);
    for (const r of [h, s]) {
      expect(r.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
    }
  });

  it('ID proofs stay encrypted on disk, previews included, and need the right role', async () => {
    const d = (await upload('C1', 'aadhaar.png', PNG, { kind: 'ID_PROOF', customerId })).body;
    expect((await open('C1', `doc:${d.id}`)).status).toBe(403);
    expect((await request(app).get(`/api/documents/${d.id}/download`).set(auth(T.C1))).status).toBe(403);
    const o = await open('OPS', `doc:${d.id}`);
    expect(o.body).toMatchObject({ size: PNG.length, category: 'image' });
    const all = await buf(o.body.urls.download);
    expect(all.body).toEqual(PNG);
    expect(all.headers['cache-control']).toContain('no-store');
    expect((await buf(o.body.urls.view, { Range: 'bytes=0-7' })).body).toEqual(PNG.subarray(0, 8));
    expect(await audits('DOWNLOAD_ID_PROOF', d.id)).toBe(1);
    const thumb = (await request(app).post('/api/files/links').set(auth(T.OPS)).send({ refs: [`doc:${d.id}`] })).body.files[0].thumb;
    expect((await buf(thumb)).status).toBe(200);
    const made = fs.readdirSync(path.join(uploads, 'preview-cache')).filter((n) => n.endsWith('.enc'));
    expect(made).toHaveLength(1);
    expect(fs.readFileSync(path.join(uploads, 'preview-cache', made[0])).includes('WEBP')).toBe(false);
    for (const f of fs.readdirSync(path.join(uploads, 'secure'))) expect(fs.readFileSync(path.join(uploads, 'secure', f)).includes('PNG')).toBe(false);
  });

  it('missing and damaged files give a clear answer', async () => {
    const d = (await upload('C1', 'gone.pdf', PDF)).body;
    fs.rmSync(path.join(uploads, d.storagePath));
    const r = await open('C1', `doc:${d.id}`);
    expect(r.status).toBe(404);
    expect(r.body.error.message).toMatch(/missing on the server/);
    expect((await open('C1', 'doc:../../etc')).status).toBe(422);
    expect((await open('C1', 'doc:nope')).status).toBe(404);
  });

  it('a cut-off picture is reported, a good one is not', async () => {
    const { default: sharp } = await import('sharp');
    const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#0a7' } }).jpeg().toBuffer();
    const good = (await upload('C1', 'whole.jpg', jpg)).body;
    const cut = (await upload('C1', 'cut.jpg', jpg.subarray(0, 650))).body;
    expect((await open('C1', `doc:${good.id}`)).body.damaged).toBe(false);
    expect((await open('C1', `doc:${cut.id}`)).body.damaged).toBe(true);
  });
});

describe('chat, follow-up and email files', () => {
  it('chat files open for the team, not for the public', async () => {
    const sent = await request(app).post('/api/inbox/start').set(auth(T.C1)).field('customerId', customerId).field('channel', 'NOTE').field('text', 'see file').attach('file', PNG, 'map.png');
    expect(sent.status).toBe(200);
    const m = await prisma.message.findFirstOrThrow({ where: { channel: 'NOTE' } });
    const url = (m.meta as { attachments: { url: string }[] }).attachments[0].url;
    expect((await request(app).get(url)).status).toBe(403);
    const { chatMediaPublicUrl } = await import('../../src/services/chatFiles');
    const pub = new URL(chatMediaPublicUrl(url));
    expect((await buf(pub.pathname + pub.search)).body).toEqual(PNG); // what Meta fetches
    expect((await request(app).get(`${pub.pathname}${pub.search}0`)).status).toBe(403);
    expect((await open('C1', `msg:${m.id}:0`)).body).toMatchObject({ name: 'map.png', category: 'image' });
    expect((await open('C2', `msg:${m.id}:0`)).status).toBe(404);
    expect((await open('ACC', `msg:${m.id}:0`)).status).toBe(403);
    expect((await open('C1', `msg:${m.id}:5`)).status).toBe(404);
  });

  it('WhatsApp media: scoped to the chat; a clear message when it cannot be loaded; foreign links refused', async () => {
    const conv = await prisma.conversation.create({ data: { customerId, channel: 'WHATSAPP' } });
    const mk = (url: string) => prisma.message.create({ data: { conversationId: conv.id, channel: 'WHATSAPP', direction: 'INBOUND', body: 'x', status: 'RECEIVED', mediaUrl: url, meta: { attachments: [{ type: 'audio', url, mimeType: 'audio/ogg; codecs=opus' }] } } });
    const wa = await mk('/api/inbox/wa-media/12345');
    const l = await request(app).post('/api/files/links').set(auth(T.C1)).send({ refs: [`msg:${wa.id}:0`, 'doc:nope'] });
    expect(l.body.files[0]).toMatchObject({ name: 'audio.ogg', category: 'audio' });
    expect(l.body.files[1].error).toMatch(/not found/);
    const o = await open('C1', `msg:${wa.id}:0`);
    expect(o.status).toBe(502);
    expect(o.body.error.message).toMatch(/WhatsApp is not connected/);
    expect((await request(app).get('/api/inbox/wa-media/12345').set(auth(T.C2))).status).toBe(404);
    expect((await open('C1', `msg:${(await mk('http://169.254.169.254/latest/meta-data')).id}:0`)).status).toBe(415);
  });

  it('follow-up files follow the follow-up', async () => {
    const f = await request(app).post('/api/follow-ups').set(auth(T.C1)).field('enquiryId', enquiryId).field('type', 'CALL').field('dueAt', new Date(Date.now() + 3_600_000).toISOString()).attach('files', PDF, 'itinerary.pdf');
    expect(f.status).toBe(201);
    expect((await open('C1', `followup:${f.body.id}:0`)).body.name).toBe('itinerary.pdf');
    expect((await open('C2', `followup:${f.body.id}:0`)).status).toBe(404);
  });

  it('uploaded quotation files', async () => {
    const q = await request(app).post('/api/quotations/upload').set(auth(T.C1)).field('enquiryId', enquiryId).attach('file', PDF, 'quote.pdf');
    expect(q.status).toBe(201);
    expect((await open('C1', `quote:${q.body.id}`)).body.category).toBe('pdf');
    expect((await open('C2', `quote:${q.body.id}`)).status).toBe(404);
  });
});

describe('archives', () => {
  const archive = async (name: string, data: Buffer) => {
    const ref = `doc:${(await upload('C1', name, data)).body.id}`;
    return { ref, res: await request(app).post('/api/files/archive').set(auth(T.C1)).send({ ref }) };
  };
  const entry = async (ref: string, p: string) => buf((await request(app).post('/api/files/archive/entry').set(auth(T.C1)).send({ ref, path: p })).body.url);

  it('lists and unpacks one file, without touching the disk for hostile paths', async () => {
    const zip = Buffer.from(zipSync({ 'tickets/train.txt': strToU8('PNR 1'), '../../evil.txt': strToU8('evil'), '-odd.txt': strToU8('dash'), 'टिकट.txt': strToU8('hi') }));
    const { ref, res } = await archive('files.zip', zip);
    expect(res.body.entries.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(['tickets/train.txt', '../../evil.txt', 'टिकट.txt']));
    expect(res.body.entries.find((e: { path: string }) => e.path === 'tickets/train.txt').size).toBe(5);
    const t = await entry(ref, 'tickets/train.txt');
    expect(t.body.toString()).toBe('PNR 1');
    expect(t.headers['content-disposition']).toMatch(/^attachment; filename="train\.txt"/);
    const evil = await entry(ref, '../../evil.txt');
    expect(evil.body.toString()).toBe('evil'); // delivered as a plain download named evil.txt
    expect(evil.headers['content-disposition']).toContain('filename="evil.txt"');
    expect((await entry(ref, '-odd.txt')).body.toString()).toBe('dash');
    expect((await entry(ref, 'टिकट.txt')).body.toString()).toBe('hi');
    expect((await entry(ref, '*')).status).toBe(422);
    const stray = fs.readdirSync(uploads, { recursive: true }).filter((f) => String(f).includes('evil'));
    expect(stray).toEqual([]);
  });

  it('zip bombs and damaged archives fail cleanly', async () => {
    const bomb = await archive('bomb.zip', Buffer.from(zipSync({ 'zeros.bin': new Uint8Array(110 * 1024 * 1024) }, { level: 1 })));
    expect(bomb.res.body.totalSize).toBe(110 * 1024 * 1024);
    expect((await entry(bomb.ref, 'zeros.bin')).status).toBe(422);
    const bad = await archive('bad.zip', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(200, 7)]));
    expect(bad.res.status).toBe(422);
    expect(bad.res.body.error.message).toMatch(/damaged/);
  });
});

describe('virus scan', () => {
  it('refuses an infected file, and anything while the scanner is down', async () => {
    const { env } = await import('../../src/config/env');
    const clamd = net.createServer((s) => {
      let got = Buffer.alloc(0);
      s.on('data', (d) => {
        got = Buffer.concat([got, d]);
        if (got.subarray(-4).equals(Buffer.alloc(4))) s.end(got.includes('EICAR') ? 'stream: Eicar-Test FOUND\0' : 'stream: OK\0');
      });
    });
    await new Promise<void>((ok) => clamd.listen(0, '127.0.0.1', ok));
    Object.assign(env, { CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: (clamd.address() as net.AddressInfo).port });
    try {
      expect((await upload('C1', 'ok.txt', Buffer.from('fine'))).status).toBe(201);
      const bad = await upload('C1', 'bad.txt', Buffer.from('EICAR'));
      expect(bad.status).toBe(422);
      expect(bad.body.error.message).toMatch(/found a threat/);
      await new Promise((ok) => clamd.close(ok));
      expect((await upload('C1', 'later.txt', Buffer.from('fine'))).status).toBe(503);
    } finally {
      Object.assign(env, { CLAMAV_HOST: undefined });
      clamd.close();
    }
  });
});
