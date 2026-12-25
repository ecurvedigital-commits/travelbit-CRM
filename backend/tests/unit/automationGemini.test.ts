import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const creds = { current: null as null | { config: { geminiApiKey?: string }; status: string } };
vi.mock('../../src/integrations/registry', () => ({ getCredentials: async () => creds.current }));
vi.mock('../../src/lib/settings', async (orig) => {
  const real = await orig<typeof import('../../src/lib/settings')>();
  return { ...real, getSetting: async (k: keyof typeof real.SETTING_DEFAULTS) => real.SETTING_DEFAULTS[k] };
});

import { __setGeminiTransport, extractEnquiryRequirements, geminiJson, parseAttachmentOrVoice, idLast4, aiStatus } from '../../src/services/automation/gemini';
import { ruleBasedLeadScore, blendScores, priorityForTier, tierFor } from '../../src/services/automation/scoring';
import { z } from 'zod';

type Call = { url: string; headers: Record<string, string>; body: string };
let calls: Call[] = [];
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const gem = (obj: unknown) => reply(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });

function queue(...responses: ReturnType<typeof reply>[]) {
  __setGeminiTransport(async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const r = responses.shift();
    if (!r) throw new Error('no more responses');
    return r;
  });
}

beforeEach(() => {
  calls = [];
  creds.current = { config: { geminiApiKey: 'AIza-test-key' }, status: 'CONNECTED' };
});
afterEach(() => __setGeminiTransport(null));

describe('Gemini client', () => {
  it('without a key (or unverified key) it fails cleanly and makes no call', async () => {
    creds.current = null;
    queue();
    const r = await extractEnquiryRequirements('Kedarnath for 4 people in May');
    expect(r).toMatchObject({ ok: false, code: 'NOT_CONFIGURED' });
    creds.current = { config: { geminiApiKey: 'k' }, status: 'NOT_CONNECTED' };
    expect((await extractEnquiryRequirements('x y z')).ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect((await aiStatus()).available).toBe(false);
  });

  it('sends the key in a header (never in the URL) and validates the JSON answer', async () => {
    queue(gem({ destination: 'Kedarnath', adults: 4, travelMonth: '2027-05', budget: 80000, hotelCategory: 'DELUXE_3_STAR', intent: 'BOOKING', urgency: 'HIGH', language: 'hinglish', summary: 'Kedarnath for 4 in May' }));
    const r = await extractEnquiryRequirements('Kedarnath jaana hai 4 log May me, budget 80k');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data).toMatchObject({ destination: 'Kedarnath', adults: 4, budget: 80000, intent: 'BOOKING', children: null });
    }
    expect(calls[0].url).not.toContain('AIza');
    expect(calls[0].url).not.toContain('key=');
    expect(calls[0].headers['x-goog-api-key']).toBe('AIza-test-key');
    expect(JSON.parse(calls[0].body).generationConfig).toMatchObject({ responseMimeType: 'application/json', temperature: 0.1 });
  });

  it('redacts ID numbers before they leave the server', async () => {
    queue(gem({ intent: 'OTHER', summary: '' }));
    await extractEnquiryRequirements('My Aadhaar is 1234 5678 9012 and PAN ABCDE1234F');
    expect(calls[0].body).not.toContain('1234 5678 9012');
    expect(calls[0].body).not.toContain('ABCDE1234F');
  });

  it('retries on 429 / 5xx, then succeeds', async () => {
    queue(reply(429, {}), reply(503, {}), gem({ ok: 1 }));
    const r = await geminiJson(z.object({ ok: z.number() }), 'hi');
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(3);
  }, 15_000);

  it('gives up after 3 attempts with a readable reason', async () => {
    queue(reply(500, {}), reply(500, {}), reply(500, {}));
    const r = await geminiJson(z.object({ ok: z.number() }), 'hi');
    expect(r).toMatchObject({ ok: false, code: 'HTTP' });
  }, 15_000);

  it('rejects malformed or mis-shaped answers instead of guessing', async () => {
    queue(reply(200, { candidates: [{ content: { parts: [{ text: 'not json' }] } }] }));
    expect(await geminiJson(z.object({ a: z.string() }), 'x')).toMatchObject({ ok: false, code: 'INVALID_RESPONSE' });
    queue(gem({ a: 5 }));
    expect(await geminiJson(z.object({ a: z.string() }), 'x')).toMatchObject({ ok: false, code: 'INVALID_RESPONSE' });
    queue(reply(400, { error: 'bad key AIza-test-key' }));
    const r = await geminiJson(z.object({ a: z.string() }), 'x');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toContain('AIza-test-key');
  });

  it('moves to another model when Google has retired the one in use, and remembers it', async () => {
    const gone = (m: string, use: string) => reply(404, { error: { code: 404, message: `This model models/${m} is no longer available to new users. Please update your code to use models/${use} for the latest features.` } });
    queue(gone('gemini-3.5-flash-lite', 'gemini-9-flash-lite'), gem({ ok: 1 }), gem({ ok: 1 }));
    const schema = z.object({ ok: z.number() });
    expect(await geminiJson(schema, 'x')).toMatchObject({ ok: true, model: 'gemini-9-flash-lite' });
    expect(await geminiJson(schema, 'x')).toMatchObject({ ok: true });
    expect(calls.map((c) => c.url.match(/models\/([^:]+)/)?.[1])).toEqual(['gemini-3.5-flash-lite', 'gemini-9-flash-lite', 'gemini-9-flash-lite']);
  });

  it('shows a readable reason, not raw JSON, when no model works', async () => {
    __setGeminiTransport(async () => reply(404, { error: { message: 'not found' } }));
    const r = await geminiJson(z.object({ ok: z.number() }), 'x');
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/^No Gemini model is available/) });
  });

  it('attachment parsing returns only the last 4 characters of an ID', async () => {
    queue(gem({ docType: 'ID_PROOF', summary: 'Aadhaar card', idProof: { idType: 'Aadhaar', name: 'Ramesh', age: 62, last4: '9012' } }));
    const r = await parseAttachmentOrVoice({ mimeType: 'image/jpeg', data: Buffer.from('fake') });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.idProof?.last4).toBe('9012');
    expect(JSON.parse(calls[0].body).contents[0].parts[1].inline_data.mime_type).toBe('image/jpeg');
    expect(idLast4('1234 5678 9012')).toBe('9012');
    expect(idLast4('K1234567')).toBe('4567');
    expect(idLast4('12')).toBeNull();
  });
});

