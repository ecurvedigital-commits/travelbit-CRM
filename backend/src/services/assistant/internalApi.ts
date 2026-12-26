/**
 * The assistant acts through the CRM's own REST API, signed in as the staff member who is
 * chatting. Every lookup and change therefore runs the same route code as the UI does:
 * the same permission checks, record scoping (consultants see only their own), validation,
 * activity log, audit trail and automation events.
 *
 * Calls are dispatched directly IN-PROCESS to the Express app using Node's native
 * IncomingMessage / ServerResponse objects — NO secondary server.listen(), NO loopback TCP
 * port, and NO dependency on localhost self-fetch (which shared Node.js hosts such as
 * Hostinger / Passenger can intercept or hang indefinitely).
 * A per-process random secret header lets the per-IP rate limiter skip internal calls while
 * every request remains strictly authenticated with the caller's own Authorization token.
 */
import crypto from 'crypto';
import http from 'http';
import { Socket } from 'net';
import { PassThrough } from 'stream';

export const INTERNAL_HEADER = 'x-tb-internal';
export const INTERNAL_SECRET = crypto.randomBytes(24).toString('hex');

let app: http.RequestListener | null = null;

export function registerInternalApp(listener: http.RequestListener) {
  app = listener;
}

export const isInternalRequest = (headers: http.IncomingHttpHeaders) => {
  const val = headers[INTERNAL_HEADER];
  if (typeof val !== 'string' || val.length !== INTERNAL_SECRET.length) return false;
  return crypto.timingSafeEqual(Buffer.from(val), Buffer.from(INTERNAL_SECRET));
};

export interface InternalResponse {
  ok: boolean;
  status: number;
  data: unknown;
}

/** Rejects malformed paths, protocol-relative URLs, CRLF, and path traversal (raw or encoded). */
export function assertSafeInternalPath(path: string) {
  if (!path.startsWith('/') || path.startsWith('//') || /[\r\n\\]/.test(path)) {
    throw new Error('Invalid internal path');
  }
  const pathname = path.split(/[?#]/, 1)[0];
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new Error('Invalid internal path encoding');
  }
  const hasDotDot = (p: string) => p.split('/').some((seg) => seg === '..');
  if (hasDotDot(pathname) || hasDotDot(decoded) || /[\r\n\\]/.test(decoded)) {
    throw new Error('Invalid internal path');
  }
}

/** Lightweight dummy socket so Express, helmet, rate-limit, and pino-http see a valid loopback socket. */
function makeLoopbackSocket(): Socket {
  const stream = new PassThrough() as unknown as Socket;
  Object.defineProperties(stream, {
    remoteAddress: { value: '127.0.0.1', configurable: true },
    remoteFamily: { value: 'IPv4', configurable: true },
    remotePort: { value: 0, configurable: true },
    localAddress: { value: '127.0.0.1', configurable: true },
    localPort: { value: 0, configurable: true },
    encrypted: { value: false, configurable: true },
  });
  stream.setTimeout = () => stream;
  stream.setNoDelay = () => stream;
  stream.setKeepAlive = () => stream;
  stream.cork = () => {};
  stream.uncork = () => {};
  return stream;
}

/** `path` is relative to /api, e.g. `/enquiries?q=ravi`. */
export async function internalApi(
  authorization: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<InternalResponse> {
  if (!app) throw new Error('Internal API is not initialised');
  assertSafeInternalPath(path);

  const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
  const fullUrl = `/api${path}`;
  const limitMs = timeoutMs ?? (method === 'GET' ? 25_000 : 60_000);

  return new Promise<InternalResponse>((resolve, reject) => {
    let settled = false;
    const reqSocket = makeLoopbackSocket();
    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = fullUrl;
    req.httpVersion = '1.1';
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;

    const headers: Record<string, string> = {
      host: '127.0.0.1',
      authorization,
      accept: 'application/json',
      [INTERNAL_HEADER]: INTERNAL_SECRET,
    };
    if (payload) {
      headers['content-type'] = 'application/json; charset=utf-8';
      headers['content-length'] = String(payload.length);
    }
    req.headers = headers;
    req.rawHeaders = Object.entries(headers).flatMap(([k, v]) => [k, v]);
    // Feed request body immediately so body-parsers (express.json) consume it cleanly.
    if (payload) req.push(payload);
    req.push(null);
    req.complete = true;

    const res = new http.ServerResponse(req);
    const chunks: Buffer[] = [];

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const status = res.statusCode || 200;
      const text = Buffer.concat(chunks).toString('utf8');
      let data: unknown = text;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        /* non-JSON body (e.g. a file) – keep the text */
      }
      Object.defineProperties(res, {
        writableEnded: { value: true, configurable: true },
        writableFinished: { value: true, configurable: true },
      });
      res.emit('finish');
      setImmediate(() => {
        res.emit('close');
        reqSocket.destroy();
      });
      resolve({ ok: status >= 200 && status < 300, status, data });
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reqSocket.destroy();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const timer = setTimeout(() => {
      fail(new Error(`Internal API timed out after ${limitMs}ms (${method} ${fullUrl.split('?')[0]})`));
    }, limitMs);
    timer.unref?.();

    const toChunk = (chunk: unknown, encoding?: unknown): Buffer | null => {
      if (chunk === undefined || chunk === null || typeof chunk === 'function') return null;
      if (Buffer.isBuffer(chunk)) return chunk;
      return Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
    };

    // Capture response chunks in memory instead of writing HTTP wire bytes to a TCP socket.
    res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
      const buf = toChunk(chunk, encoding);
      if (buf && buf.length) chunks.push(buf);
      const callback = typeof encoding === 'function' ? encoding : typeof cb === 'function' ? cb : null;
      if (callback) (callback as () => void)();
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
      const buf = toChunk(chunk, encoding);
      if (buf && buf.length) chunks.push(buf);
      const callback = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : typeof cb === 'function' ? cb : null;
      finish();
      if (callback) (callback as () => void)();
      return res;
    }) as typeof res.end;

    res.on('error', fail);
    try {
      app!(req, res);
    } catch (err) {
      fail(err);
    }
  });
}
