import { Prisma } from '@prisma/client';

/** Round to 2 decimals using integer paise to avoid float drift. */
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const num = (v: Prisma.Decimal | number | string | null | undefined): number =>
  v === null || v === undefined ? 0 : typeof v === 'number' ? v : Number(v.toString());

export function inr(n: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n);
}

export function inr2(n: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(n);
}

/** Recursively convert Prisma Decimals to numbers for JSON responses. */
export function serialize<T>(data: T): T {
  // Walk the value ourselves: Decimal.toJSON() would otherwise turn money into strings before a replacer sees it.
  const walk = (v: unknown): unknown => {
    if (v === null || v === undefined) return v;
    if (Prisma.Decimal.isDecimal(v)) return Number((v as Prisma.Decimal).toString());
    if (v instanceof Date) return v;
    if (Array.isArray(v)) return v.map(walk);
    if (Buffer.isBuffer(v)) return v;
    if (typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return walk(data) as T;
}
