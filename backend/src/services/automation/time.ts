/**
 * Timezone math for automations. Everything is stored in UTC; office hours, quiet hours,
 * trip days, birthdays and digests are evaluated in the business timezone (Asia/Kolkata)
 * with Intl.DateTimeFormat, never the host OS timezone.
 */
export const IST = 'Asia/Kolkata';

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday … 6 = Saturday
  minutes: number; // minutes since local midnight
  dateKey: string; // YYYY-MM-DD in the zone
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function zonedParts(date: Date, tz = IST): ZonedParts {
  const p = Object.fromEntries(fmt(tz).formatToParts(date).map((x) => [x.type, x.value]));
  const year = Number(p.year);
  const month = Number(p.month);
  const day = Number(p.day);
  const hour = Number(p.hour) % 24;
  const minute = Number(p.minute);
  return { year, month, day, hour, minute, weekday: WD[p.weekday] ?? 0, minutes: hour * 60 + minute, dateKey: `${p.year}-${p.month}-${p.day}` };
}

/** Minutes the zone is ahead of UTC at that instant (IST = 330). */
export function tzOffsetMinutes(date: Date, tz = IST): number {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, date.getUTCSeconds());
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

export function parseHHMM(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return 0;
  return Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2]));
}

/** The UTC instant of a wall-clock time (YYYY-MM-DD + HH:MM) in the zone. */
export function zonedToUtc(dateKey: string, hhmm: string, tz = IST): Date {
  const [y, mo, d] = dateKey.split('-').map(Number);
  const mins = parseHHMM(hhmm);
  const guess = Date.UTC(y, mo - 1, d, Math.floor(mins / 60), mins % 60);
  let t = guess - tzOffsetMinutes(new Date(guess), tz) * 60_000;
  // second pass corrects a DST boundary (no-op for IST)
  t = guess - tzOffsetMinutes(new Date(t), tz) * 60_000;
  return new Date(t);
}

export function addDaysToKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export const dateKey = (date: Date, tz = IST) => zonedParts(date, tz).dateKey;

/** First and last instant of the business day `now` falls on (the server's own clock may run in UTC). */
export function businessDay(now = new Date(), tz = IST): { start: Date; end: Date } {
  const key = dateKey(now, tz);
  return { start: zonedToUtc(key, '00:00', tz), end: new Date(zonedToUtc(addDaysToKey(key, 1), '00:00', tz).getTime() - 1) };
}

/** A @db.Date column (stored as UTC midnight) as YYYY-MM-DD. */
export const dbDateKey = (d: Date) => d.toISOString().slice(0, 10);

/** Days from `fromKey` to `toKey` (both YYYY-MM-DD). */
export function daysBetweenKeys(fromKey: string, toKey: string): number {
  const a = Date.parse(`${fromKey}T00:00:00Z`);
  const b = Date.parse(`${toKey}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** MM-DD of a @db.Date (birthday / anniversary). */
export const monthDay = (d: Date) => d.toISOString().slice(5, 10);

export function formatIST(date: Date, opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) {
  return date.toLocaleString('en-IN', { timeZone: IST, ...opts });
}
