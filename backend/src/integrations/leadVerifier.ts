/**
 * Lead Verification Gate:
 * Calls the configured FastAPI / n8n verification webhook (if set and connected)
 * to decide whether an inbound email or social message is a genuine travel lead.
 * Falls back to a strict travel-intent + anti-newsletter/spam classifier when no
 * external verifyUrl is configured.
 */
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
const TRAVEL_INTENT =
  /\b(tour|package|packages|yatra|char\s*dham|chardham|kedarnath|badrinath|gangotri|yamunotri|hemkund|kashmir|manali|shimla|ladakh|leh|uttarakhand|nainital|mussoorie|corbett|auli|rishikesh|haridwar|goa|kerala|rajasthan|jaipur|udaipur|andaman|bali|dubai|thailand|singapore|maldives|europe|nepal|bhutan|ayodhya|varanasi|honeymoon|family\s*trip|group\s*tour|holiday|vacation|itinerary|hotel|resort|cab|taxi|tempo|traveller|helicopter|heli|darshan|quote|quotation|price|cost|budget|pax|adults|children|nights|days|ex[-\s]?delhi|ex[-\s]?haridwar|booking|book\s*now|travel\s*date|trip|visit)\b/i;
const ENQUIRY_PHRASE =
  /\b(how\s*much|rate|rates|details?|price|charges?|fees?|want\s*to\s*(?:go|book|visit|travel)|planning|need\s*(?:a|info|details)|call\s*me|contact|number|dates?|family|couple|person|batao|kitna|kitne|chahiye|bhejo|jankari)\b/i;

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
  if (JUNK_BODY.test(combined) && !TRAVEL_INTENT.test(combined)) {
    return { valid: false, reason: 'Marketing/notification email without travel intent', via: 'builtin', spam: true };
  }
  if (input.channel === 'EMAIL') {
    if (B2B_VENDOR.test(combined)) {
      return { valid: false, reason: 'B2B / vendor promotional email', via: 'builtin' };
    }
    if (!TRAVEL_INTENT.test(combined)) {
      return { valid: false, reason: 'No travel/tour enquiry keywords found', via: 'builtin' };
    }
    return { valid: true, reason: 'Matched travel enquiry keywords', via: 'builtin' };
  }
  // For WhatsApp / Instagram / Messenger: skip reel shares, stickers, likes, or generic non-enquiry chatter
  if (/^\[(ig_reel|story_mention|sticker|like|share|thumbs_up|attachment|message)\]$/i.test(text) || /^(instagram|messenger) chat$/i.test(text)) {
    return { valid: false, reason: 'Non-lead media/reel share', via: 'builtin', spam: true };
  }
  if (TRAVEL_INTENT.test(combined) || ENQUIRY_PHRASE.test(combined)) {
    return { valid: true, reason: 'Potential travel enquiry', via: 'builtin' };
  }
  return { valid: false, reason: 'No travel or enquiry intent detected', via: 'builtin' };
}

async function verifyWithGemini(apiKey: string, input: LeadCheckInput): Promise<LeadCheckResult | null> {
  const prompt = [
    'You are a strict lead-qualification filter for TravelBit Holidays, an Indian travel agency selling domestic & international tour packages, Char Dham/Kedarnath yatras, hotels, and cabs.',
    'Decide if this inbound message is a genuine potential travel customer enquiry (valid: true) OR spam, promo, engagement-bait ("like comment share"), B2B vendor pitch, OTP/newsletter, or unrelated casual chatter (valid: false).',
    'Reply ONLY with JSON: {"valid": boolean, "reason": "short 3-8 word reason"}',
    '',
    `Channel: ${input.channel}`,
    input.senderName ? `Sender: ${input.senderName}` : '',
    input.email ? `Email: ${input.email}` : '',
    input.subject ? `Subject: ${input.subject}` : '',
    `Message: ${(input.text || '').slice(0, 1200)}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
      signal: AbortSignal.timeout(6_000),
    },
  );
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  } | null;
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) return null;
  const parsed = JSON.parse(rawText) as { valid?: boolean; reason?: string };
  if (typeof parsed.valid !== 'boolean') return null;
  return { valid: parsed.valid, reason: parsed.reason || (parsed.valid ? 'Verified by Gemini AI' : 'Filtered by Gemini AI'), via: 'fastapi_n8n' };
}

export async function verifyPotentialLead(input: LeadCheckInput): Promise<LeadCheckResult> {
  const email = (input.email || '').trim();
  const text = (input.text || '').trim();
  const combined = `${input.subject || ''}\n${text}`;
  // Fast deterministic block for obvious automated/reel/spam noise before calling any external AI/webhook.
  if ((email && JUNK_SENDER.test(email)) || SOCIAL_SPAM.test(combined) || /^\[(ig_reel|story_mention|sticker|like|share|thumbs_up|attachment|message)\]$/i.test(text)) {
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
    const geminiKey = creds?.config.geminiApiKey?.trim();
    if (geminiKey && creds?.status === 'CONNECTED') {
      const ai = await verifyWithGemini(geminiKey, input);
      if (ai) return ai;
    }
  } catch (e) {
    logger.debug({ err: (e as Error).message }, 'external lead verifier failed, falling back to built-in filter');
  }
  return builtinLeadFilter(input);
}
