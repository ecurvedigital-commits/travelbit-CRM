import { describe, expect, it } from 'vitest';
import { resolveMonthWindow } from '../../src/services/automation/monthlyReport';

describe('resolveMonthWindow', () => {
  it('returns previous calendar month across year boundary (Jan -> Dec)', () => {
    // 2027-01-01 09:00 IST = 2027-01-01T03:30:00Z
    const w = resolveMonthWindow(new Date('2027-01-01T03:30:00Z'), 'Asia/Kolkata');
    expect(w.key).toBe('2026-12');
    expect(w.label).toBe('December 2026');
    expect(w.startKey).toBe('2026-12-01');
    expect(w.endKey).toBe('2026-12-31');
    // 2026-12-01 00:00 IST = 2026-11-30T18:30:00Z
    expect(w.from.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    // 2027-01-01 00:00 IST = 2026-12-31T18:30:00Z
    expect(w.to.toISOString()).toBe('2026-12-31T18:30:00.000Z');
  });

  it('handles leap-year February correctly', () => {
    const w = resolveMonthWindow(new Date('2028-03-01T03:30:00Z'), 'Asia/Kolkata');
    expect(w.key).toBe('2028-02');
    expect(w.label).toBe('February 2028');
    expect(w.startKey).toBe('2028-02-01');
    expect(w.endKey).toBe('2028-02-29');
  });

  it('respects explicit month override and IST boundary', () => {
    const w = resolveMonthWindow(new Date('2026-12-30T19:00:00Z'), 'Asia/Kolkata', '2026-11');
    expect(w.key).toBe('2026-11');
    expect(w.label).toBe('November 2026');
    expect(w.startKey).toBe('2026-11-01');
    expect(w.endKey).toBe('2026-11-30');
  });
});
