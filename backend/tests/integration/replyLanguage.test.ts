/** Automatic emails go back in the language the customer wrote in, from info@. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { simpleParser } from 'mailparser';
import { getApp, resetDatabase } from './helpers';

const mails: Buffer[] = [];
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: async (m: { raw: Buffer }) => void mails.push(m.raw) }) } }));
vi.mock('imapflow', () => ({ ImapFlow: class { on() {} async connect() {} async list() { return []; } async logout() {} } }));

let prisma: typeof import('../../src/lib/prisma').prisma;
let A: typeof import('../../src/services/automation');
let G: typeof import('../../src/services/automation/gemini');
let prompts: string[] = [];
let seq = 0;
const MARATHI = 'आम्हाला चार जणांसाठी केदारनाथ पॅकेज पाहिजे, किंमत किती आहे?';
const BENGALI = 'আমাদের চারজনের জন্য দার্জিলিং প্যাকেজ লাগবে, দাম কত?';

function gemini(answer: ((prompt: string) => unknown) | null) {
  G.__setGeminiTransport(async (_url, init) => {
    const p = JSON.parse(init.body).contents[0].parts[0].text as string;
    prompts.push(p);
    const a = answer?.(p);
    if (!a) return { ok: false, status: 400, headers: { get: () => null }, json: async () => ({}), text: async () => 'off' } as never;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(a) }] } }] }), text: async () => '' } as never;
  });
}

beforeAll(async () => {
  await resetDatabase();
  await getApp();
  prisma = (await import('../../src/lib/prisma')).prisma;
  A = await import('../../src/services/automation');
  G = await import('../../src/services/automation/gemini');
  const { setSetting } = await import('../../src/lib/settings');
  await setSetting('automation', { quietHours: { enabled: false, start: '21:30', end: '08:30' }, dryRun: false } as never);
  await A.seedAutomationDefaults();
  const R = await import('../../src/integrations/registry');
  await R.saveCredentials('smtp', { host: 'smtp.hostinger.com', port: '465', user: 'info@travelbitholidays.co.in', pass: 'x', from: 'info@travelbitholidays.co.in' });
  await R.setStatus('smtp', true, 'ok');
  await R.saveCredentials('automation', { geminiApiKey: 'AIza-test' });
  await R.setStatus('automation', true, 'ok');
});
beforeEach(() => {
  mails.length = 0;
  prompts = [];
});
afterAll(async () => {
  G?.__setGeminiTransport(null);
  await prisma?.$disconnect();
});

async function mailFrom(body: string) {
  const customer = await prisma.customer.create({ data: { name: 'Test Guest', email: `guest${++seq}@example.com` } });
  const conv = await prisma.conversation.create({ data: { customerId: customer.id, channel: 'EMAIL' } });
  const m = await prisma.message.create({ data: { conversationId: conv.id, direction: 'INBOUND', channel: 'EMAIL', body, status: 'RECEIVED', meta: { subject: 'Enquiry' } } });
  return { customer, m };
}
async function autoReply(body: string) {
  const { customer, m } = await mailFrom(body);
  A.onInboundMessage({ customerId: customer.id, enquiryId: null, messageId: m.id, channel: 'EMAIL', text: body, at: m.createdAt } as never);
  await A.drainAutomations();
  await prisma.scheduledAction.updateMany({ where: { entityId: m.id, status: 'PENDING' }, data: { runAt: new Date(Date.now() - 1000) } });
  await A.drainAutomations();
  expect(mails).toHaveLength(1);
  const mail = await simpleParser(mails[0]);
  expect(mail.from?.value[0].address).toBe('info@travelbitholidays.co.in');
  return mail.text ?? '';
}

describe('replies in the customer’s language', () => {
  it('the AI is told the language, and an answer in another one is not sent', async () => {
    gemini((p) => (p.includes('You draft WhatsApp') ? { replies: [{ tone: 'a', text: 'Hello, please share your travel date.' }, { tone: 'b', text: 'नमस्कार! कृपया प्रवासाची तारीख सांगा.' }] } : null));
    expect(await autoReply(MARATHI)).toContain('कृपया प्रवासाची तारीख सांगा');
    expect(prompts.find((p) => p.includes('You draft WhatsApp'))).toContain('The customer writes in: Marathi in Devanagari script.');
  });

  it('without AI a Bengali mail still gets a Bengali answer', async () => {
    gemini(null);
    expect(await autoReply(BENGALI)).toContain('আপনার বার্তার জন্য ধন্যবাদ');
  });

  it('templates: translated for Marathi, English text for English, the usual one when translating fails', async () => {
    const { deliverToCustomer } = await import('../../src/services/automation/deliver');
    const send = async (body: string) => {
      const { customer } = await mailFrom(body);
      mails.length = 0;
      const r = await deliverToCustomer({ customerId: customer.id, templateKey: 'scheduled_followup', channels: ['EMAIL'], category: 'SERVICE', vars: { customerName: 'Asha', companyName: 'TravelBit', packageName: 'Kedarnath' }, dryRun: false, language: 'hinglish' });
      expect(r.status).toBe('SENT');
      return simpleParser(mails[0]);
    };
    gemini(null);
    expect((await send(MARATHI)).text).toContain('Kya hum aapko');
    gemini((p) => (p.startsWith('Translate') ? { subject: 'तुमची सहल – {{companyName}}', body: 'नमस्कार {{customerName}} 🙏 {{companyName}} कडून तुमच्या चौकशीबद्दल ({{packageName}}) संदेश.' } : null));
    const mr = await send(MARATHI);
    expect(mr.subject).toBe('तुमची सहल – TravelBit');
    expect(mr.text).toContain('नमस्कार Asha');
    expect(prompts.filter((p) => p.startsWith('Translate')).join()).not.toContain('Asha'); // no customer data leaves
    expect((await send('Please send me the details for our trip')).text).toContain('Shall we send you the details');
  });
});
