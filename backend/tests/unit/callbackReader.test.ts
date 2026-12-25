import { afterEach, describe, expect, it, vi } from 'vitest';

const claude = { answer: null as null | (() => unknown), bodies: [] as any[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('../../src/services/assistant/assistant', () => ({
  assistantConfig: async () => (claude.answer ? { ok: true, model: 'claude-opus-5-6', create: async (b: unknown) => (claude.bodies.push(b), claude.answer!()) } : { ok: false, reason: 'no key' }),
}));
vi.mock('../../src/services/automation/gemini', () => ({ geminiJson: async () => ({ ok: false, code: 'NOT_CONFIGURED', reason: 'no key' }) }));

import { readCallback, readCallbackByRules } from '../../src/services/automation/callbackReader';

const now = new Date('2026-12-25T09:00:00Z'); // 14:30 IST, Friday
const base = { now, customerName: 'Rohit Sharma', history: [] };
const says = (o: object, stop = 'end_turn') => () => ({ stop_reason: stop, content: [{ type: 'text', text: JSON.stringify({ contactBy: 'MESSAGE', date: null, time: null, message: '', ...o }) }] });
afterEach(() => {
  claude.answer = null;
  claude.bodies = [];
});

describe('rules without AI', () => {
  const at = (t: string) => readCallbackByRules(t, now)?.at.toISOString() ?? null;
  it.each([
    ['mujhe 2 din baad msg karna', '2026-12-27T05:30:00.000Z'],
    ['muze 2-3 din baad message karna', '2026-12-27T05:30:00.000Z'],
    ['do se teen din baad msg kijiye', '2026-12-27T05:30:00.000Z'],
    ['Please message me after 3 days', '2026-12-28T05:30:00.000Z'],
    ['1 week baad message karo', '2027-01-01T05:30:00.000Z'],
    ['kal msg karna', '2026-12-26T05:30:00.000Z'],
    ['2 ghante baad call karna', '2026-12-25T11:00:00.000Z'],
    ['मुझे 3 दिन बाद मैसेज करना', '2026-12-28T05:30:00.000Z'],
  ])('%s', (text, iso) => expect(at(text)).toBe(iso));
  it.each(['2 din baad jana hai', '3 din ka Kedarnath package chahiye', 'main 2 din baad bataunga', 'ok thanks', 'price bhejo'])('not a request: %s', (t) => expect(at(t)).toBeNull());
  it('tells a call from a message', () => {
    expect(readCallbackByRules('2 din baad call karna', now)?.contactBy).toBe('CALL');
    expect(readCallbackByRules('2 din baad msg karna', now)?.contactBy).toBe('MESSAGE');
  });
});

describe('Claude reads the message', () => {
  it('uses its date, time and text (India time) and redacts ID numbers', async () => {
    claude.answer = says({ action: 'SCHEDULE', date: '2026-12-28', time: '18:00', message: 'Namaste Rohit ji 🙏' });
    const d = await readCallback({ ...base, text: 'shaam ko 3 din baad msg karna, aadhaar 1234 5678 9012' });
    expect(d).toMatchObject({ action: 'SCHEDULE', via: 'Claude', contactBy: 'MESSAGE', message: 'Namaste Rohit ji 🙏' });
    expect(d.action === 'SCHEDULE' && d.at.toISOString()).toBe('2026-12-28T12:30:00.000Z');
    expect(JSON.stringify(claude.bodies[0])).not.toContain('1234 5678 9012');
    expect(claude.bodies[0].output_config.format.type).toBe('json_schema');
  });
  it('trusts "NONE", ignores past dates and unusable text', async () => {
    claude.answer = says({ action: 'NONE' });
    expect(await readCallback({ ...base, text: '2 din baad msg karna' })).toEqual({ action: 'NONE' });
    claude.answer = says({ action: 'SCHEDULE', date: '2026-12-20' });
    expect(await readCallback({ ...base, text: 'kal call' })).toEqual({ action: 'NONE' });
    claude.answer = says({ action: 'SCHEDULE', date: '2026-12-28', message: 'Hi {{name}}' });
    expect(await readCallback({ ...base, text: '3 din baad msg karna' })).toMatchObject({ message: null });
  });
  it('falls back to the rules when Claude refuses or fails, and skips the call for "ok"', async () => {
    claude.answer = says({}, 'refusal');
    expect(await readCallback({ ...base, text: '2 din baad msg karna' })).toMatchObject({ action: 'SCHEDULE', via: 'rules' });
    claude.bodies = [];
    expect(await readCallback({ ...base, text: 'okk' })).toEqual({ action: 'NONE' });
    expect(claude.bodies).toHaveLength(0);
  });
});
