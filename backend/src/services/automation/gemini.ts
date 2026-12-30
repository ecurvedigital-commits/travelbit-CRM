/**
 * Gemini client for the built-in AI helpers. Optional: without a verified key (Settings →
 * Integrations → Automation → Gemini API key) every helper returns { ok: false, reason }
 * and the CRM keeps working with its rule-based fallbacks.
 *
 * - The key travels in the x-goog-api-key header (never in a URL, never logged).
 * - JSON mode, temperature 0.1, 15 s timeout, up to 2 retries on 429 / 5xx.
 * - Every answer is validated with Zod; anything malformed is a failure, not a guess.
 * - Free text is PII-redacted before it leaves the server.
 */
import { z, type ZodType } from 'zod';
import { getCredentials } from '../../integrations/registry';
import { getSetting } from '../../lib/settings';
import { logger } from '../../lib/logger';
import { redactPII } from './log';

export type AiFailure = { ok: false; code: 'NOT_CONFIGURED' | 'DISABLED' | 'TIMEOUT' | 'HTTP' | 'INVALID_RESPONSE' | 'BLOCKED' | 'ERROR'; reason: string };
export type AiResult<T> = { ok: true; data: T; model: string } | AiFailure;

type Transport = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; headers?: { get(n: string): string | null }; json(): Promise<unknown>; text(): Promise<string> }>;
let transport: Transport = (url, init) => fetch(url, init) as never;
/** Tests replace the HTTP call; pass null to restore fetch. */
export function __setGeminiTransport(t: Transport | null) {
  transport = t ?? ((url, init) => fetch(url, init) as never);
}

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
/** Google retires models. When one is gone (404) the next one that works is remembered here until restart. */
const replacedBy = new Map<string, string>();
/** Other models to try after a 404: the ones Google's own message names, then ours, then its "latest" alias. */
function nextModel(errorBody: string, tried: Set<string>): string | undefined {
  const named = [...errorBody.matchAll(/models\/(gemini-[\w.-]*flash[\w.-]*)/g)].map((m) => m[1].replace(/[.-]+$/, ''));
  return [...named, DEFAULT_GEMINI_MODEL, 'gemini-flash-latest'].find((m) => !tried.has(m));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function geminiConfig(): Promise<{ key: string; model: string } | AiFailure> {
  const creds = await getCredentials<{ geminiApiKey?: string }>('automation').catch(() => null);
  const key = creds?.config.geminiApiKey?.trim();
  if (!key) return { ok: false, code: 'NOT_CONFIGURED', reason: 'No Gemini API key saved (Settings → Integrations → Automation)' };
  if (creds!.status !== 'CONNECTED') return { ok: false, code: 'NOT_CONFIGURED', reason: 'Gemini key saved but not verified – click Verify in Settings → Integrations → Automation' };
  const ai = (await getSetting('automation')).ai;
  // settings saved earlier still name the 1.x / 2.x models, which new keys can no longer use
  const model = !ai.model || /^gemini-[12]\./.test(ai.model) ? DEFAULT_GEMINI_MODEL : ai.model;
  return { key, model: replacedBy.get(model) ?? model };
}

export interface InlinePart {
  mimeType: string;
  data: Buffer;
}

/** One JSON-mode call validated against `schema`. */
export async function geminiJson<T>(schema: ZodType<T, z.ZodTypeDef, unknown>, prompt: string, opts: { parts?: InlinePart[]; temperature?: number; timeoutMs?: number; task?: string } = {}): Promise<AiResult<T>> {
  const cfg = await geminiConfig();
  if ('ok' in cfg) return cfg;
  const parts: unknown[] = [{ text: prompt }];
  for (const p of opts.parts ?? []) parts.push({ inline_data: { mime_type: p.mimeType, data: p.data.toString('base64') } });
  const body = JSON.stringify({
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', temperature: opts.temperature ?? 0.1 },
  });
  let model = cfg.model;
  const tried = new Set([model]);
  let lastFail: AiFailure = { ok: false, code: 'ERROR', reason: 'Gemini call failed' };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await transport(`${API}/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.key }, body, signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000) });
      if (res.status === 429 || res.status >= 500) {
        lastFail = { ok: false, code: 'HTTP', reason: res.status === 429 ? 'Gemini rate limit reached – try again shortly' : `Gemini is unavailable (HTTP ${res.status})` };
        const ra = Number(res.headers?.get('retry-after'));
        if (attempt < 2) await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 3000) : 500 * 3 ** attempt);
        continue;
      }
      if (!res.ok) {
        const raw = (await res.text().catch(() => '')).split(cfg.key).join('••••');
        const next = res.status === 404 && tried.size < 5 ? nextModel(raw, tried) : undefined;
        if (next) {
          logger.warn({ from: model, to: next }, 'gemini model not available, trying another');
          tried.add(next);
          model = next;
          attempt--; // switching the model is not a retry
          continue;
        }
        if (res.status === 404) return { ok: false, code: 'HTTP', reason: 'No Gemini model is available for this API key – check the key in Settings → Integrations → Automation' };
        let detail = raw;
        try {
          detail = (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? raw;
        } catch {
          /* not JSON: show it as it is */
        }
        detail = detail.slice(0, 200);
        return { ok: false, code: 'HTTP', reason: `Gemini refused the request (HTTP ${res.status})${detail ? `: ${detail}` : ''}` };
      }
      if (model !== cfg.model) replacedBy.set(cfg.model, model);
      const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string } };
      if (data.promptFeedback?.blockReason) return { ok: false, code: 'BLOCKED', reason: `Gemini blocked the request (${data.promptFeedback.blockReason})` };
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      if (!text) return { ok: false, code: 'INVALID_RESPONSE', reason: 'Gemini returned an empty answer' };
      let json: unknown;
      try {
        json = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
      } catch {
        return { ok: false, code: 'INVALID_RESPONSE', reason: 'Gemini answer was not valid JSON' };
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) return { ok: false, code: 'INVALID_RESPONSE', reason: `Gemini answer did not match the expected shape (${parsed.error.issues[0]?.path.join('.') || 'root'})` };
      return { ok: true, data: parsed.data, model };
    } catch (e) {
      const name = (e as Error).name;
      lastFail = name === 'TimeoutError' || name === 'AbortError' ? { ok: false, code: 'TIMEOUT', reason: 'Gemini did not answer within 15 seconds' } : { ok: false, code: 'ERROR', reason: 'Could not reach Gemini' };
      logger.warn({ task: opts.task, code: lastFail.code }, 'gemini call failed');
      if (lastFail.code === 'TIMEOUT') return lastFail;
      if (attempt < 2) await sleep(500 * 3 ** attempt);
    }
  }
  return lastFail;
}

// ───────────────────────── Schemas ─────────────────────────

/** Last 4 characters of an ID, whatever the model returned (never the full number). */
export function idLast4(v: unknown): string | null {
  const s = String(v ?? '').replace(/[^A-Za-z0-9]/g, '');
  return s.length >= 4 ? s.slice(-4).toUpperCase() : null;
}


const optStr = (max = 200) => z.string().max(max).nullish().transform((v) => (v && v.trim() ? v.trim() : null));
const optInt = (max: number) => z.coerce.number().int().min(0).max(max).nullish().transform((v) => (v === undefined ? null : v));
const HOTEL = z.enum(['BUDGET', 'STANDARD', 'DELUXE_3_STAR', 'LUXURY_4_STAR', 'LUXURY_5_STAR', 'SWISS_CAMP', 'HOUSEBOAT']);

export const requirementSchema = z.object({
  destination: optStr(),
  packageInterest: optStr(),
  travelDateText: optStr(),
  travelMonth: z.string().regex(/^\d{4}-\d{2}$/).nullish().transform((v) => v ?? null),
  durationNights: optInt(60),
  adults: optInt(500),
  children: optInt(500),
  seniors: optInt(500),
  budget: z.coerce.number().min(0).max(1e8).nullish().transform((v) => v ?? null),
  departureCity: optStr(100),
  hotelCategory: HOTEL.nullish().catch(null).transform((v) => v ?? null),
  specialRequirements: optStr(1000),
  intent: z.enum(['BOOKING', 'PRICE_QUERY', 'INFO', 'COMPLAINT', 'OTHER']).catch('OTHER'),
  urgency: z.enum(['HIGH', 'MEDIUM', 'LOW']).catch('MEDIUM'),
  language: z.enum(['hinglish', 'english', 'hindi', 'other']).catch('other'),
  summary: z.string().max(400).catch(''),
});
export type Requirements = z.infer<typeof requirementSchema>;

export const leadScoreSchema = z.object({
  score: z.coerce.number().min(0).max(100),
  reason: z.string().max(300),
});

export const replySchema = z.object({
  replies: z.array(z.object({ tone: z.string().max(40).catch('friendly'), text: z.string().min(1).max(1500) })).min(1).max(3),
  intent: z.string().max(80).catch(''),
  missingInfo: z.array(z.string().max(80)).max(8).catch([]),
});

const SERVICE = z.enum(['HOTEL', 'TRANSPORT', 'DARSHAN_PASS', 'HELICOPTER', 'GUIDE', 'PERMIT', 'MEALS', 'ACTIVITY', 'GONDOLA', 'HOUSEBOAT', 'FLIGHT', 'TRAIN', 'INSURANCE', 'OTHER']);
export const draftSchema = z.object({
  title: z.string().min(2).max(200),
  nights: z.coerce.number().int().min(0).max(60).nullish(),
  itinerary: z.array(z.object({ dayNumber: z.coerce.number().int().min(1).max(60), title: z.string().max(200), description: z.string().max(2000).nullish(), overnightAt: z.string().max(120).nullish(), meals: z.string().max(40).nullish() })).max(30).catch([]),
  inclusions: z.array(z.string().max(300)).max(30).catch([]),
  exclusions: z.array(z.string().max(300)).max(30).catch([]),
  tiers: z
    .array(
      z.object({
        name: z.string().max(40),
        hotelCategory: HOTEL.nullish().catch(null),
        items: z.array(z.object({ type: SERVICE.catch('OTHER'), description: z.string().min(1).max(500), dayNumber: z.coerce.number().int().min(1).max(60).nullish(), quantity: z.coerce.number().min(0).max(1000).catch(1), unitCost: z.coerce.number().min(0).max(1e7).catch(0), unitSell: z.coerce.number().min(0).max(1e7).nullish() })).min(1).max(40),
      }),
    )
    .min(1)
    .max(3),
});
export type DraftPlan = z.infer<typeof draftSchema>;

export const attachmentSchema = z.object({
  docType: z.enum(['PAYMENT_SCREENSHOT', 'ID_PROOF', 'TICKET', 'VOICE_NOTE', 'ITINERARY', 'OTHER']).catch('OTHER'),
  summary: z.string().max(600).catch(''),
  transcript: z.string().max(4000).nullish(),
  payment: z
    .object({
      amount: z.coerce.number().min(0).max(1e8).nullish(),
      reference: z.string().max(60).nullish(),
      paidOn: z.string().max(40).nullish(),
      payerName: z.string().max(120).nullish(),
      method: z.enum(['UPI', 'BANK_TRANSFER', 'CARD', 'CASH', 'CHEQUE', 'OTHER']).nullish().catch(null),
    })
    .nullish(),
  idProof: z
    .object({
      idType: z.enum(['Aadhaar', 'Passport', 'PAN', 'Voter ID', 'Driving Licence', 'Other']).nullish().catch('Other'),
      name: z.string().max(120).nullish(),
      age: z.coerce.number().int().min(0).max(120).nullish(),
      gender: z.string().max(20).nullish(),
      // a model that ignores the instruction and returns the whole number is cut to 4 here
      last4: z.union([z.string().max(64), z.number()]).nullish().transform((v) => idLast4(v)),
    })
    .nullish(),
  requirements: requirementSchema.partial().nullish(),
});
export type AttachmentParse = z.infer<typeof attachmentSchema>;

// ───────────────────────── Helpers ─────────────────────────

const BRAND = 'TravelBit Holidays, an Indian tour operator (Char Dham / Kedarnath yatras, Himachal, Kashmir, Uttarakhand, Kerala and international holidays)';

export function extractEnquiryRequirements(text: string, context: { today?: string; known?: Record<string, unknown> } = {}) {
  const prompt = [
    `You extract travel requirements for ${BRAND} from a customer's message.`,
    'Return JSON with keys: destination, packageInterest, travelDateText, travelMonth (YYYY-MM), durationNights, adults, children, seniors, budget (total INR number), departureCity, hotelCategory (BUDGET|STANDARD|DELUXE_3_STAR|LUXURY_4_STAR|LUXURY_5_STAR|SWISS_CAMP|HOUSEBOAT), specialRequirements, intent (BOOKING|PRICE_QUERY|INFO|COMPLAINT|OTHER), urgency (HIGH|MEDIUM|LOW), language (hinglish|english|hindi|other), summary (one line).',
    'Use null for anything not stated. Never invent numbers. Never copy ID, Aadhaar, passport or card numbers.',
    `Today is ${context.today ?? new Date().toISOString().slice(0, 10)}.`,
    context.known ? `Already known (do not contradict unless the message clearly changes it): ${JSON.stringify(context.known)}` : '',
    '',
    `Message:\n${redactPII(text).slice(0, 4000)}`,
  ]
    .filter(Boolean)
    .join('\n');
  return geminiJson(requirementSchema, prompt, { task: 'extract' });
}

export function aiLeadScore(summary: Record<string, unknown>) {
  const prompt = [
    `You score sales leads for ${BRAND}. 0 = junk, 100 = ready to book now.`,
    'Consider travel date proximity, budget vs typical package price, group size, completeness of contact details, and buying intent in the messages.',
    'Return JSON {"score": number, "reason": "max 20 words"}.',
    '',
    JSON.stringify(summary).slice(0, 4000),
  ].join('\n');
  return geminiJson(leadScoreSchema, prompt, { task: 'score' });
}

export function suggestInboxReplies(input: { history: { from: 'customer' | 'agent'; text: string }[]; context: Record<string, unknown>; language: 'hinglish' | 'english'; customerLanguage?: string; agentName?: string }) {
  const convo = input.history
    .slice(-12)
    .map((m) => `${m.from === 'customer' ? 'Customer' : 'Agent'}: ${redactPII(m.text).slice(0, 600)}`)
    .join('\n');
  const prompt = [
    `You draft WhatsApp / chat replies for a travel consultant${input.agentName ? ` named ${input.agentName}` : ''} at ${BRAND}.`,
    "Write every reply in the language AND script of the customer's own latest messages: a Marathi message gets a Marathi reply, a Bengali one a Bengali reply, Hindi in Latin letters gets Hinglish, English gets English, and so on for any language. Place names, package names and numbers may stay as they are.",
    input.customerLanguage
      ? `The customer writes in: ${input.customerLanguage}.`
      : `Only if their messages do not show a language, use ${input.language === 'hinglish' ? 'friendly Hinglish (Hindi in Latin script mixed with English)' : 'clear, friendly Indian English'}.`,
    'Give up to 3 alternative replies (tone: friendly / detailed / closing). Keep each under 80 words. Do not promise prices, availability or discounts that are not in the context.',
    'Always greet with "Hello" or "Hi" (do NOT use "Namaste" or "Namaskar" unless the customer greeted with it first).',
    'FIRST understand what the customer is actually asking for and reply ONLY to that topic – NEVER send a generic trip questionnaire for non-package queries:',
    '- Visa query (tourist/business/e-visa/sticker/appointment): ask only visa-relevant details (country, visa type, travel month, number of applicants, passport nationality). Do NOT ask for hotel category, cab, or departure city.',
    '- Flight / train only: ask only origin, destination, travel date, and number of passengers.',
    '- Hotel only: ask only city/area, check-in/check-out dates, rooms, and guests.',
    '- Cab / transport only: ask only pickup, drop, date, and number of passengers.',
    '- Tour package / yatra / holiday: ask only missing travel dates, number of travellers, and departure city.',
    '- General question, status update, payment, complaint, or B2B/supplier message: answer that directly and politely without asking for trip details.',
    'Never say or hint that the office is closed, the team is offline or unavailable, or that someone will reply in office hours. Answer the customer directly.',
    'If the context has promisedFollowUp, the customer asked to be contacted later: confirm warmly that we will do so at exactly that time, and do not press for details.',
    'Return JSON {"replies":[{"tone":"","text":""}],"intent":"short","missingInfo":["..."]}.',
    '',
    `Context: ${JSON.stringify(input.context).slice(0, 2500)}`,
    '',
    `Conversation (latest last):\n${convo}`,
  ].join('\n');
  return geminiJson(replySchema, prompt, { task: 'replies', temperature: 0.4 });
}

export function generateQuotationDraft(input: { enquiry: Record<string, unknown>; catalogue: Record<string, unknown>[]; tiers: boolean; instructions?: string }) {
  const prompt = [
    `You draft a holiday quotation for ${BRAND}. A consultant will review and price-check it before it is sent.`,
    input.tiers ? 'Return exactly 3 tiers named "Budget", "Standard" and "Premium".' : 'Return exactly 1 tier named "Standard".',
    'Each tier lists line items: type (HOTEL|TRANSPORT|DARSHAN_PASS|HELICOPTER|GUIDE|PERMIT|MEALS|ACTIVITY|GONDOLA|HOUSEBOAT|FLIGHT|TRAIN|INSURANCE|OTHER), description, dayNumber (optional), quantity, unitCost (our cost INR, 0 if unknown), unitSell (selling price INR before GST).',
    'Prefer the catalogue package prices given below (pricePerPerson is the GST-inclusive "starts from"). Use realistic Indian market rates for anything else. Do not include GST lines – the CRM adds GST.',
    'Also return title, nights, itinerary (dayNumber, title, description, overnightAt, meals), inclusions and exclusions.',
    'Return JSON {"title":"","nights":0,"itinerary":[],"inclusions":[],"exclusions":[],"tiers":[{"name":"","hotelCategory":null,"items":[]}]}.',
    input.instructions ? `Consultant instructions: ${redactPII(input.instructions).slice(0, 800)}` : '',
    '',
    `Enquiry: ${JSON.stringify(input.enquiry).slice(0, 2500)}`,
    `Catalogue: ${JSON.stringify(input.catalogue).slice(0, 5000)}`,
  ]
    .filter(Boolean)
    .join('\n');
  return geminiJson(draftSchema, prompt, { task: 'draft', temperature: 0.2, timeoutMs: 15_000 });
}

export function parseAttachmentOrVoice(input: { mimeType: string; data: Buffer; caption?: string }) {
  const prompt = [
    `You read a file a customer sent to ${BRAND} on WhatsApp/Instagram/email.`,
    'Classify docType: PAYMENT_SCREENSHOT (UPI / bank transfer proof), ID_PROOF, TICKET, VOICE_NOTE (audio), ITINERARY or OTHER.',
    'For PAYMENT_SCREENSHOT fill payment {amount (INR number), reference (UTR / transaction id), paidOn (YYYY-MM-DD), payerName, method (UPI|BANK_TRANSFER|CARD|CASH|CHEQUE|OTHER)}.',
    'For ID_PROOF fill idProof {idType, name, age, gender, last4}. IMPORTANT: NEVER output the full Aadhaar / passport / PAN number – only its LAST 4 characters in last4.',
    'For audio: transcript (verbatim, max 4000 chars) and requirements (destination, travelDateText, adults, children, budget, departureCity, specialRequirements).',
    'Always give a one-line summary. Use null for anything not visible.',
    input.caption ? `Caption from the customer: ${redactPII(input.caption).slice(0, 400)}` : '',
    'Return JSON {"docType":"","summary":"","transcript":null,"payment":null,"idProof":null,"requirements":null}.',
  ]
    .filter(Boolean)
    .join('\n');
  return geminiJson(attachmentSchema, prompt, { parts: [{ mimeType: input.mimeType, data: input.data }], task: 'parse', timeoutMs: 15_000 });
}


export async function aiStatus() {
  const cfg = await geminiConfig();
  const ai = (await getSetting('automation')).ai;
  return 'ok' in cfg ? { available: false, reason: cfg.reason, model: ai.model, features: ai } : { available: true, reason: null, model: cfg.model, features: ai };
}
