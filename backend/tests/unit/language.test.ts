import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/integrations/registry', () => ({ getCredentials: async () => ({ config: { geminiApiKey: 'AIza-test' }, status: 'CONNECTED' }) }));
vi.mock('../../src/lib/settings', async (orig) => {
  const real = await orig<typeof import('../../src/lib/settings')>();
  return { ...real, getSetting: async (k: keyof typeof real.SETTING_DEFAULTS) => real.SETTING_DEFAULTS[k] };
});

import { __setGeminiTransport } from '../../src/services/automation/gemini';
import { ackIn, detectLanguage, inScript, translateTemplate } from '../../src/services/automation/language';
import { AUTOMATION_TEMPLATES } from '../../src/services/automation/templates';
import { builtinLeadFilter } from '../../src/integrations/leadVerifier';

const answer = (o: unknown) => __setGeminiTransport(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] } }] }), text: async () => '' }) as never);
afterEach(() => __setGeminiTransport(null));

describe('customer language', () => {
  it.each([
    ['आम्हाला चार जणांसाठी केदारनाथ पॅकेज पाहिजे, किंमत किती आहे?', 'mr'],
    ['हमें चार लोगों के लिए केदारनाथ का पैकेज चाहिए, कीमत कितनी है?', 'hi'],
    ['আমাদের চারজনের জন্য দার্জিলিং প্যাকেজ লাগবে, দাম কত?', 'bn'],
    ['અમારે ચાર લોકો માટે કાશ્મીર ટૂર જોઈએ છે', 'gu'],
    ['நான்கு பேருக்கு காஷ்மீர் பேக்கேஜ் வேண்டும்', 'ta'],
    ['Kashmir trip enquiry\n\nআমাদের চারজনের জন্য কাশ্মীর প্যাকেজ লাগবে\n\nRegards,\nSourav Banerjee\nSent from my iPhone', 'bn'],
    ['Amhala kedarnath package pahije, kiti kharch yeil?', 'mr-latn'],
    ['Amader 4 joner jonno Kashmir package lagbe, koto porbe?', 'bn-latn'],
    ['mujhe kedarnath ka package chahiye 4 log ke liye', 'hinglish'],
    ['Hi, we are 2 adults looking for a Bali package in March.', 'english'],
    ['Please send me the price and details for 4 people', 'english'],
  ])('%s → %s', (text, code) => expect(detectLanguage(text)?.code).toBe(code));

  it('a short answer does not decide the language', () => {
    for (const t of ['ok', '12 Jan', '4', '👍', 'https://example.com/hai']) expect(detectLanguage(t)).toBeNull();
  });

  it('has an answer without AI in the customer’s own script', () => {
    for (const t of ['किंमत किती आहे', 'কত দাম', 'કેટલા', 'ਕਿੰਨੇ', 'எவ்வளவு', 'ఎంత', 'ಎಷ್ಟು', 'എത്ര', 'କେତେ', 'कितना है', 'کتنا ہے']) {
      const l = detectLanguage(t);
      const a = ackIn(l)!;
      for (const s of [a.ask, a.noted, a.later('Sun, 27 Dec')]) expect(inScript(s, l)).toBe(true);
    }
  });

  it('regional-language enquiries pass the lead filter without AI', () => {
    const mail = (text: string) => builtinLeadFilter({ channel: 'EMAIL', email: 'a@example.com', subject: 'चौकशी', text }).valid;
    expect(mail('आम्हाला चार जणांसाठी केदारनाथ पॅकेज पाहिजे')).toBe(true);
    expect(mail('আমাদের দার্জিলিং ভ্রমণ করতে হবে')).toBe(true);
    expect(mail('तुमचे बिल भरले आहे')).toBe(false);
  });

  it('translates our templates, but refuses a translation that lost a placeholder or is not in the language', async () => {
    const mr = detectLanguage('आम्हाला पाहिजे');
    const tpl = { subject: 'Enquiry – {{companyName}}', body: 'Namaste {{customerName}}, enquiry mil gayi' };
    answer({ subject: 'चौकशी', body: 'नमस्कार {{customerName}}, तुमची चौकशी मिळाली' });
    expect(await translateTemplate(tpl, mr)).toBeNull();
    answer({ subject: 'Enquiry – {{companyName}}', body: 'Hello {{customerName}}, we got your enquiry' });
    expect(await translateTemplate(tpl, mr)).toBeNull();
    answer({ subject: 'चौकशी – {{companyName}}', body: 'नमस्कार {{customerName}}, तुमची चौकशी मिळाली' });
    expect((await translateTemplate(tpl, mr))?.body).toContain('तुमची चौकशी');
    expect(await translateTemplate(tpl, detectLanguage('mujhe chahiye'))).toBeNull();
  });

  it('every customer-facing template has an English (_en) variant with matching placeholders and no Namaste', () => {
    const vars = (s: string) => (s.match(/\{\{\s*\w+\s*\}\}/g) ?? []).map((x) => x.replace(/\s/g, '')).sort().join('|');
    const byKey = new Map(AUTOMATION_TEMPLATES.map((t) => [t.key, t]));
    const customerBase = AUTOMATION_TEMPLATES.filter((t) => !t.key.endsWith('_en') && t.key !== 'supplier_request');
    for (const t of customerBase) {
      expect(t.body, `${t.key} should not start with Namaste`).not.toMatch(/^Namaste\b/i);
      const en = byKey.get(`${t.key}_en`);
      expect(en, `missing ${t.key}_en`).toBeDefined();
      expect(en!.body, `${en!.key} should not start with Namaste`).not.toMatch(/^Namaste\b/i);
      expect(vars(en!.body), `body placeholder mismatch for ${en!.key}`).toBe(vars(t.body));
      expect(vars(en!.subject ?? ''), `subject placeholder mismatch for ${en!.key}`).toBe(vars(t.subject ?? ''));
    }
  });
});
