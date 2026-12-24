/**
 * Pure condition evaluation for AutomationRule.conditions plus office-hours / quiet-hours
 * date math. No database access, so every branch is unit-tested.
 *
 * Condition shapes (all may be combined; every key in an object must match = AND):
 *   { channel: 'WHATSAPP' | [...], source, destinationSlug, statusFrom, statusTo,
 *     minBudget, maxBudget, ratingRange: [min, max], insideOfficeHours: bool,
 *     hasPhone: bool, hasEmail: bool, leadTier, <anyFact>: value | [values] }
 *   { all: [cond, …] }   { any: [cond, …] }   { not: cond }
 *   { field: 'budget', op: 'gte', value: 50000 }   ops: eq neq in nin gt gte lt lte exists contains
 * A condition on a fact that is missing evaluates to false (conservative).
 */
import { IST, addDaysToKey, parseHHMM, zonedParts, zonedToUtc } from './time';

export type Facts = Record<string, unknown>;
export type Condition = Record<string, unknown>;

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const isNil = (v: unknown) => v === undefined || v === null || v === '';
const eqLoose = (a: unknown, b: unknown) => (typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b);
const inList = (fact: unknown, expected: unknown) => !isNil(fact) && asArray(expected).some((e) => eqLoose(fact, e));
const toNum = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

function predicate(p: { field?: unknown; op?: unknown; value?: unknown }, facts: Facts): boolean {
  const fact = facts[String(p.field)];
  const v = p.value;
  switch (p.op) {
    case 'eq':
      return !isNil(fact) && eqLoose(fact, v);
    case 'neq':
      return isNil(fact) || !eqLoose(fact, v);
    case 'in':
      return inList(fact, v);
    case 'nin':
      return !inList(fact, v);
    case 'gt':
      return toNum(fact) > toNum(v);
    case 'gte':
      return toNum(fact) >= toNum(v);
    case 'lt':
      return toNum(fact) < toNum(v);
    case 'lte':
      return toNum(fact) <= toNum(v);
    case 'exists':
      return v === false ? isNil(fact) : !isNil(fact);
    case 'contains':
      return typeof fact === 'string' && typeof v === 'string' && fact.toLowerCase().includes(v.toLowerCase());
    default:
      return false;
  }
}

export function evaluateConditions(cond: unknown, facts: Facts): boolean {
  if (cond === null || cond === undefined) return true;
  if (Array.isArray(cond)) return cond.every((c) => evaluateConditions(c, facts));
  if (typeof cond !== 'object') return false;
  const c = cond as Condition;
  if ('field' in c && 'op' in c) return predicate(c as { field: unknown; op: unknown; value?: unknown }, facts);
  for (const [key, expected] of Object.entries(c)) {
    if (expected === undefined) continue;
    let ok: boolean;
    switch (key) {
      case 'all':
        ok = asArray(expected).every((x) => evaluateConditions(x, facts));
        break;
      case 'any':
        ok = asArray(expected).some((x) => evaluateConditions(x, facts));
        break;
      case 'not':
        ok = !evaluateConditions(expected, facts);
        break;
      case 'minBudget':
        ok = toNum(facts.budget) >= toNum(expected);
        break;
      case 'maxBudget':
        ok = toNum(facts.budget) <= toNum(expected);
        break;
      case 'minAmount':
        ok = toNum(facts.amount) >= toNum(expected);
        break;
      case 'ratingRange': {
        const [lo, hi] = asArray(expected).map(toNum);
        const r = toNum(facts.rating);
        ok = r >= (Number.isNaN(lo) ? 1 : lo) && r <= (Number.isNaN(hi) ? 5 : hi);
        break;
      }
      default:
        ok = typeof expected === 'boolean' ? (facts[key] === undefined ? false : !!facts[key] === expected) : inList(facts[key], expected);
    }
    if (!ok) return false;
  }
  return true;
}

// ───────────────────────── Office hours / quiet hours ─────────────────────────

export interface OfficeHours {
  timezone?: string;
  days: number[]; // 0 = Sunday
  start: string; // HH:MM
  end: string;
  holidays?: string[]; // YYYY-MM-DD
}
export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

/** Whether minutes-of-day lies in [start, end); handles windows that cross midnight. */
export function inWindow(minutes: number, start: string, end: string): boolean {
  const s = parseHHMM(start);
  const e = parseHHMM(end);
  if (s === e) return false;
  return s < e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}

export const isHoliday = (dateKey: string, oh: OfficeHours) => (oh.holidays ?? []).includes(dateKey);

export function isInsideOfficeHours(at: Date, oh: OfficeHours): boolean {
  const tz = oh.timezone || IST;
  const p = zonedParts(at, tz);
  if (!oh.days.includes(p.weekday) || isHoliday(p.dateKey, oh)) return false;
  return inWindow(p.minutes, oh.start, oh.end);
}

/** The next moment the office opens (now, if it is open now). Searches up to 30 days ahead. */
export function nextOfficeOpen(at: Date, oh: OfficeHours): Date {
  if (isInsideOfficeHours(at, oh)) return at;
  const tz = oh.timezone || IST;
  const today = zonedParts(at, tz);
  for (let i = 0; i <= 30; i++) {
    const key = addDaysToKey(today.dateKey, i);
    const open = zonedToUtc(key, oh.start, tz);
    if (open <= at) continue;
    const wd = zonedParts(open, tz).weekday;
    if (oh.days.includes(wd) && !isHoliday(key, oh)) return open;
  }
  return new Date(at.getTime() + 86_400_000);
}

export function isQuietHours(at: Date, q: QuietHours, tz = IST): boolean {
  if (!q.enabled) return false;
  return inWindow(zonedParts(at, tz).minutes, q.start, q.end);
}

/**
 * When a non-urgent message due at `at` may go out: null when it can go now, otherwise the
 * end of the quiet window (rolling over midnight to the next day when needed).
 */
export function deferForQuietHours(at: Date, q: QuietHours, tz = IST): Date | null {
  if (!isQuietHours(at, q, tz)) return null;
  const p = zonedParts(at, tz);
  const end = parseHHMM(q.end);
  // quiet window crossing midnight: before `end` → today; after `start` → tomorrow
  const key = p.minutes < end ? p.dateKey : addDaysToKey(p.dateKey, 1);
  return zonedToUtc(key, q.end, tz);
}
