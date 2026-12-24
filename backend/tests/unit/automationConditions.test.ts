import { describe, it, expect } from 'vitest';
import { evaluateConditions, inWindow, isInsideOfficeHours, nextOfficeOpen, isQuietHours, deferForQuietHours } from '../../src/services/automation/conditions';
import { zonedParts, zonedToUtc, addDaysToKey, daysBetweenKeys } from '../../src/services/automation/time';

// IST = UTC+05:30. 2026-12-24 is a Thursday.
const ist = (date: string, hhmm: string) => zonedToUtc(date, hhmm);
const OH = { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5, 6], start: '09:30', end: '19:30', holidays: ['2026-12-25'] };
const QUIET = { enabled: true, start: '21:30', end: '08:30' };

describe('evaluateConditions', () => {
  const facts = { channel: 'WHATSAPP', source: 'WEBSITE', budget: 60000, rating: 4, insideOfficeHours: true, hasPhone: false, leadTier: 'HOT', destinationSlug: 'kedarnath' };

  it('empty / null conditions match', () => {
    expect(evaluateConditions({}, facts)).toBe(true);
    expect(evaluateConditions(null, facts)).toBe(true);
  });

  it('equality, lists and case-insensitive strings', () => {
    expect(evaluateConditions({ channel: 'whatsapp' }, facts)).toBe(true);
    expect(evaluateConditions({ channel: ['EMAIL', 'WHATSAPP'] }, facts)).toBe(true);
    expect(evaluateConditions({ channel: 'EMAIL' }, facts)).toBe(false);
    expect(evaluateConditions({ channel: 'WHATSAPP', source: 'META_ADS' }, facts)).toBe(false); // AND
  });

  it('booleans compare strictly and a missing fact is false', () => {
    expect(evaluateConditions({ insideOfficeHours: true }, facts)).toBe(true);
    expect(evaluateConditions({ hasPhone: false }, facts)).toBe(true);
    expect(evaluateConditions({ hasEmail: true }, facts)).toBe(false);
    expect(evaluateConditions({ hasEmail: false }, facts)).toBe(false);
    expect(evaluateConditions({ region: 'NORTH' }, facts)).toBe(false);
  });

  it('budget, amount and rating ranges', () => {
    expect(evaluateConditions({ minBudget: 50000 }, facts)).toBe(true);
    expect(evaluateConditions({ minBudget: 70000 }, facts)).toBe(false);
    expect(evaluateConditions({ maxBudget: 60000 }, facts)).toBe(true);
    expect(evaluateConditions({ minBudget: 1 }, { budget: null })).toBe(false);
    expect(evaluateConditions({ ratingRange: [4, 5] }, facts)).toBe(true);
    expect(evaluateConditions({ ratingRange: [1, 3] }, facts)).toBe(false);
    expect(evaluateConditions({ minAmount: 100 }, { amount: '250' })).toBe(true);
  });

  it('all / any / not combinators', () => {
    expect(evaluateConditions({ any: [{ channel: 'EMAIL' }, { leadTier: 'HOT' }] }, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ channel: 'WHATSAPP' }, { leadTier: 'COLD' }] }, facts)).toBe(false);
    expect(evaluateConditions({ not: { source: 'META_ADS' } }, facts)).toBe(true);
    expect(evaluateConditions([{ channel: 'WHATSAPP' }, { minBudget: 10 }], facts)).toBe(true);
  });

  it('field/op predicates', () => {
    expect(evaluateConditions({ field: 'budget', op: 'gte', value: 60000 }, facts)).toBe(true);
    expect(evaluateConditions({ field: 'budget', op: 'lt', value: 60000 }, facts)).toBe(false);
    expect(evaluateConditions({ field: 'destinationSlug', op: 'contains', value: 'KEDAR' }, facts)).toBe(true);
    expect(evaluateConditions({ field: 'source', op: 'nin', value: ['META_ADS'] }, facts)).toBe(true);
    expect(evaluateConditions({ field: 'region', op: 'exists' }, facts)).toBe(false);
    expect(evaluateConditions({ field: 'region', op: 'exists', value: false }, facts)).toBe(true);
    expect(evaluateConditions({ field: 'x', op: 'bogus', value: 1 }, facts)).toBe(false);
  });
});

describe('IST time math (independent of host timezone)', () => {
  it('zonedParts / zonedToUtc round-trip', () => {
    const d = ist('2026-12-24', '09:30');
    expect(d.toISOString()).toBe('2026-12-24T04:00:00.000Z');
    const p = zonedParts(d);
    expect(p.dateKey).toBe('2026-12-24');
    expect(p.minutes).toBe(9 * 60 + 30);
    expect(p.weekday).toBe(4);
  });
  it('date keys', () => {
    expect(addDaysToKey('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetweenKeys('2026-12-24', '2027-01-03')).toBe(10);
  });
});

describe('office hours', () => {
  it('inWindow handles midnight-crossing windows', () => {
    expect(inWindow(22 * 60, '21:30', '08:30')).toBe(true);
    expect(inWindow(7 * 60, '21:30', '08:30')).toBe(true);
    expect(inWindow(12 * 60, '21:30', '08:30')).toBe(false);
    expect(inWindow(10 * 60, '09:30', '19:30')).toBe(true);
    expect(inWindow(19 * 60 + 30, '09:30', '19:30')).toBe(false);
  });

  it('inside / outside / holiday / closed day', () => {
    expect(isInsideOfficeHours(ist('2026-12-24', '10:00'), OH)).toBe(true);
    expect(isInsideOfficeHours(ist('2026-12-24', '20:00'), OH)).toBe(false);
    expect(isInsideOfficeHours(ist('2026-12-25', '10:00'), OH)).toBe(false); // holiday
    expect(isInsideOfficeHours(ist('2026-12-27', '10:00'), OH)).toBe(false); // Sunday (not in days)
  });

  it('next opening skips holidays and closed days', () => {
    const at = ist('2026-12-24', '20:00'); // Thu evening; Fri 25 holiday → Sat 26 09:30
    expect(nextOfficeOpen(at, OH).toISOString()).toBe(ist('2026-12-26', '09:30').toISOString());
    const early = ist('2026-12-24', '07:00');
    expect(nextOfficeOpen(early, OH).toISOString()).toBe(ist('2026-12-24', '09:30').toISOString());
    const open = ist('2026-12-24', '11:00');
    expect(nextOfficeOpen(open, OH)).toBe(open);
  });
});

describe('quiet hours', () => {
  it('detects quiet time and defers to its end (rolling over midnight)', () => {
    expect(isQuietHours(ist('2026-12-24', '22:00'), QUIET)).toBe(true);
    expect(isQuietHours(ist('2026-12-24', '12:00'), QUIET)).toBe(false);
    expect(deferForQuietHours(ist('2026-12-24', '22:00'), QUIET)!.toISOString()).toBe(ist('2026-12-25', '08:30').toISOString());
    expect(deferForQuietHours(ist('2026-12-25', '02:00'), QUIET)!.toISOString()).toBe(ist('2026-12-25', '08:30').toISOString());
    expect(deferForQuietHours(ist('2026-12-24', '12:00'), QUIET)).toBeNull();
    expect(isQuietHours(ist('2026-12-24', '22:00'), { ...QUIET, enabled: false })).toBe(false);
  });
});
