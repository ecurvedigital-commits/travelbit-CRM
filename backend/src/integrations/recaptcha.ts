import { getConnected } from './registry';

interface RecaptchaConfig {
  siteKey: string;
  secretKey: string;
  minScore?: string;
}

/** Returns true when reCAPTCHA is not configured (optional) or the token passes. */
export async function checkRecaptcha(token: string | undefined, ip?: string, required = false): Promise<{ ok: boolean; reason?: string }> {
  const cfg = await getConnected<RecaptchaConfig>('recaptcha');
  if (!cfg) return required ? { ok: false, reason: 'reCAPTCHA required but not configured' } : { ok: true };
  if (!token) return required ? { ok: false, reason: 'Missing reCAPTCHA token' } : { ok: true };
  try {
    const res = await fetch('https://www.google.com/recaptcha/api/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: cfg.secretKey, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(8_000),
    });
    const body = (await res.json()) as { success: boolean; score?: number };
    const min = Number(cfg.minScore || 0.5);
    if (!body.success) return { ok: false, reason: 'reCAPTCHA failed' };
    if (body.score !== undefined && body.score < min) return { ok: false, reason: 'reCAPTCHA score too low' };
    return { ok: true };
  } catch {
    // Google unreachable: don't lose a real lead; rate limits + honeypot still apply.
    return { ok: !required };
  }
}

export async function verifyRecaptchaConfig(): Promise<{ ok: boolean; detail: string }> {
  // Google offers no key-check endpoint; a bogus token returns "invalid-input-response" for a valid secret
  // and "invalid-input-secret" for a wrong one.
  const { getCredentials } = await import('./registry');
  const c = await getCredentials<RecaptchaConfig>('recaptcha');
  if (!c) return { ok: false, detail: 'Credentials not saved' };
  try {
    const res = await fetch('https://www.google.com/recaptcha/api/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: c.config.secretKey, response: 'verification-probe' }),
      signal: AbortSignal.timeout(8_000),
    });
    const body = (await res.json()) as { 'error-codes'?: string[] };
    if (body['error-codes']?.includes('invalid-input-secret')) return { ok: false, detail: 'Secret key rejected by Google' };
    return { ok: true, detail: 'Secret key accepted' };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}