describe('lead scoring', () => {
  const base = { hasPhone: false, hasEmail: false, source: 'WEBSITE_FORM', hasDestinationOrPackage: false, daysToTravel: null, budget: null, pax: null, pastBookings: 0, recentInbound: 0 };
  it('a bare lead is COLD, a complete near-term lead is HOT', () => {
    expect(ruleBasedLeadScore(base).tier).toBe('COLD');
    const hot = ruleBasedLeadScore({ ...base, hasPhone: true, hasEmail: true, hasDestinationOrPackage: true, daysToTravel: 20, budget: 120000, pax: 4, intent: 'BOOKING' });
    expect(hot.tier).toBe('HOT');
    expect(hot.score).toBeLessThanOrEqual(100);
    expect(ruleBasedLeadScore({ ...base, hasPhone: true, hasDestinationOrPackage: true, daysToTravel: 60 }).tier).toBe('WARM');
  });
  it('tier thresholds', () => {
    expect(tierFor(70)).toBe('HOT');
    expect(tierFor(69)).toBe('WARM');
    expect(tierFor(40)).toBe('WARM');
    expect(tierFor(39)).toBe('COLD');
  });
  it('AI refines but cannot swing the score by more than 25', () => {
    expect(blendScores(50, null)).toBe(50);
    expect(blendScores(50, 60)).toBe(55);
    expect(blendScores(20, 100)).toBe(33); // AI clamped to 45
  });
  it('priority: HOT raises, COLD only lowers MEDIUM, URGENT/HIGH set by people are kept', () => {
    expect(priorityForTier('MEDIUM', 'HOT')).toBe('HIGH');
    expect(priorityForTier('LOW', 'HOT')).toBe('HIGH');
    expect(priorityForTier('URGENT', 'COLD')).toBe('URGENT');
    expect(priorityForTier('HIGH', 'COLD')).toBe('HIGH');
    expect(priorityForTier('MEDIUM', 'COLD')).toBe('LOW');
    expect(priorityForTier('MEDIUM', 'WARM')).toBe('MEDIUM');
  });
});
