/**
 * Facebook Page (Messenger + Lead Ads) and Instagram direct messages, through the Graph API.
 * Both are sent from the Facebook Page: Instagram DMs use the Page linked to the Instagram
 * professional account. The Page token is the saved one, or is fetched once with the shared
 * Meta app's System-user token.
 */
import { getConnected, getCredentials, type MetaAppConfig } from './registry';

export const GRAPH = 'https://graph.facebook.com/v21.0';

export interface PageConfig {
  pageId: string;
  pageAccessToken?: string;
}
export interface InstagramConfig {
  igAccountId: string;
  username?: string;
}

export type SocialSendResult = { sent: true; externalId: string } | { sent: false; reason: string; fallbackUrl: string };

async function graphGet<T>(path: string, token: string, timeoutMs = 15_000): Promise<T> {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${GRAPH}${path}${sep}access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(timeoutMs) });
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(body?.error?.message || `Graph API error ${res.status}`);
  return body;
}

let pageTokenCache: { key: string; token: string; at: number } | null = null;

/** The Page access token: saved one first, else derived from the System-user token (cached for an hour). */
export async function pageToken(page: PageConfig): Promise<string> {
  if (page.pageAccessToken) return page.pageAccessToken;
  const app = await getCredentials<MetaAppConfig>('meta_app');
  const sys = app?.config.systemUserToken;
  if (!sys) throw new Error('No Page access token: add one, or the System user token under Meta app');
  const key = `${page.pageId}:${sys.slice(-8)}`;
  if (pageTokenCache?.key === key && Date.now() - pageTokenCache.at < 3_600_000) return pageTokenCache.token;
  const r = await graphGet<{ access_token?: string }>(`/${page.pageId}?fields=access_token`, sys);
  if (!r.access_token) throw new Error('The System user cannot access this Page: assign the Page to it in Business settings');
  pageTokenCache = { key, token: r.access_token, at: Date.now() };
  return r.access_token;
}

/** Page credentials whatever their status (webhooks must work before Verify is clicked). */
export async function pageConfig(): Promise<PageConfig | null> {
  return (await getCredentials<PageConfig>('meta_leads'))?.config ?? null;
}

export async function graphWithPage<T>(path: string, timeoutMs?: number): Promise<T> {
  const page = await pageConfig();
  if (!page?.pageId) throw new Error('Facebook Page not configured');
  return graphGet<T>(path, await pageToken(page), timeoutMs);
}

/** Name of a Messenger / Instagram sender, best effort. */
export async function senderProfile(channel: 'MESSENGER' | 'INSTAGRAM', id: string): Promise<{ name?: string; username?: string }> {
  try {
    if (channel === 'INSTAGRAM') {
      const p = await graphWithPage<{ name?: string; username?: string }>(`/${id}?fields=name,username`);
      return { name: p.name || (p.username ? `@${p.username}` : undefined), username: p.username };
    }
    const p = await graphWithPage<{ name?: string; first_name?: string; last_name?: string }>(`/${id}?fields=name,first_name,last_name`);
    return { name: p.name || [p.first_name, p.last_name].filter(Boolean).join(' ') || undefined };
  } catch {
    return {};
  }
}

const inboxUrl = (channel: 'MESSENGER' | 'INSTAGRAM') => `https://business.facebook.com/latest/inbox/${channel === 'INSTAGRAM' ? 'instagram' : 'messenger'}`;

/**
 * Reply to a Messenger or Instagram user (PSID / IGSID). Meta only accepts replies within
 * 24 hours of the customer's last message; outside it the API returns an error, which is
 * recorded on the message so staff can follow up on WhatsApp, email or phone.
 */
export async function sendSocialText(channel: 'MESSENGER' | 'INSTAGRAM', recipientId: string, text: string): Promise<SocialSendResult> {
  const fallbackUrl = inboxUrl(channel);
  const page = await getConnected<PageConfig>('meta_leads');
  if (!page) return { sent: false, reason: 'Facebook Page not connected', fallbackUrl };
  if (channel === 'INSTAGRAM' && !(await getConnected<InstagramConfig>('instagram'))) return { sent: false, reason: 'Instagram not connected', fallbackUrl };
  try {
    const token = await pageToken(page);
    const res = await fetch(`${GRAPH}/${page.pageId}/messages?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: recipientId }, messaging_type: 'RESPONSE', message: { text: text.slice(0, channel === 'INSTAGRAM' ? 1000 : 2000) } }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string } };
    if (!res.ok || !body.message_id) throw new Error(body.error?.message || `Send failed (${res.status})`);
    return { sent: true, externalId: body.message_id };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl };
  }
}

export async function sendSocialAttachment(
  channel: 'MESSENGER' | 'INSTAGRAM',
  recipientId: string,
  type: 'image' | 'video' | 'audio' | 'file',
  url: string,
): Promise<SocialSendResult> {
  const fallbackUrl = inboxUrl(channel);
  const page = await getConnected<PageConfig>('meta_leads');
  if (!page) return { sent: false, reason: 'Facebook Page not connected', fallbackUrl };
  if (channel === 'INSTAGRAM' && !(await getConnected<InstagramConfig>('instagram'))) return { sent: false, reason: 'Instagram not connected', fallbackUrl };
  try {
    const token = await pageToken(page);
    const res = await fetch(`${GRAPH}/${page.pageId}/messages?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: { id: recipientId },
        messaging_type: 'RESPONSE',
        message: { attachment: { type, payload: { url, is_reusable: true } } },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string } };
    if (!res.ok || !body.message_id) throw new Error(body.error?.message || `Send attachment failed (${res.status})`);
    return { sent: true, externalId: body.message_id };
  } catch (e) {
    return { sent: false, reason: (e as Error).message, fallbackUrl };
  }
}

export async function verifyMetaApp(): Promise<{ ok: boolean; detail: string }> {
  const c = await getCredentials<MetaAppConfig>('meta_app');
  if (!c) return { ok: false, detail: 'Credentials not saved' };
  const { appId, appSecret, systemUserToken } = c.config;
  if (!appSecret || !c.config.verifyToken) return { ok: false, detail: 'App secret and webhook verify token are required' };
  try {
    if (appId) {
      const app = await graphGet<{ name?: string }>(`/${appId}?fields=name`, `${appId}|${appSecret}`);
      if (!systemUserToken) return { ok: true, detail: `App “${app.name ?? appId}” OK (add the System user token to send messages)` };
    }
    if (systemUserToken) {
      const me = await graphGet<{ name?: string }>('/me?fields=name', systemUserToken);
      return { ok: true, detail: `System user “${me.name ?? 'OK'}” connected` };
    }
    return { ok: true, detail: 'Saved (add the App ID or System user token to test it)' };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

export async function verifyPage(): Promise<{ ok: boolean; detail: string }> {
  const page = await pageConfig();
  if (!page?.pageId) return { ok: false, detail: 'Facebook Page ID not saved' };
  try {
    const p = await graphGet<{ name?: string }>(`/${page.pageId}?fields=name`, await pageToken(page));
    return { ok: true, detail: `Page “${p.name ?? page.pageId}” connected` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

export async function verifyInstagram(): Promise<{ ok: boolean; detail: string }> {
  const ig = (await getCredentials<InstagramConfig>('instagram'))?.config;
  if (!ig?.igAccountId) return { ok: false, detail: 'Instagram account ID not saved' };
  try {
    const p = await graphWithPage<{ username?: string }>(`/${ig.igAccountId}?fields=username`);
    return { ok: true, detail: `Instagram @${p.username ?? ig.igAccountId} connected` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}
