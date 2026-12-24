import { describe, it, expect } from 'vitest';
import { consentDecision, planChannelSend, rateDeferral, quietDeferral, windowState, WINDOW_MS } from '../../src/services/automation/guardrails';
import { redactPII, sanitize } from '../../src/services/automation/log';
import { zonedToUtc } from '../../src/services/automation/time';

const QUIET = { enabled: true, start: '21:30', end: '08:30' };
const optIn = { marketingOptIn: true, optOutAt: null };
const noOptIn = { marketingOptIn: false, optOutAt: null };
const optedOut = { marketingOptIn: true, optOutAt: new Date() };

describe('consent', () => {
  it('transactional always allowed, even after opt-out', () => {
    expect(consentDecision('TRANSACTIONAL', optedOut).ok).toBe(true);
  });
  it('opt-out blocks service and marketing', () => {
    expect(consentDecision('SERVICE', optedOut)).toMatchObject({ ok: false, code: 'OPTED_OUT' });
    expect(consentDecision('MARKETING', optedOut)).toMatchObject({ ok: false, code: 'OPTED_OUT' });
  });
  it('marketing needs marketingOptIn; service does not', () => {
    expect(consentDecision('MARKETING', noOptIn)).toMatchObject({ ok: false, code: 'NO_MARKETING_CONSENT' });
    expect(consentDecision('MARKETING', optIn).ok).toBe(true);
    expect(consentDecision('SERVICE', noOptIn).ok).toBe(true);
  });
});

describe('Meta 24-hour window', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  it('window state', () => {
    expect(windowState(null, now).open).toBe(false);
    expect(windowState(new Date(now.getTime() - WINDOW_MS + 60_000), now).open).toBe(true);
    expect(windowState(new Date(now.getTime() - WINDOW_MS - 1), now).open).toBe(false);
  });
  it('inside window: freeform on every channel', () => {
    for (const c of ['WHATSAPP', 'INSTAGRAM', 'MESSENGER', 'EMAIL'] as const) expect(planChannelSend(c, true).mode).toBe('FREEFORM');
  });
  it('outside window: WhatsApp needs an approved template, IG/Messenger skip, email unaffected', () => {
    expect(planChannelSend('WHATSAPP', false, 'quote_followup_d1')).toEqual({ mode: 'TEMPLATE', templateName: 'quote_followup_d1' });
    expect(planChannelSend('WHATSAPP', false, null)).toMatchObject({ mode: 'SKIP', code: 'SKIPPED_OUTSIDE_24H_WINDOW' });
    expect(planChannelSend('WHATSAPP', false, '  ')).toMatchObject({ mode: 'SKIP' });
    expect(planChannelSend('INSTAGRAM', false, 'anything')).toMatchObject({ mode: 'SKIP', code: 'SKIPPED_OUTSIDE_24H_WINDOW' });
    expect(planChannelSend('MESSENGER', false)).toMatchObject({ mode: 'SKIP', code: 'SKIPPED_OUTSIDE_24H_WINDOW' });
    expect(planChannelSend('EMAIL', false).mode).toBe('FREEFORM');
  });
});

describe('quiet hours & rate caps', () => {
  const night = zonedToUtc('2026-12-24', '23:00');
  it('defers non-urgent sends to 08:30 IST; urgent and opted-out-of-quiet go now', () => {
    expect(quietDeferral(night, QUIET, false)!.toISOString()).toBe(zonedToUtc('2026-12-25', '08:30').toISOString());
    expect(quietDeferral(night, QUIET, true)).toBeNull();
    expect(quietDeferral(night, QUIET, false, false)).toBeNull();
  });
  const base = { category: 'SERVICE' as const, urgent: false, channel: 'WHATSAPP' as const, customerSentToday: 0, maxPerCustomerPerDay: 4, globalWhatsAppLastHour: 0, maxGlobalWhatsAppPerHour: 120, now: zonedToUtc('2026-12-24', '15:00') };
  it('per-customer cap defers to next morning, spares transactional and urgent', () => {
    expect(rateDeferral(base)).toBeNull();
    const capped = rateDeferral({ ...base, customerSentToday: 4 })!;
    expect(capped.code).toBe('CUSTOMER_DAILY_CAP');
    expect(capped.until.toISOString()).toBe(zonedToUtc('2026-12-25', '09:30').toISOString());
    expect(rateDeferral({ ...base, customerSentToday: 9, category: 'TRANSACTIONAL' })).toBeNull();
    expect(rateDeferral({ ...base, customerSentToday: 9, urgent: true })).toBeNull();
  });
  it('global WhatsApp hourly cap defers by 10 minutes, only for WhatsApp', () => {
    const g = rateDeferral({ ...base, globalWhatsAppLastHour: 120 })!;
    expect(g.code).toBe('GLOBAL_HOURLY_CAP');
    expect(g.until.getTime() - base.now.getTime()).toBe(10 * 60_000);
    expect(rateDeferral({ ...base, channel: 'EMAIL', globalWhatsAppLastHour: 999 })).toBeNull();
  });
});

describe('PII redaction & log sanitising', () => {
  it('masks Aadhaar, PAN, passport and card numbers', () => {
    const out = redactPII('Aadhaar 1234 5678 9012, PAN ABCDE1234F, passport K1234567, card 4111 1111 1111 1111');
    expect(out).not.toContain('1234 5678 9012');
    expect(out).toContain('9012');
    expect(out).not.toContain('ABCDE1234F');
    expect(out).not.toContain('K1234567');
    expect(out).not.toContain('4111 1111 1111 1111');
  });
  it('drops secret-looking keys recursively', () => {
    const s = sanitize({ geminiApiKey: 'k', accessToken: 't', nested: { smtpPassword: 'p', ok: 'yes', aadhaarNumber: '1' } }) as Record<string, unknown>;
    expect(s.geminiApiKey).toBeUndefined();
    expect(s.accessToken).toBeUndefined();
    expect(s.nested).toEqual({ ok: 'yes' });
  });
});
