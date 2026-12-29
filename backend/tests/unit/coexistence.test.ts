import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/integrations/registry', () => ({
  getCredentials: async () => ({ config: { appId: '111', appSecret: 'top-secret' } }),
  saveCredentials: vi.fn(),
  setStatus: vi.fn(),
}));

import { connectCoexistence, MetaApiError } from '../../src/integrations/coexistence';

afterEach(() => vi.unstubAllGlobals());

describe('WhatsApp Business app connect: code exchange', () => {
  it('sends only client_id, client_secret and code, once, and keeps secrets out of the error', async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      new Response(JSON.stringify({ error: { message: 'Error validating verification code.', type: 'OAuthException', code: 100, error_subcode: 36008, fbtrace_id: 'trace1' } }), { status: 400 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const err = await connectCoexistence('whatsapp', { code: 'one-time-code' }).catch((e) => e);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toMatch(/\/oauth\/access_token$/);
    expect([...url.searchParams.keys()].sort()).toEqual(['client_id', 'client_secret', 'code']);

    expect(err).toBeInstanceOf(MetaApiError);
    expect(err.message).toBe('Error validating verification code.');
    expect(err.meta).toMatchObject({ path: '/oauth/access_token', status: 400, code: 100, subcode: 36008, fbtraceId: 'trace1' });
    expect(JSON.stringify(err.meta)).not.toMatch(/top-secret|one-time-code/);
  });

  it('repeats the redirect_uri the popup was opened with', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ error: { message: 'x' } }), { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);

    await connectCoexistence('whatsapp', { code: 'one-time-code', redirectUri: 'https://crm.example/' }).catch(() => {});

    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('redirect_uri')).toBe('https://crm.example/');
  });
});
