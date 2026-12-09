/**
 * WhatsApp Business Cloud API (Meta Graph API).
 * Sending only happens when credentials are saved AND verified. Otherwise the
 * caller gets `{ sent: false, fallbackUrl }` with a wa.me click-to-chat link –
 * we never report a message as sent when it was not.
 */
import { getConnected, getCredentials, WHATSAPP_LINES, type MetaAppConfig, type WhatsAppLine } from './registry';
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

/** The shared Meta app's System-user token stands in for a line without its own token. */
async function withAppToken(cfg: WaConfig): Promise<WaConfig> {
  if (cfg.accessToken) return cfg;
  const app = await getCredentials<MetaAppConfig>('meta_app');
  return { ...cfg, accessToken: app?.config.systemUserToken || '' };
}

/**
 * The connected line to send from: the one asked for when it is connected, otherwise
 * number 1, then number 2. Null when no WhatsApp number is connected.
 */
export async function resolveLine(preferred?: string | null): Promise<{ line: WhatsAppLine; cfg: WaConfig } | null> {
  const order = [...new Set([preferred, ...WHATSAPP_LINES].filter((l): l is WhatsAppLine => WHATSAPP_LINES.includes(l as WhatsAppLine)))];
  for (const line of order) {
    const cfg = await getConnected<WaConfig>(line);
    if (cfg) return { line, cfg: await withAppToken(cfg) };
  }
  return null;
}

/** Which line received a webhook, from the phone_number_id Meta sends with it. */
export async function lineForPhoneNumberId(phoneNumberId?: string): Promise<WhatsAppLine | null> {
  if (!phoneNumberId) return null;
  for (const line of WHATSAPP_LINES) {
    const c = await getCredentials<WaConfig>(line);
    if (c?.config.phoneNumberId === phoneNumberId) return line;
  }
  return null;
}

export type SendResult =
  | { sent: true; externalId: string; account?: string }
  | { sent: false; reason: string; fallbackUrl: string; account?: string };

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
export async function verifyWhatsApp(line: WhatsAppLine = 'whatsapp'): Promise<{ ok: boolean; detail: string }> {
  const c = await getCredentials<WaConfig>(line);
  if (!c) return { ok: false, detail: 'Credentials not saved' };
  const cfg = await withAppToken(c.config);
  if (!cfg.accessToken) return { ok: false, detail: 'No access token: add one here or the System user token under Meta app' };
  try {
    const info = await graph<{ display_phone_number?: string; verified_name?: string }>(cfg, `/${cfg.phoneNumberId}?fields=display_phone_number,verified_name`);
    return { ok: true, detail: `${info.verified_name || 'Business'} · ${info.display_phone_number || ''}`.trim() };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

export async function sendWhatsAppText(toE164: string, text: string, preferredLine?: string | null): Promise<SendResult> {
  const r0 = await resolveLine(preferredLine);
  const cfg = r0?.cfg;
  if (!cfg) return { sent: false, reason: 'WhatsApp Cloud API not connected', fallbackUrl: waMeLink(toE164, text) };
  try {
    const r = await graph<{ messages: { id: string }[] }>(cfg, `/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', to: waNumber(toE164), type: 'text', text: { preview_url: true, body: text } }),
    });
    return { sent: true, externalId: r.messages[0].id, account: r0!.line };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: waMeLink(toE164, text), account: r0!.line };
  }
}

/** Approved template message (required outside the 24-hour customer-service window). */
export async function sendWhatsAppTemplate(toE164: string, templateName: string, language: string, params: string[], fallbackText: string, preferredLine?: string | null): Promise<SendResult> {
  const r0 = await resolveLine(preferredLine);
  const cfg = r0?.cfg;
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
    return { sent: true, externalId: r.messages[0].id, account: r0!.line };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: waMeLink(toE164, fallbackText), account: r0!.line };
  }
}

/** Upload a PDF and send it as a document message. */
export async function sendWhatsAppDocument(toE164: string, pdf: Buffer, filename: string, caption: string, fallbackText: string, preferredLine?: string | null): Promise<SendResult> {
  const r0 = await resolveLine(preferredLine);
  const cfg = r0?.cfg;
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
    return { sent: true, externalId: r.messages[0].id, account: r0!.line };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: waMeLink(toE164, fallbackText), account: r0!.line };
  }
}

/** Meta signs webhook bodies: X-Hub-Signature-256: sha256=<hmac(appSecret, rawBody)> */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header || !header.startsWith('sha256=') || !appSecret) return false;
  return safeEqual(header.slice(7), hmacSha256Hex(appSecret, rawBody));
}
