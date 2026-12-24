/**
 * The assistant acts through the CRM's own REST API, signed in as the staff member who is
 * chatting. Every lookup and change therefore runs the same route code as the UI does:
 * the same permission checks, record scoping (consultants see only their own), validation,
 * activity log, audit trail and automation events.
 *
 * Calls go to a loopback-only HTTP server wrapping the same Express app (opened lazily on a
 * random port). A per-process secret marks them so the per-IP rate limiter does not count
 * them against the user; they are still authenticated with the user's own access token.
 */
import crypto from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';

export const INTERNAL_HEADER = 'x-tb-internal';
export const INTERNAL_SECRET = crypto.randomBytes(24).toString('hex');

let app: http.RequestListener | null = null;
let base: Promise<string> | null = null;

export function registerInternalApp(listener: http.RequestListener) {
  app = listener;
}

export const isInternalRequest = (headers: http.IncomingHttpHeaders) => headers[INTERNAL_HEADER] === INTERNAL_SECRET;

function baseUrl(): Promise<string> {
  if (!app) return Promise.reject(new Error('Internal API is not initialised'));
  if (!base) {
    base = new Promise<string>((resolve, reject) => {
      const server = http.createServer(app!);
      server.once('error', (e) => {
        base = null;
        reject(e);
      });
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
      server.unref(); // never keeps the process (or a test run) alive
    });
  }
  return base;
}

export interface InternalResponse {
  ok: boolean;
  status: number;
  data: unknown;
}

/** `path` is relative to /api, e.g. `/enquiries?q=ravi`. */
export async function internalApi(authorization: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<InternalResponse> {
  if (!path.startsWith('/') || path.includes('..')) throw new Error('Invalid internal path');
  const res = await fetch(`${await baseUrl()}/api${path}`, {
    method,
    headers: {
      authorization,
      [INTERNAL_HEADER]: INTERNAL_SECRET,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body (e.g. a file) – keep the text */
  }
  return { ok: res.ok, status: res.status, data };
}
