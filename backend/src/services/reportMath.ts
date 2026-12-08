import { round2 } from '../lib/money';

export const pct = (part: number, whole: number) => (whole > 0 ? round2((part / whole) * 100) : 0);
export const costPer = (spend: number, count: number) => (count > 0 ? round2(spend / count) : null);

/** Minutes between created and first response, ignoring rows without a response. */
export function responseStats(rows: { createdAt: Date; firstResponseAt: Date | null }[], slaMinutes: number) {
  const mins = rows.filter((r) => r.firstResponseAt).map((r) => (r.firstResponseAt!.getTime() - r.createdAt.getTime()) / 60_000).filter((m) => m >= 0);
  const sorted = [...mins].sort((a, b) => a - b);
  const avg = mins.length ? round2(mins.reduce((s, m) => s + m, 0) / mins.length) : null;
  const median = sorted.length ? round2(sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
  const withinSla = mins.filter((m) => m <= slaMinutes).length;
  return {
    responded: mins.length,
    pending: rows.length - mins.length,
    avgMinutes: avg,
    medianMinutes: median,
    withinSla,
    slaPct: pct(withinSla, mins.length),
    buckets: {
      '≤15 min': mins.filter((m) => m <= 15).length,
      '15–60 min': mins.filter((m) => m > 15 && m <= 60).length,
      '1–4 h': mins.filter((m) => m > 60 && m <= 240).length,
      '4–24 h': mins.filter((m) => m > 240 && m <= 1440).length,
      '>24 h': mins.filter((m) => m > 1440).length,
    },
  };
}

/** Indian lakh/crore short format used on KPI cards. */
export function lakhs(n: number): string {
  if (Math.abs(n) >= 1e7) return `₹${round2(n / 1e7)} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${round2(n / 1e5)} L`;
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}

export function dateRange(from?: string, to?: string, defaultDays = 30) {
  const end = to ? new Date(new Date(to).setHours(23, 59, 59, 999)) : new Date(new Date().setHours(23, 59, 59, 999));
  const start = from ? new Date(new Date(from).setHours(0, 0, 0, 0)) : new Date(new Date(end.getTime() - (defaultDays - 1) * 86_400_000).setHours(0, 0, 0, 0));
  return { start, end };
}
