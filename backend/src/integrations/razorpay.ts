/**
 * Razorpay Payment Links. Webhooks are verified with HMAC-SHA256 of the raw body
 * (header X-Razorpay-Signature) using the webhook secret.
 */
import { getConnected, getCredentials } from './registry';
import { hmacSha256Hex, safeEqual } from '../lib/crypto';

interface RzpConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

const auth = (c: RzpConfig) => 'Basic ' + Buffer.from(`${c.keyId}:${c.keySecret}`).toString('base64');

export async function verifyRazorpay(): Promise<{ ok: boolean; detail: string }> {
  const c = await getCredentials<RzpConfig>('razorpay');
  if (!c) return { ok: false, detail: 'Credentials not saved' };
  try {
    const res = await fetch('https://api.razorpay.com/v1/payment_links?count=1', {
      headers: { Authorization: auth(c.config) },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ok: false, detail: `Razorpay rejected the keys (${res.status})` };
    return { ok: true, detail: `Razorpay ${c.config.keyId.startsWith('rzp_live') ? 'live' : 'test'} mode` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

export async function createPaymentLink(opts: {
  amount: number;
  description: string;
  referenceId: string;
  customer: { name: string; contact?: string | null; email?: string | null };
  callbackUrl?: string;
}): Promise<{ id: string; shortUrl: string }> {
  const cfg = await getConnected<RzpConfig>('razorpay');
  if (!cfg) throw new Error('Razorpay is not connected. Add and verify keys in Settings → Integrations.');
  const res = await fetch('https://api.razorpay.com/v1/payment_links', {
    method: 'POST',
    headers: { Authorization: auth(cfg), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: Math.round(opts.amount * 100),
      currency: 'INR',
      accept_partial: false,
      description: opts.description.slice(0, 2048),
      reference_id: opts.referenceId.slice(0, 40),
      customer: { name: opts.customer.name, contact: opts.customer.contact || undefined, email: opts.customer.email || undefined },
      notify: { sms: false, email: false },
      reminder_enable: true,
      callback_url: opts.callbackUrl,
      callback_method: opts.callbackUrl ? 'get' : undefined,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json()) as { id?: string; short_url?: string; error?: { description?: string } };
  if (!res.ok || !body.id) throw new Error(body.error?.description || `Razorpay error ${res.status}`);
  return { id: body.id, shortUrl: body.short_url! };
}

export function verifyRazorpaySignature(rawBody: Buffer | undefined, signature: string | undefined, secret: string): boolean {
  if (!rawBody || !signature || !secret) return false;
  return safeEqual(signature, hmacSha256Hex(secret, rawBody));
}
