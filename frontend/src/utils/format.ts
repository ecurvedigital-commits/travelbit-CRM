export const inr = (n?: number | null) =>
  n === null || n === undefined ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n);

export const inr2 = (n?: number | null) =>
  n === null || n === undefined ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(n);

/** ₹12.5 L / ₹2.3 Cr */
export function lakh(n?: number | null) {
  if (n === null || n === undefined) return '—';
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2).replace(/\.?0+$/, '')} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2).replace(/\.?0+$/, '')} L`;
  return inr(n);
}

export const date = (v?: string | Date | null) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const dateShort = (v?: string | Date | null) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—');
export const dateTime = (v?: string | Date | null) =>
  v ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
export const isoDate = (v?: string | Date | null) => (v ? new Date(v).toISOString().slice(0, 10) : '');
export const localDateTimeInput = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function ago(v?: string | Date | null) {
  if (!v) return '—';
  const s = (Date.now() - new Date(v).getTime()) / 1000;
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.round(f / 60)}m`;
    if (f < 86400) return `in ${Math.round(f / 3600)}h`;
    return `in ${Math.round(f / 86400)}d`;
  }
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return date(v);
}

export const humanize = (s?: string | null) => (s ? s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : '—');
export const telLink = (p?: string | null) => (p ? `tel:${p}` : undefined);
export const waLink = (p?: string | null, text?: string) => (p ? `https://wa.me/${p.replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}` : undefined);
export const isPlaceholderName = (name?: string | null) => {
  const n = (name || '').trim().toLowerCase();
  return !n || ['whatsapp contact', 'instagram contact', 'facebook contact', 'website visitor', 'unknown'].includes(n);
};

/** Shows the phone number instead of generic labels like "WhatsApp contact" when no real name exists. */
export function customerDisplayName(
  customer?: { name?: string | null; phone?: string | null; whatsapp?: string | null; email?: string | null } | null,
  fallback = 'Unknown',
) {
  if (!customer) return fallback;
  if (!isPlaceholderName(customer.name)) return customer.name!.trim();
  return customer.whatsapp || customer.phone || customer.email || customer.name?.trim() || fallback;
}

export const initials = (name?: string | null) => {
  const clean = (name || '').trim();
  if (!clean) return '?';
  if (/^\+?\d[\d\s-]{5,}$/.test(clean)) return '#';
  return clean
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
};

/** Fills {{customerName}} for a quick reply; other placeholders stay visible for the consultant to edit. */
/** Fills {{placeholders}} it has a value for; anything else is left for the user to fill in. */
export const renderVars = (body: string, vars: Record<string, string | null | undefined>) =>
  body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => (vars[k] ? String(vars[k]) : m));

/** Placeholders still in a message, e.g. ['travelDate']. */
export const unfilledVars = (text: string) => [...new Set([...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((x) => x[1]))];
