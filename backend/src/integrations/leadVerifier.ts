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
}

const JUNK_SENDER = /(no[-_]?reply|donotreply|mailer-daemon|newsletter|notifications?|alerts?|billing|invoice|receipts?|updates?@|marketing@|promo@|digest@|automated|bounce)/i;
const JUNK_BODY = /(unsubscribe|view in browser|manage preferences|opt[- ]out|verification code|one[- ]time password|\botp\b|privacy policy|terms of service)/i;
const TRAVEL_INTENT =
  /\b(tour|package|packages|yatra|char\s*dham|chardham|kedarnath|badrinath|gangotri|yamunotri|hemkund|kashmir|manali|shimla|ladakh|leh|uttarakhand|nainital|mussoorie|corbett|auli|rishikesh|haridwar|goa|kerala|rajasthan|jaipur|udaipur|andaman|bali|dubai|thailand|singapore|maldives|europe|nepal|bhutan|honeymoon|family\s*trip|group\s*tour|holiday|vacation|itinerary|hotel|resort|cab|taxi|tempo|traveller|helicopter|heli|darshan|quote|quotation|price|cost|budget|pax|adults|children|nights|days|ex[-\s]?delhi|ex[-\s]?haridwar|booking|book\s*now|travel\s*date)\b/i;

export function builtinLeadFilter(input: LeadCheckInput): LeadCheckResult {
  const email = (input.email || '').trim();
  const subject = (input.subject || '').trim();
  const text = (input.text || '').trim();
  const combined = `${subject}\n${text}`;

  if (email && JUNK_SENDER.test(email)) {
    return { valid: false, reason: 'Automated/newsletter sender', via: 'builtin' };
  }
  if (JUNK_BODY.test(combined) && !TRAVEL_INTENT.test(combined)) {
    return { valid: false, reason: 'Marketing/notification email without travel intent', via: 'builtin' };
  }
  if (input.channel === 'EMAIL') {
    if (!TRAVEL_INTENT.test(combined)) {
      return { valid: false, reason: 'No travel/tour enquiry keywords found', via: 'builtin' };
    }
    return { valid: true, reason: 'Matched travel enquiry keywords', via: 'builtin' };
  }
  // For WhatsApp / Instagram / Messenger: skip pure reel shares or empty/1-word noise unless travel intent or inquiry text is present
  if (/^\[(ig_reel|sticker|like|share|thumbs_up|attachment)\]/i.test(text) && !TRAVEL_INTENT.test(text)) {
    return { valid: false, reason: 'Non-lead media/reel share', via: 'builtin' };
  }
  if (TRAVEL_INTENT.test(combined) || text.length >= 12) {
    return { valid: true, reason: 'Potential social/chat lead', via: 'builtin' };
  }
  return { valid: false, reason: 'Short/non-lead message', via: 'builtin' };
}

export async function verifyPotentialLead(input: LeadCheckInput): Promise<LeadCheckResult> {
  try {
    const creds = await getCredentials<{ inboundSecret?: string; verifyUrl?: string }>('automation');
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
  } catch (e) {
    logger.debug({ err: (e as Error).message }, 'external lead verifier failed, falling back to built-in filter');
  }
  return builtinLeadFilter(input);
}
