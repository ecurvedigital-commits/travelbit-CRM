/**
 * WhatsApp Business app "coexistence": a number keeps working in the WhatsApp Business app
 * on the phone (and its linked devices) AND is connected to the CRM through the Cloud API.
 *
 * Flow: Settings opens Meta's Embedded Signup popup (featureType whatsapp_business_app_onboarding).
 * The owner scans / approves on the phone, the popup returns a short-lived `code` and the WABA id,
 * and connectCoexistence() below:
 *   1. swaps the code for a business token (server to server),
 *   2. finds the onboarded phone number in that WABA,
 *   3. subscribes our app to the WABA's webhooks,
 *   4. saves the line (WhatsApp number 1 or 2) and verifies it,
 *   5. asks Meta to sync contacts and up to 6 months of chat history (must be within 24h).
 * The number is NOT registered: it is already registered by the Business app.
 */
import { getCredentials, saveCredentials, setStatus, type MetaAppConfig, type WhatsAppLine } from './registry';
import { verifyWhatsApp } from './whatsapp';
import { logger } from '../lib/logger';

const GRAPH = 'https://graph.facebook.com/v24.0';

/** An error answered by Meta, with what is needed to trace it. Never holds the code, the secret or a token. */
export class MetaApiError extends Error {
  constructor(
    message: string,
    public meta: { path: string; status: number; message?: string; type?: string; code?: number; subcode?: number; fbtraceId?: string },
  ) {
    super(message);
    this.name = 'MetaApiError';
  }
}

interface MetaErrorBody {
  message?: string;
  error_user_msg?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  fbtrace_id?: string;
}

async function call<T>(path: string, token: string | null, init?: RequestInit): Promise<T> {
  const res = await fetch(`${GRAPH}${path}`, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json', ...(init?.headers || {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: MetaErrorBody };
  if (!res.ok) {
    const e = body?.error;
    throw new MetaApiError(e?.error_user_msg || e?.message || `Meta API error ${res.status}`, {
      path: path.split('?')[0], // the query holds the app secret and the code
      status: res.status,
      message: e?.message,
      type: e?.type,
      code: e?.code,
      subcode: e?.error_subcode,
      fbtraceId: e?.fbtrace_id,
    });
  }
  return body;
}

/** What the Settings page needs to open the popup. */
export async function embeddedSignupConfig(): Promise<{ appId: string | null; configId: string | null }> {
  const app = await getCredentials<MetaAppConfig>('meta_app');
  return { appId: app?.config.appId || null, configId: app?.config.embeddedSignupConfigId || null };
}

interface PhoneRow {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  is_on_biz_app?: boolean;
  platform_type?: string;
}

export async function connectCoexistence(
  line: WhatsAppLine,
  input: { code: string; redirectUri?: string; wabaId?: string; phoneNumberId?: string },
): Promise<{ ok: boolean; detail: string; phoneNumberId?: string; displayNumber?: string; sync: Record<string, string> }> {
  const app = await getCredentials<MetaAppConfig>('meta_app');
  if (!app?.config.appId || !app.config.appSecret) throw new Error('Save the Meta app (App ID and App secret) first');

  // 1. code → business token (the code lives 5 minutes and works once, so this is never retried).
  //    redirect_uri must be the one the popup was opened with, or Meta answers 100 / 36008.
  const q = new URLSearchParams({ client_id: app.config.appId, client_secret: app.config.appSecret, code: input.code });
  if (input.redirectUri) q.set('redirect_uri', input.redirectUri);
  const { access_token: token } = await call<{ access_token: string }>(`/oauth/access_token?${q}`, null);
  if (!token) throw new Error('Meta did not return an access token');

  // The popup's message with the WhatsApp account can go missing; the token itself says which accounts were shared.
  let wabaId = input.wabaId;
  if (!wabaId) {
    const dbg = await call<{ data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] } }>(
      `/debug_token?${new URLSearchParams({ input_token: token, access_token: `${app.config.appId}|${app.config.appSecret}` })}`,
      null,
    );
    const scopes = dbg.data?.granular_scopes ?? [];
    wabaId = (scopes.find((g) => g.scope === 'whatsapp_business_management') ?? scopes.find((g) => g.scope === 'whatsapp_business_messaging'))?.target_ids?.[0];
    if (!wabaId)
      throw new Error(
        "Meta did not share a WhatsApp account. In the Facebook window choose your WhatsApp Business account and number; if it never asks, the Embedded Signup configuration's login variation must be 'WhatsApp Embedded Signup'.",
      );
  }

  // 2. the onboarded number
  const phones = await call<{ data: PhoneRow[] }>(
    `/${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,is_on_biz_app,platform_type`,
    token,
  );
  const phone =
    phones.data.find((p) => p.id === input.phoneNumberId) ?? phones.data.find((p) => p.is_on_biz_app) ?? (phones.data.length === 1 ? phones.data[0] : undefined);
  if (!phone) throw new Error('No WhatsApp Business app number was found in the connected account');

  // 3. webhooks for this WABA come to our app
  await call(`/${wabaId}/subscribed_apps`, token, { method: 'POST' });

  // 4. save + verify the line. The signup token may expire (e.g. 60 days); when the never-expiring
  //    System user token can reach this number, the line uses that one instead.
  const displayNumber = phone.display_phone_number?.replace(/[^\d+]/g, '') || undefined;
  const systemToken = app.config.systemUserToken;
  const systemWorks = systemToken ? await call(`/${phone.id}?fields=id`, systemToken).then(() => true, () => false) : false;
  await saveCredentials(
    line,
    {
      phoneNumberId: phone.id,
      businessAccountId: wabaId,
      ...(displayNumber ? { displayNumber } : {}),
      ...(systemWorks ? {} : { accessToken: token }),
      coexistence: 'true',
    },
    { remove: systemWorks ? ['accessToken'] : [] },
  );
  const verified = await verifyWhatsApp(line);
  await setStatus(line, verified.ok, verified.ok ? undefined : verified.detail);

  // 5. contacts + history (each can be requested only once per onboarding)
  const sync: Record<string, string> = {};
  for (const syncType of ['smb_app_state_sync', 'history'] as const) {
    try {
      const r = await call<{ request_id?: string }>(`/${phone.id}/smb_app_data`, token, {
        method: 'POST',
        body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: syncType }),
      });
      sync[syncType] = `requested${r.request_id ? ` (${r.request_id})` : ''}`;
    } catch (e) {
      sync[syncType] = `failed: ${(e as Error).message}`;
      logger.warn({ err: e, line, syncType }, 'coexistence sync request failed');
    }
  }

  const coexist = phone.is_on_biz_app ? 'works in the WhatsApp Business app and the CRM' : 'is connected';
  return {
    ok: verified.ok,
    detail: verified.ok
      ? `${phone.verified_name || 'Number'} ${phone.display_phone_number || ''} ${coexist}. Old chats will appear over the next minutes if the owner chose to share history.`
      : verified.detail,
    phoneNumberId: phone.id,
    displayNumber: phone.display_phone_number,
    sync,
  };
}
