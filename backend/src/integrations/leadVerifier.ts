/**
 * Lead Verification Gate:
 * Calls the configured FastAPI / n8n verification webhook (if set and connected)
 * to decide whether an inbound email or social message is a genuine travel lead.
 * Falls back to a strict travel-intent + anti-newsletter/spam classifier when no
 * external verifyUrl is configured.
 */
import { z } from 'zod';
import { geminiJson } from '../services/automation/gemini';
import { redactPII } from '../services/automation/log';
import { REGIONAL_TRAVEL } from '../services/automation/language';
import { getCredentials } from './registry';
import { hmacSha256Hex } from '../lib/crypto';
import { logger } from '../lib/logger';

export interface LeadCheckInput {
  channel: 'EMAIL' | 'WHATSAPP' | 'INSTAGRAM' | 'MESSENGER';
  senderName?: string;
  email?: string;
  phone?: string;
  subject?: string;
  text?: string;
}

export interface LeadCheckResult {
  valid: boolean;
  reason: string;
  via: 'fastapi_n8n' | 'builtin';
  /** Certain junk (promo, reel share, robot sender). Unclear chat messages are not leads, but are still shown and answered. */
  spam?: boolean;
}

const JUNK_SENDER = /(no[-_]?reply|donotreply|mailer-daemon|newsletter|notifications?|alerts?|billing|invoice|receipts?|updates?@|marketing@|promo@|digest@|automated|bounce)/i;
const JUNK_BODY = /(unsubscribe|view in browser|manage preferences|opt[- ]out|verification code|one[- ]time password|\botp\b|privacy policy|terms of service)/i;
const SOCIAL_SPAM =
  /\b(like\s*(?:and\s*)?comment|comment\s*(?:and\s*)?share|follow\s*(?:me|back|for\s*follow)|f4f|l4l|collab(?:oration)?|paid\s*(?:promo|promotion|partnership)|shoutout|dm\s*for\s*(?:promo|collab)|link\s*in\s*bio|earn\s*money|work\s*from\s*home|crypto|forex|loan|seo\s*service|web\s*(?:design|development)|digital\s*marketing)\b/i;
const B2B_VENDOR =
  /\b(b2b\s*(?:rates?|partner|offer|package)|dmc\s*(?:rates?|partner)|agent\s*rates?|special\s*b2b|travel\s*partner|hotelier\s*partnership|seo\s*proposal|backlinks?)\b/i;
