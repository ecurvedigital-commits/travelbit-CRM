import { afterEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ creds: {} as Record<string, { status: string; config: Record<string, string> }>, saved: [] as unknown[][] }));

vi.mock('../../src/integrations/registry', () => ({
  WHATSAPP_LINES: ['whatsapp', 'whatsapp2'],
  getCredentials: async (p: string) => store.creds[p] ?? null,
  saveCredentials: vi.fn(async (...args: unknown[]) => void store.saved.push(args)),
  setStatus: vi.fn(),
}));
vi.mock('../../src/integrations/whatsapp', () => ({ verifyWhatsApp: async () => ({ ok: true, detail: 'ok' }) }));

import { connectCoexistence, embeddedSignupConfig } from '../../src/integrations/coexistence';

const meta = { appId: '111', appSecret: 'main-secret', verifyToken: 'vt', systemUserToken: 'sys', embeddedSignupConfigId: 'c1', waSignupAppId: '222', waSignupAppSecret: 'signup-secret', waSignupConfigId: 'c2' };
const input = { code: 'code', redirectUri: 'https://crm.example/', wabaId: 'waba1', phoneNumberId: 'p2' };

function graph() {
  const calls: { url: URL; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (u: string, init?: RequestInit) => {
    const url = new URL(u);
    calls.push({ url, init });
    const body = url.pathname.endsWith('/oauth/access_token')
      ? { access_token: 'business-token' }
      : url.pathname.endsWith('/phone_numbers')
        ? { data: [{ id: 'p2', display_phone_number: '+91 2', is_on_biz_app: true }] }
        : { success: true };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  store.creds = {};
  store.saved = [];
});

describe('WhatsApp signup through a second app', () => {
  it('uses that app, keeps its business token and points its webhooks at the CRM', async () => {
    store.creds.meta_app = { status: 'CONNECTED', config: meta };
    const calls = graph();
    expect(await embeddedSignupConfig()).toEqual({ appId: '222', configId: 'c2' });
    await connectCoexistence('whatsapp', input);
    expect(calls[0].url.searchParams.get('client_id')).toBe('222');
    expect(calls[0].url.searchParams.get('client_secret')).toBe('signup-secret');
    const sub = calls.find((c) => c.url.pathname.endsWith('/subscribed_apps'))!;
    expect(JSON.parse(sub.init!.body as string)).toEqual({ override_callback_uri: 'https://crm.example/api/webhooks/meta', verify_token: 'vt' });
    expect(store.saved[0][1]).toMatchObject({ phoneNumberId: 'p2', accessToken: 'business-token' });
  });

  it('refuses a number that the other line already holds', async () => {
    store.creds.meta_app = { status: 'CONNECTED', config: meta };
    store.creds.whatsapp2 = { status: 'CONNECTED', config: { phoneNumberId: 'p2' } };
    graph();
    await expect(connectCoexistence('whatsapp', input)).rejects.toThrow(/already connected/);
    expect(store.saved).toHaveLength(0);
  });
});
