/**
 * WhatsApp Business Cloud API (Meta Graph API).
 * Sending only happens when credentials are saved AND verified. Otherwise the
 * caller gets `{ sent: false, fallbackUrl }` with a wa.me click-to-chat link –
 * we never report a message as sent when it was not.
 */
import { getConnected, getCredentials } from './registry';
import { hmacSha256Hex, safeEqual } from '../lib/crypto';
import { waMeLink, waNumber } from '../lib/phone';

const GRAPH = 'https://graph.facebook.com/v21.0';

export interface WaConfig {
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  displayNumber?: string;
}

export type SendResult =
  | { sent: true; externalId: string }
  | { sent: false; reason: string; fallbackUrl: string };

async function graph<T>(cfg: WaConfig, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${GRAPH}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${cfg.accessToken}`, 'Content-Type': 'application/json', ...(init?.headers || {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(body?.error?.message || `WhatsApp API error ${res.status}`);
  return body;
}

/** Called from Settings → Integrations → Verify. */
export async function verifyWhatsApp(): Promise<{ ok: boolean; detail: string }> {
  const c = await getCredentials<WaConfig>('whatsapp');
  if (!c) return { ok: false, detail: 'Credentials not saved' };
  try {
    const info = await graph<{ display_phone_number?: string; verified_name?: string }>(c.config, `/${c.config.phoneNumberId}?fields=display_phone_number,verified_name`);
    return { ok: true, detail: `${info.verified_name || 'Business'} · ${info.display_phone_number || ''}`.trim() };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

export async function sendWhatsAppText(toE164: string, text: string): Promise<SendResult> {
  const cfg = await getConnected<WaConfig>('whatsapp');
  if (!cfg) return { sent: false, reason: 'WhatsApp Cloud API not connected', fallbackUrl: waMeLink(toE164, text) };
  try {
    const r = await graph<{ messages: { id: string }[] }>(cfg, `/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', to: waNumber(toE164), type: 'text', text: { preview_url: true, body: text } }),
    });
    return { sent: true, externalId: r.messages[0].id };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: waMeLink(toE164, text) };
  }
}

/** Approved template message (required outside the 24-hour customer-service window). */
export async function sendWhatsAppTemplate(toE164: string, templateName: string, language: string, params: string[], fallbackText: string): Promise<SendResult> {
  const cfg = await getConnected<WaConfig>('whatsapp');
  if (!cfg) return { sent: false, reason: 'WhatsApp Cloud API not connected', fallbackUrl: waMeLink(toE164, fallbackText) };
  try {
    const r = await graph<{ messages: { id: string }[] }>(cfg, `/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: waNumber(toE164),
        type: 'template',
        template: {
          name: templateName,
          language: { code: language },
          components: params.length ? [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: p })) }] : [],
        },
      }),
    });
    return { sent: true, externalId: r.messages[0].id };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: waMeLink(toE164, fallbackText) };
  }
}

/** Upload a PDF and send it as a document message. */
export async function sendWhatsAppDocument(toE164: string, pdf: Buffer, filename: string, caption: string, fallbackText: string): Promise<SendResult> {
  const cfg = await getConnected<WaConfig>('whatsapp');
  if (!cfg) return { sent: false, reason: 'WhatsApp Cloud API not connected', fallbackUrl: waMeLink(toE164, fallbackText) };
  try {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', 'application/pdf');
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), filename);
    const up = await fetch(`${GRAPH}/${cfg.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.accessToken}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const media = (await up.json()) as { id?: string; error?: { message: string } };
    if (!up.ok || !media.id) throw new Error(media.error?.message || 'Media upload failed');
    const r = await graph<{ messages: { id: string }[] }>(cfg, `/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', to: waNumber(toE164), type: 'document', document: { id: media.id, filename, caption } }),
    });
    return { sent: true, externalId: r.messages[0].id };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: waMeLink(toE164, fallbackText) };
  }
}

/** Meta signs webhook bodies: X-Hub-Signature-256: sha256=<hmac(appSecret, rawBody)> */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header || !header.startsWith('sha256=') || !appSecret) return false;
  return safeEqual(header.slice(7), hmacSha256Hex(appSecret, rawBody));
}
