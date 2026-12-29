/**
 * Fetch wrapper: access token kept in memory only (never localStorage);
 * on 401 it refreshes once via the httpOnly cookie and retries.
 */
let accessToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
let onLogout: (() => void) | null = null;

export const setAccessToken = (t: string | null) => {
  accessToken = t;
};
export const getAccessToken = () => accessToken;
export const setLogoutHandler = (fn: () => void) => {
  onLogout = fn;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export async function refreshSession(): Promise<string | null> {
  if (!refreshing) {
    refreshing = fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' })
      .then(async (r) => {
        if (!r.ok) return null;
        const body = await r.json();
        accessToken = body.accessToken;
        return body.accessToken as string;
      })
      .catch(() => null)
      .finally(() => {
        setTimeout(() => (refreshing = null), 0);
      });
  }
  return refreshing;
}

async function request<T>(method: string, url: string, body?: unknown, retry = true): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`/api${url}`, {
    method,
    credentials: 'include',
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  // Not for the calls that establish a session (a 401 there means wrong credentials / no session);
  // other /auth calls such as change-password must survive an expired access token.
  const sessionCall = ['/auth/login', '/auth/refresh', '/auth/logout'].includes(url);
  if (res.status === 401 && retry && !sessionCall) {
    const t = await refreshSession();
    if (t) return request<T>(method, url, body, false);
    onLogout?.();
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const details = err?.error?.details;
    let message = err?.error?.message || `Request failed (${res.status})`;
    const fieldErrors = details?.fieldErrors as Record<string, string[]> | undefined;
    if (fieldErrors && Object.keys(fieldErrors).length) message += ': ' + Object.entries(fieldErrors).map(([k, v]) => `${k} – ${v[0]}`).join('; ');
    throw new ApiError(res.status, message, details);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  /** A POST that is never sent twice, for bodies that work only once. Call refreshSession() first: a 401 is not retried. */
  postOnce: <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}, false),
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  put: <T>(url: string, body?: unknown) => request<T>('PUT', url, body ?? {}),
  patch: <T>(url: string, body?: unknown) => request<T>('PATCH', url, body ?? {}),
  del: <T>(url: string) => request<T>('DELETE', url),
};

/** Opens an authenticated file (PDF/CSV/XLSX) in a new tab or downloads it. */
export async function openFile(url: string, download = false) {
  const go = async (retry: boolean): Promise<void> => {
    const res = await fetch(`/api${url}`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}, credentials: 'include' });
    if (res.status === 401 && retry && (await refreshSession())) return go(false);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(res.status, err?.error?.message || 'Download failed');
    }
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') || '')?.[1] || 'download';
    if (download || !blob.type.includes('pdf')) {
      const a = document.createElement('a');
      a.href = href;
      a.download = decodeURIComponent(name);
      a.click();
    } else window.open(href, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  };
  return go(true);
}

export const qs = (params: Record<string, unknown>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
};
