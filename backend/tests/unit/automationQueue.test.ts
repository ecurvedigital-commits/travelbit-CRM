import { describe, it, expect } from 'vitest';
import { Prisma } from '@prisma/client';
import { backoffMs, isUniqueViolation, STALE_LOCK_MS } from '../../src/services/automation/queue';
import { aggregateStatus } from '../../src/services/automation/rulesEngine';
import { DeferError } from '../../src/services/automation/guardrails';
import { checklistFor, classifyTripReply } from '../../src/services/automation/workflows/operations';
import { mergeWithDefaults, SETTING_DEFAULTS } from '../../src/lib/settings';

describe('queue retry policy', () => {
  it('backs off 1m, 4m, 16m … capped at 6h', () => {
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(240_000);
    expect(backoffMs(3)).toBe(960_000);
    expect(backoffMs(20)).toBe(6 * 3_600_000);
    expect(backoffMs(0)).toBe(60_000);
  });
  it('a lock older than 10 minutes is considered stale', () => {
    expect(STALE_LOCK_MS).toBe(10 * 60_000);
  });
  it('recognises duplicate idempotency keys (P2002) only', () => {
    const dup = new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
    const other = new Prisma.PrismaClientKnownRequestError('other', { code: 'P2025', clientVersion: 'x' });
    expect(isUniqueViolation(dup)).toBe(true);
    expect(isUniqueViolation(other)).toBe(false);
    expect(isUniqueViolation(new Error('x'))).toBe(false);
  });
  it('DeferError carries when to retry and why', () => {
    const until = new Date('2026-12-25T03:00:00Z');
    const e = new DeferError(until, 'QUIET_HOURS');
    expect(e.until).toBe(until);
    expect(e.code).toBe('QUIET_HOURS');
  });
});

describe('run status aggregation (never SUCCESS unless every action happened)', () => {
  const o = (status: 'DONE' | 'SKIPPED' | 'DRY_RUN' | 'NOT_SENT') => ({ status, summary: '' });
  it('maps outcomes', () => {
    expect(aggregateStatus([])).toBe('SKIPPED');
    expect(aggregateStatus([o('DONE'), o('DONE')])).toBe('SUCCESS');
    expect(aggregateStatus([o('DONE'), o('NOT_SENT')])).toBe('PARTIAL');
    expect(aggregateStatus([o('NOT_SENT')])).toBe('FAILED');
    expect(aggregateStatus([o('SKIPPED')])).toBe('SKIPPED');
    expect(aggregateStatus([o('DONE'), o('DRY_RUN')])).toBe('DRY_RUN');
  });
});

describe('settings merge', () => {
  it('a partially saved nested group keeps defaults for missing keys; arrays are replaced', () => {
    const m = mergeWithDefaults(SETTING_DEFAULTS.automation, { officeHours: { start: '10:00' }, drip: { quoteFollowUpDays: [2] } });
    expect(m.officeHours.start).toBe('10:00');
    expect(m.officeHours.end).toBe('19:30');
    expect(m.drip.quoteFollowUpDays).toEqual([2]);
    expect(m.drip.coldLeadArchiveDays).toBe(30);
    expect(m.quietHours).toEqual(SETTING_DEFAULTS.automation.quietHours);
  });
});

describe('operations helpers', () => {
  it('Char Dham trips need registration, darshan and (when sold) helicopter; international needs flights, visa, insurance', () => {
    const cd = checklistFor({ title: 'Do Dham Yatra by helicopter', isInternational: false, soldTypes: ['HOTEL'], soldText: '5 nights deluxe' }).map((x) => x.type);
    expect(cd).toEqual(expect.arrayContaining(['TRANSPORT', 'PERMIT', 'DARSHAN_PASS', 'HELICOPTER']));
    expect(cd).not.toContain('HOTEL'); // already sold
    const intl = checklistFor({ title: 'Bali honeymoon', isInternational: true, soldTypes: [], soldText: '' }).map((x) => x.type);
    expect(intl).toEqual(expect.arrayContaining(['FLIGHT', 'OTHER', 'INSURANCE']));
    expect(intl).not.toContain('PERMIT');
  });
  it('classifies mid-trip replies (Hinglish)', () => {
    expect(classifyTripReply('haan sab theek hai 🙏')).toBe('positive');
    expect(classifyTripReply('AC nahi chal raha, bahut pareshani')).toBe('negative');
    expect(classifyTripReply('Driver late aaya')).toBe('negative');
    expect(classifyTripReply('kal ka plan kya hai?')).toBe('neutral');
    expect(classifyTripReply('koi problem nahi, sab mast')).toBe('positive');
    expect(classifyTripReply('hotel accha nahi hai')).toBe('negative');
  });
});
