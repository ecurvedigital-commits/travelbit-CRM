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
  /** 'true' when the number also stays in the WhatsApp Business app (coexistence). */
  coexistence?: string;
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
    const info = await graph<{ display_phone_number?: string; verified_name?: string; status?: string; platform_type?: string; is_on_biz_app?: boolean }>(
      cfg,
      `/${cfg.phoneNumberId}?fields=display_phone_number,verified_name,status,platform_type,is_on_biz_app`,
    );
    const label = `${info.verified_name || 'Business'} · ${info.display_phone_number || ''}`.trim();
    // Meta's free test number (+1 555…) reports no Cloud API platform or status, yet sends and receives.
    if (/^\+?1[\s-]?555/.test(info.display_phone_number || '') && !info.is_on_biz_app) {
      return { ok: true, detail: `${label} · Meta test number: it can message only the numbers added under WhatsApp → API Setup → To` };
    }
    // Readable is not the same as usable: the number must be registered on the Cloud API.
    if (info.platform_type && info.platform_type !== 'CLOUD_API') {
      return {
        ok: false,
        detail: info.is_on_biz_app
          ? `${label} is in use in the WhatsApp Business app only (API ${String(info.status || 'not connected').toLowerCase()}). Use "Connect WhatsApp Business app" to add it to the CRM and keep it on the phone.`
          : `${label} is not registered on the WhatsApp Cloud API (${info.platform_type}).`,
      };
    }
    if (info.status && !['CONNECTED', 'FLAGGED'].includes(info.status)) {
      return { ok: false, detail: `${label}: Meta reports the number as ${info.status.toLowerCase()}, so messages cannot be sent or received yet.` };
    }
    return { ok: true, detail: `${label}${info.is_on_biz_app ? ' · also in the WhatsApp Business app' : ''}` };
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

/** Upload any image, video, audio or document and send it via WhatsApp Cloud API. */
export async function sendWhatsAppMedia(
  toE164: string,
  buffer: Buffer,
  mimeType: string,
  filename: string,
  caption: string,
  fallbackText: string,
  preferredLine?: string | null,
): Promise<SendResult> {
  const r0 = await resolveLine(preferredLine);
  const cfg = r0?.cfg;
  if (!cfg) return { sent: false, reason: 'WhatsApp Cloud API not connected', fallbackUrl: waMeLink(toE164, fallbackText) };
  try {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([buffer], { type: mimeType }), filename);
    const up = await fetch(`${GRAPH}/${cfg.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.accessToken}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const media = (await up.json()) as { id?: string; error?: { message: string } };
    if (!up.ok || !media.id) throw new Error(media.error?.message || 'Media upload failed');

    const kind = mimeType.startsWith('image/')
      ? 'image'
      : mimeType.startsWith('video/')
        ? 'video'
        : mimeType.startsWith('audio/')
          ? 'audio'
          : 'document';
    const payload: Record<string, unknown> = { id: media.id };
    if (kind === 'document') payload.filename = filename;
    if (kind !== 'audio' && caption) payload.caption = caption;

    const r = await graph<{ messages: { id: string }[] }>(cfg, `/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', to: waNumber(toE164), type: kind, [kind]: payload }),
    });
    return { sent: true, externalId: r.messages[0].id, account: r0!.line };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl: waMeLink(toE164, fallbackText), account: r0!.line };
  }
}

/** Upload a PDF and send it as a document message. */
export async function sendWhatsAppDocument(toE164: string, pdf: Buffer, filename: string, caption: string, fallbackText: string, preferredLine?: string | null): Promise<SendResult> {
  return sendWhatsAppMedia(toE164, pdf, 'application/pdf', filename, caption, fallbackText, preferredLine);
}

/** Download an inbound WhatsApp media asset using the line's access token. */
export async function fetchWhatsAppMedia(mediaId: string, preferredLine?: string | null): Promise<{ buffer: Buffer; mimeType: string }> {
  const r0 = await resolveLine(preferredLine);
  const cfg = r0?.cfg;
  if (!cfg) throw new Error('WhatsApp not connected');
  const meta = await graph<{ url?: string; mime_type?: string }>(cfg, `/${mediaId}`);
  if (!meta.url) throw new Error('Media URL not available');
  const res = await fetch(meta.url, { headers: { Authorization: `Bearer ${cfg.accessToken}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Media download failed (${res.status})`);
  return { buffer: Buffer.from(await res.arrayBuffer()), mimeType: meta.mime_type || res.headers.get('content-type') || 'application/octet-stream' };
}

/** Meta signs webhook bodies: X-Hub-Signature-256: sha256=<hmac(appSecret, rawBody)> */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header || !header.startsWith('sha256=') || !appSecret) return false;
  return safeEqual(header.slice(7), hmacSha256Hex(appSecret, rawBody));
}