/** Footers that only mass mailings have. A person asking for a trip never writes these, however much travel is mentioned. */
const BULK_FOOTER =
  /(\bunsubscribe\b|view (this |the )?(e-?mail |message |newsletter )?(in|on) (your |a |the )?(web )?browser|(manage|update) (your |e-?mail )*preferences|this (message|e-?mail|newsletter) was sent to|you('re| are) receiving this (e-?mail|message|newsletter)|opt[- ]out of)/i;
export const isBulkMail = (text: string, html?: string | null) => BULK_FOOTER.test(text) || (!!html && BULK_FOOTER.test(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')));
/** Hotels, DMCs and agents selling to us. */
const SELLER =
  /\b(dear\s+(valued\s+)?(travel\s+)?(partners?|agents?|trade\s+partners?)|rack\s*rates?|(net|contracted|agent|trade)\s+rates?|commission(able)?\s+(rates?|to\s+agents?)|fam\s+trip|(sensex|nifty)|auction\s+propert(y|ies)|your\s+(travel\s+)?website\s+(is\s+)?(outdated|ranking|design))\b/i;
const TRAVEL_INTENT =
  /\b(tour|package|packages|yatra|char\s*dham|chardham|kedarnath|badrinath|gangotri|yamunotri|hemkund|kashmir|manali|shimla|ladakh|leh|uttarakhand|nainital|mussoorie|corbett|auli|rishikesh|haridwar|goa|kerala|rajasthan|jaipur|udaipur|andaman|bali|dubai|thailand|singapore|maldives|europe|nepal|bhutan|ayodhya|varanasi|honeymoon|family\s*trip|group\s*tour|holiday|vacation|itinerary|hotel|resort|cab|taxi|tempo|traveller|helicopter|heli|darshan|quote|quotation|price|cost|budget|pax|adults|children|nights|days|ex[-\s]?delhi|ex[-\s]?haridwar|booking|book\s*now|travel\s*date|trip|visit)\b/i;
const ENQUIRY_PHRASE =
  /\b(how\s*much|rate|rates|details?|price|charges?|fees?|want\s*to\s*(?:go|book|visit|travel)|planning|need\s*(?:a|info|details)|call\s*me|contact|number|dates?|family|couple|person|batao|kitna|kitne|chahiye|bhejo|jankari)\b/i;

const GREETING = /\b(hi+|hello+|hey+|hlo|helo|namaste|namaskar|good\s*(?:morning|afternoon|evening|night)|sir|madam|mam|ji|jai\s*(?:shree|shri|sri)?\s*\w+)\b/gi;
/** Asking us something, in English, Hinglish or Hindi – also when no destination is named. */
const ASKS =
  /\?|\b(kya|kaise|kab|kaha|kahan|kaun|konsa|kaunsa|kis|bata(?:o|iye|yen|ye|do)|btao|btaye|bhej(?:o|iye|do|dijiye)|chahiy?e|jana\s+h(?:ai|e)|jaana\s+hai|ghumn[ae]|milega|please\s+(?:tell|share|send|provide|suggest|let)|pls\s+(?:tell|share|send)|tell\s+me|can\s+(?:you|i|we)|could\s+you|do\s+you|is\s+there|are\s+there|available|availability|looking\s+for|interested|information|info|enquiry|inquiry|query|(?:i|we)\s+(?:want|need|would\s+like))\b|क्या|कैसे|कब|कहाँ|कहां|कितन|बताओ|बताइ|बताएं|चाहिए|जानकारी|भेज|जाना/i;
/** Not a trip: people looking for work, or small talk. */
const OFF_TOPIC = /\b(job|jobs|vacanc(?:y|ies)|hiring|resume|cv|internship|naukri|salary)\b/i;
const SMALL_TALK = /^\W*(how\s+(are|r)\s+(you|u)|kaise\s+(ho|hai|hain)(\s+aap)?|kya\s+haal(\s+(hai|chaal))?|who\s+(are|r|is)\s+(you|this|u)|aap\s+kaun(\s+(ho|hai|hain))?|what'?s\s*up)\W*$/i;
/** Someone offering rooms, cars or services to us. */
const OFFERS_US = /\b(we\s+(?:provide|offer|supply|deal)|we\s+(?:have|own|run)\s+(?:an?\s+|our\s+)?(?:own\s+)?(?:hotels?|rooms?|resort|homestay|camps?|cabs?|fleet)|our\s+(?:hotels?|resort|property|company|agency|services?|fleet))\b/i;
/** A mail in which the writer wants a trip themselves; hotels also write "Goa hotel, best price". */
const BUYER_MAIL =
  /\b((?:i|we)(?:'m|'re|\s+am|\s+are)?\s+(?:want|need|looking|planning|interested|would\s+like|plan|wish)|(?:share|send|provide|need|want)\s+(?:me\s+|us\s+)?(?:the\s+|a\s+|your\s+)?(?:best\s+)?(?:price|quotation|quote|itinerary|details?|cost|package)|(?:for|hum|we\s+are)\s+\d+\s*(?:people|persons?|adults?|pax|members?|log)|chahiy?e|jana\s+hai|kitna|kitne)\b/i;

function asksUs(text: string) {
  const rest = text.replace(GREETING, ' ').trim();
  return /\p{L}{2,}/u.test(rest) && !SMALL_TALK.test(rest) && !OFF_TOPIC.test(rest) && ASKS.test(rest);
}

/** Certainly a customer: no AI needed, and no AI may hide them. */
export function isClearCustomer(input: LeadCheckInput): boolean {
  const combined = `${input.subject ?? ''}\n${input.text ?? ''}`.trim();
  if (B2B_VENDOR.test(combined) || SELLER.test(combined) || OFFERS_US.test(combined) || OFF_TOPIC.test(combined)) return false;
  if (!builtinLeadFilter(input).valid) return false;
  return input.channel !== 'EMAIL' || BUYER_MAIL.test(combined);
}

export function builtinLeadFilter(input: LeadCheckInput): LeadCheckResult {
  const email = (input.email || '').trim();
  const subject = (input.subject || '').trim();
  const text = (input.text || '').trim();
  const combined = `${subject}\n${text}`;

  if (email && JUNK_SENDER.test(email)) {
    return { valid: false, reason: 'Automated/newsletter sender', via: 'builtin', spam: true };
  }
  if (SOCIAL_SPAM.test(combined)) {
    return { valid: false, reason: 'Spam / promo / engagement-bait message', via: 'builtin', spam: true };
  }
  const travel = TRAVEL_INTENT.test(combined) || REGIONAL_TRAVEL.test(combined);
  if (JUNK_BODY.test(combined) && !travel) {
    return { valid: false, reason: 'Marketing/notification email without travel intent', via: 'builtin', spam: true };
  }
  if (input.channel === 'EMAIL') {
    if (isBulkMail(combined)) return { valid: false, reason: 'Promotional / bulk email', via: 'builtin', spam: true };
    if (B2B_VENDOR.test(combined) || SELLER.test(combined)) {
      return { valid: false, reason: 'B2B / vendor promotional email', via: 'builtin' };
    }
    if (!travel) {
      return { valid: false, reason: 'No travel/tour enquiry keywords found', via: 'builtin' };
    }
    return { valid: true, reason: 'Matched travel enquiry keywords', via: 'builtin' };
  }
  // For WhatsApp / Instagram / Messenger: skip reel shares, stickers, likes, or generic non-enquiry chatter
  if (/^\[(ig_reel|story_mention|sticker|like|share|thumbs_up|attachment|message)\]$/i.test(text) || /^(instagram|messenger) chat$/i.test(text)) {
    return { valid: false, reason: 'Non-lead media/reel share', via: 'builtin', spam: true };
  }
  if (travel || ENQUIRY_PHRASE.test(combined) || asksUs(combined)) {
    return { valid: true, reason: 'Potential travel enquiry', via: 'builtin' };
  }
  return { valid: false, reason: 'No travel or enquiry intent detected', via: 'builtin' };
}

async function verifyWithGemini(input: LeadCheckInput): Promise<LeadCheckResult | null> {
  const prompt = [
    'You are a strict lead-qualification filter for TravelBit Holidays, an Indian travel agency selling domestic & international tour packages, Char Dham/Kedarnath yatras, hotels, and cabs.',
    'Decide if this inbound message is a genuine potential travel customer enquiry (valid: true) OR spam, promo, engagement-bait ("like comment share"), B2B vendor pitch, OTP/newsletter, or unrelated casual chatter (valid: false).',
    'Valid only if the sender wants to BUY or ask about a trip for themselves or their group. Hotels, DMCs, agents and software sellers offering rooms, rates, listings or services to us, booking-site notices, feedback requests, finance, property and job mails are NOT valid, even when they name a destination.',
    'The message may be in any language (Hindi, Marathi, Bengali, Gujarati, Tamil …); the language never makes it invalid.',
    'Reply ONLY with JSON: {"valid": boolean, "reason": "short 3-8 word reason"}',
    '',
    `Channel: ${input.channel}`,
    input.senderName ? `Sender: ${input.senderName}` : '',
    input.email ? `Email: ${input.email}` : '',
    input.subject ? `Subject: ${input.subject}` : '',
    `Message: ${redactPII(input.text || '').slice(0, 1200)}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await geminiJson(z.object({ valid: z.boolean(), reason: z.string().catch('') }), prompt, { temperature: 0, timeoutMs: 6_000, task: 'lead-filter' });
  if (!res.ok) return null; // the built-in filter decides
  return { valid: res.data.valid, reason: res.data.reason || (res.data.valid ? 'Verified by Gemini AI' : 'Filtered by Gemini AI'), via: 'fastapi_n8n' };
}

export async function verifyPotentialLead(input: LeadCheckInput): Promise<LeadCheckResult> {
  const email = (input.email || '').trim();
  const text = (input.text || '').trim();
  const combined = `${input.subject || ''}\n${text}`;
  // Fast deterministic block for obvious automated/reel/spam noise before calling any external AI/webhook.
  if ((input.channel === 'EMAIL' && isBulkMail(combined)) || (email && JUNK_SENDER.test(email)) || SOCIAL_SPAM.test(combined) || /^\[(ig_reel|story_mention|sticker|like|share|thumbs_up|attachment|message)\]$/i.test(text)) {
    return builtinLeadFilter(input);
  }

  try {
    const creds = await getCredentials<{ geminiApiKey?: string; inboundSecret?: string; verifyUrl?: string }>('automation');
    const url = creds?.config.verifyUrl?.trim();
    if (url && creds?.status === 'CONNECTED') {
      const payload = JSON.stringify(input);
      const sig = creds.config.inboundSecret ? hmacSha256Hex(creds.config.inboundSecret, payload) : '';
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(creds.config.inboundSecret ? { 'X-TB-Webhook-Secret': creds.config.inboundSecret } : {}),
          ...(sig ? { 'X-TB-Signature': `sha256=${sig}` } : {}),
        },
        body: payload,
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { valid?: boolean; isLead?: boolean; reason?: string };
        const valid = typeof data.valid === 'boolean' ? data.valid : typeof data.isLead === 'boolean' ? data.isLead : true;
        return { valid, reason: data.reason || (valid ? 'Verified by FastAPI/n8n' : 'Rejected by FastAPI/n8n'), via: 'fastapi_n8n' };
      }
    }
    if (isClearCustomer(input)) return builtinLeadFilter(input);
    const geminiKey = creds?.config.geminiApiKey?.trim();
    if (geminiKey && creds?.status === 'CONNECTED') {
      const ai = await verifyWithGemini(input);
      if (ai) return ai;
    }
  } catch (e) {
    logger.debug({ err: (e as Error).message }, 'external lead verifier failed, falling back to built-in filter');
  }
  return builtinLeadFilter(input);
}
