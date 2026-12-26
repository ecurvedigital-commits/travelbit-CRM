import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import {
  INTERNAL_HEADER,
  INTERNAL_SECRET,
  assertSafeInternalPath,
  internalApi,
  isInternalRequest,
  registerInternalApp,
} from '../../src/services/assistant/internalApi';

describe('internalApi (in-process zero-port dispatcher)', () => {
  beforeEach(() => {
    const app = express();
    app.use(express.json());
    app.get('/api/ping', (req, res) => {
      res.json({
        ok: true,
        auth: req.headers.authorization,
        internal: isInternalRequest(req.headers),
        ip: req.ip,
        q: req.query.q,
      });
    });
    app.post('/api/echo', (req, res) => {
      if (!req.headers.authorization?.startsWith('Bearer ')) {
        return res.status(401).json({ error: { message: 'Unauthorized' } });
      }
      res.status(201).json({ received: req.body });
    });
    app.get('/api/slow', () => {
      // intentionally never responds (tests timeout guard)
    });
    app.get('/api/boom', () => {
      throw new Error('sync boom');
    });
    registerInternalApp(app);
  });

  it('dispatches GET with headers, query, loopback IP, and timing-safe internal secret', async () => {
    const r = await internalApi('Bearer tok123', 'GET', '/ping?q=kedarnath');
    expect(r.ok).toBe(true);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, auth: 'Bearer tok123', internal: true, q: 'kedarnath' });
    expect(String((r.data as { ip: string }).ip)).toContain('127.0.0.1');
  });

  it('dispatches POST JSON bodies and preserves auth enforcement (401)', async () => {
    const ok = await internalApi('Bearer tok123', 'POST', '/echo', { name: 'Ravi', amount: 5000 });
    expect(ok.ok).toBe(true);
    expect(ok.status).toBe(201);
    expect(ok.data).toEqual({ received: { name: 'Ravi', amount: 5000 } });

    const unauth = await internalApi('', 'POST', '/echo', { name: 'NoAuth' });
    expect(unauth.ok).toBe(false);
    expect(unauth.status).toBe(401);
  });

  it('validates INTERNAL_HEADER strictly with timingSafeEqual', () => {
    expect(isInternalRequest({ [INTERNAL_HEADER]: INTERNAL_SECRET })).toBe(true);
    expect(isInternalRequest({ [INTERNAL_HEADER]: 'wrong' })).toBe(false);
    expect(isInternalRequest({ [INTERNAL_HEADER]: INTERNAL_SECRET.slice(0, -1) + (INTERNAL_SECRET.endsWith('a') ? 'b' : 'a') })).toBe(false);
    expect(isInternalRequest({})).toBe(false);
  });

  it('blocks path traversal, protocol-relative URLs, and CRLF injection', () => {
    expect(() => assertSafeInternalPath('/enquiries?q=1')).not.toThrow();
    expect(() => assertSafeInternalPath('../etc/passwd')).toThrow();
    expect(() => assertSafeInternalPath('/enquiries/../../settings')).toThrow();
    expect(() => assertSafeInternalPath('/enquiries/%2e%2e/secret')).toThrow();
    expect(() => assertSafeInternalPath('//evil.com/api')).toThrow();
    expect(() => assertSafeInternalPath('/ping\r\nX-Injected: 1')).toThrow();
  });

  it('rejects cleanly when a handler times out instead of hanging forever', async () => {
    await expect(internalApi('Bearer tok', 'GET', '/slow', undefined, 80)).rejects.toThrow(/timed out/);
  });

  it('captures Express error responses cleanly', async () => {
    const r = await internalApi('Bearer tok', 'GET', '/boom');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(500);
  });
});
