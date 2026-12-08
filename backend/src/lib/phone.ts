/**
 * Normalise Indian-first phone input to E.164.
 *  "98765 43210"      → "+919876543210"
 *  "098765-43210"     → "+919876543210"
 *  "+91 98765 43210"  → "+919876543210"
 *  "919876543210"     → "+919876543210"
 *  "+66 81 234 5678"  → "+66812345678"
 * Returns null when the input cannot be a valid number.
 */
export function normalizePhone(input: unknown, defaultCountry = '91'): string | null {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  const hasPlus = raw.startsWith('+') || raw.startsWith('00');
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('00')) digits = digits.slice(2);

  if (hasPlus) {
    if (digits.length < 8 || digits.length > 15) return null;
    if (digits.startsWith('91') && !/^91[6-9]\d{9}$/.test(digits)) return null;
    return `+${digits}`;
  }
  if (defaultCountry === '91') {
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
    return null;
  }
  if (digits.length < 6 || digits.length > 14) return null;
  return `+${defaultCountry}${digits.replace(/^0+/, '')}`;
}

/** Digits only, without "+", for wa.me / WhatsApp Cloud API. */
export const waNumber = (e164: string) => e164.replace(/\D/g, '');

export function waMeLink(e164: string, text?: string): string {
  const base = `https://wa.me/${waNumber(e164)}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}
