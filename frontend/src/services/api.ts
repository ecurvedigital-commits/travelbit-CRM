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

/** Fetches a file the API makes on request (PDF, CSV, XLSX), with its name. */
export async function fetchFile(url: string): Promise<{ blob: Blob; name: string }> {
  const go = async (retry: boolean): Promise<{ blob: Blob; name: string }> => {
    const res = await fetch(`/api${url}`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}, credentials: 'include' });
    if (res.status === 401 && retry && (await refreshSession())) return go(false);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(res.status, err?.error?.message || 'Download failed');
    }
    const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') || '')?.[1] || '';
    return { blob: await res.blob(), name: decodeURIComponent(name) };
  };
  return go(true);
}

/** Downloads an export (CSV / XLSX). PDFs open in the file viewer: useFileViewer().open({ name, apiPath }). */
export async function downloadFile(url: string) {
  const { blob, name } = await fetchFile(url);
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name || 'download';
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

/** POSTs a form and reports how much has been sent (fetch cannot do that). */
export async function uploadWithProgress<T>(url: string, body: FormData, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<T> {
  const send = () =>
    new Promise<XMLHttpRequest>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `/api${url}`);
      x.withCredentials = true;
      if (accessToken) x.setRequestHeader('Authorization', `Bearer ${accessToken}`);
      x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      x.onload = () => resolve(x);
      x.onerror = () => reject(new ApiError(0, 'Upload failed. Check your internet connection and try again.'));
      x.onabort = () => reject(new ApiError(0, 'Upload cancelled'));
      signal.addEventListener('abort', () => x.abort(), { once: true });
      x.send(body);
    });
  let x = await send();
  if (x.status === 401) {
    if (await refreshSession()) x = await send();
    else onLogout?.();
  }
  let answer: { error?: { message?: string } } | null = null;
  try {
    answer = JSON.parse(x.responseText);
  } catch {
    /* a proxy answers in HTML */
  }
  if (x.status >= 200 && x.status < 300) return answer as T;
  throw new ApiError(x.status, answer?.error?.message ?? (x.status === 413 ? 'This file is too large for the server' : `Upload failed (${x.status})`));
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
