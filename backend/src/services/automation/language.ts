/**
 * Which language a customer writes in, so every automatic answer goes back in the same one.
 * Detection is local (script + common words); translating our own templates uses Gemini and
 * sends only the template with its {{placeholders}}, never customer data.
 */
import type { Channel } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { geminiJson } from './gemini';

export interface CustomerLanguage {
  code: string;
  /** How the language is named to the AI. */
  name: string;
  /** Letters it is written in; undefined for Latin letters. */
  script?: RegExp;
}

const DEVANAGARI = /[\u0900-\u097F]/g;
const LANGUAGES = {
  hinglish: { code: 'hinglish', name: 'Hinglish (Hindi in Latin letters mixed with English)' },
  english: { code: 'english', name: 'English' },
  hi: { code: 'hi', name: 'Hindi in Devanagari script', script: DEVANAGARI },
  mr: { code: 'mr', name: 'Marathi in Devanagari script', script: DEVANAGARI },
  bn: { code: 'bn', name: 'Bengali in Bengali script', script: /[\u0980-\u09FF]/g },
  as: { code: 'as', name: 'Assamese in Assamese script', script: /[\u0980-\u09FF]/g },
  pa: { code: 'pa', name: 'Punjabi in Gurmukhi script', script: /[\u0A00-\u0A7F]/g },
  gu: { code: 'gu', name: 'Gujarati in Gujarati script', script: /[\u0A80-\u0AFF]/g },
  or: { code: 'or', name: 'Odia in Odia script', script: /[\u0B00-\u0B7F]/g },
  ta: { code: 'ta', name: 'Tamil in Tamil script', script: /[\u0B80-\u0BFF]/g },
  te: { code: 'te', name: 'Telugu in Telugu script', script: /[\u0C00-\u0C7F]/g },
  kn: { code: 'kn', name: 'Kannada in Kannada script', script: /[\u0C80-\u0CFF]/g },
  ml: { code: 'ml', name: 'Malayalam in Malayalam script', script: /[\u0D00-\u0D7F]/g },
  ur: { code: 'ur', name: 'Urdu in Urdu script', script: /[\u0600-\u06FF]/g },
  'mr-latn': { code: 'mr-latn', name: 'Marathi written in Latin letters, as the customer does' },
  'bn-latn': { code: 'bn-latn', name: 'Bengali written in Latin letters, as the customer does' },
  'gu-latn': { code: 'gu-latn', name: 'Gujarati written in Latin letters, as the customer does' },
} satisfies Record<string, CustomerLanguage>;
type Code = keyof typeof LANGUAGES;

const words = (s: string) => new Set(s.split(' '));
const MARATHI = words('आहे आहेत आहोत मला आम्हाला आम्ही पाहिजे हवे हवी हवा हवं किती कधी तुम्ही नाही सांगा पाठवा करा माझे माझ्या आमच्या जायचे जायचं करायचे करायचं साठी आणि येथे मध्ये');
const HINDI = words('है हैं हूँ हूं मुझे हमें हम चाहिए कितना कितने कितनी का के की को में से नहीं और कब बताइए बताओ भेजिए भेजो जाना करना लिए');
/** Everyday words of each language in Latin letters; words that are also English are left out. */
const LATIN: Partial<Record<Code, Set<string>>> = {
  hinglish: words('hai hain hu hoon mujhe muje mujhko hume humko humein chahiye chaiye chahie kya kab kaise kitna kitne kitni karna karo kijiye bhejo bhejiye bhej batao bataiye bata nahi nahin haan aap aapka jana jaana liye mein ka ki ke ko aur wala wale raha rahe hum'),
  'mr-latn': words('aahe ahe aahet ahet mala amhala aamhala amhi aamhi pahije kiti kadhi jaycha jaychay jayche karaycha sathi sathee sanga pathva tumhi nahiye havay hava aani madhe'),
  'bn-latn': words('amar amader amra ami koto kobe lagbe jabo jete korte korbo bolun bolben pathan apnar apnara ache achhe jonno ekta hobe theke chai'),
  'gu-latn': words('chhe che mare amare amaru joie joiye joiae ketla ketlo ketli javu javanu kyare mate tame tamaru moklo mokalo nathi'),
};
const ENGLISH = words('the is are was i we you my our your and or to for of in on at with want need would like please can could tell share send give do does how what when which have has am this that it hi hello looking know details thanks');

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

/** Null when the text does not tell (an "ok", a date, a number). */
export function detectLanguage(raw: string): CustomerLanguage | null {
  const text = raw.replace(/https?:\/\/\S+|\S+@\S+/g, ' ');
  const latin = count(text, /[a-z]/gi);
  const best = (['hi', 'bn', 'pa', 'gu', 'or', 'ta', 'te', 'kn', 'ml', 'ur'] as const).map((code) => ({ code, n: count(text, LANGUAGES[code].script) })).sort((a, b) => b.n - a.n)[0];
  const list = text.toLowerCase().split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  const hits = (set: Set<string>) => list.filter((w) => set.has(w)).length;
  // names, places and signatures are often in English inside a regional-language mail
  if (best.n >= 2 && best.n >= latin * 0.2) {
    if (best.code === 'hi') return hits(MARATHI) > hits(HINDI) || (hits(HINDI) === 0 && /ळ|साठी|ायच[ेंाी]/.test(text)) ? LANGUAGES.mr : LANGUAGES.hi;
    if (best.code === 'bn' && /[ৰৱ]/.test(text)) return LANGUAGES.as;
    return LANGUAGES[best.code];
  }
  const english = hits(ENGLISH);
  const [code, n] = (Object.entries(LATIN) as [Code, Set<string>][]).map(([c, set]) => [c, hits(set)] as const).sort((a, b) => b[1] - a[1])[0];
  if (n >= (code === 'hinglish' ? 1 : 2) && n * 4 >= english) return LANGUAGES[code];
  return english >= 2 ? LANGUAGES.english : null;
}

/** A language typed by staff on the customer ("Marathi", "Bangla"). */
function namedLanguage(name?: string | null): CustomerLanguage | null {
  const n = name?.trim().toLowerCase() ?? '';
  const known: [RegExp, Code][] = [[/hinglish/, 'hinglish'], [/hindi/, 'hi'], [/marathi/, 'mr'], [/bengali|bangla/, 'bn'], [/assamese/, 'as'], [/punjabi/, 'pa'], [/gujarati/, 'gu'], [/odia|oriya/, 'or'], [/tamil/, 'ta'], [/telugu/, 'te'], [/kannada/, 'kn'], [/malayalam/, 'ml'], [/urdu/, 'ur'], [/english/, 'english']];
  const found = known.find(([re]) => re.test(n));
  return found ? LANGUAGES[found[1]] : null;
}

/**
 * The language of the customer's latest telling message on `preferredChannel` (so a customer
 * who writes on Instagram in Marathi and on Email in English gets matched per channel), then
 * any other inbound channel, then their enquiry form, then the one saved on the customer.
 */
export async function customerLanguage(customerId: string, preferredChannel?: Channel | null): Promise<CustomerLanguage | null> {
  const inbound = await prisma.message.findMany({
    where: { direction: 'INBOUND', conversation: { customerId } },
    orderBy: { createdAt: 'desc' },
    take: 16,
    select: { body: true, channel: true, meta: true },
  });
  const ordered = preferredChannel
    ? [...inbound.filter((m) => m.channel === preferredChannel), ...inbound.filter((m) => m.channel !== preferredChannel)]
    : inbound;
  for (const m of ordered) {
    if ((m.meta as { websiteLead?: string } | null)?.websiteLead) continue; // the website's own English mail
    const l = detectLanguage(m.body);
    if (l) return l;
  }
  const c = await prisma.customer.findUnique({ where: { id: customerId }, select: { language: true, enquiries: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { specialRequirements: true } } } });
  return detectLanguage(c?.enquiries[0]?.specialRequirements ?? '') ?? namedLanguage(c?.language);
}

/** Is this text really in the customer's letters? (Latin-letter languages cannot be told apart reliably, so they pass.) */
export function inScript(text: string, lang: CustomerLanguage | null): boolean {
  if (!lang?.script) return true;
  const own = count(text, lang.script);
  return own >= 5 && own >= count(text.replace(/https?:\/\/\S+|\{\{\s*\w+\s*\}\}/g, ' '), /[a-z]/gi) * 0.5;
}

// ───────────── our templates, translated once per language ─────────────

const translated = new Map<string, { body: string; subject: string }>();
/** Placeholders, links and numbers: all of them must survive a translation. */
const fixedParts = (s: string) => (s.match(/\{\{\s*\w+\s*\}\}|https?:\/\/[^\s)]+|\d+/g) ?? []).map((x) => x.replace(/\s/g, '')).sort().join('|');

/** Template text (still with its {{placeholders}}) in the customer's language; null when it must stay as it is. */
export async function translateTemplate(tpl: { body: string; subject: string }, lang: CustomerLanguage | null, opts?: { allowEnglish?: boolean }): Promise<{ body: string; subject: string } | null> {
  if (!lang || lang.code === 'hinglish' || (lang.code === 'english' && !opts?.allowEnglish)) return null;
  const key = JSON.stringify([lang.code, tpl.subject, tpl.body]);
  const known = translated.get(key);
  if (known) return known;
  const r = await geminiJson(
    z.object({ body: z.string().min(1).max(6000), subject: z.string().max(300) }),
    [
      `Translate this customer message of TravelBit Holidays, an Indian tour operator, into ${lang.name}. Write it the way a warm, polite travel consultant would, not word for word.`,
      'Use "Hello" or "Hi" for greetings (do NOT use "Namaste" or "Namaskar").',
      'Keep every {{placeholder}}, link, number (in 0-9 digits), emoji, line break and the company name exactly as they are. Add and leave out nothing.',
      'Return JSON {"subject":"","body":""}.',
      '',
      JSON.stringify(tpl),
    ].join('\n'),
    { task: 'translate', temperature: 0.2 },
  );
  if (!r.ok || !inScript(r.data.body, lang) || fixedParts(r.data.body) !== fixedParts(tpl.body) || fixedParts(r.data.subject) !== fixedParts(tpl.subject)) return null;
  if (translated.size > 500) translated.clear();
  translated.set(key, r.data);
  return r.data;
}

// ───────────── short answers that work without AI ─────────────

interface Ack {
  /** Asks for travel date, number of travellers and departure city. */
  ask: string;
  noted: string;
  later: (when: string) => string;
}
const ACK: Partial<Record<string, Ack>> = {
  hinglish: {
    ask: 'Aapke message ke liye shukriya! 🙏 Sahi package aur price batane ke liye kripya apni travel date, kitne log jayenge, aur kis city se departure hoga bata dijiye.',
    noted: 'Aapke message ke liye shukriya! 🙏 Humne note kar liya hai. Hamare travel expert aapko yahin jaldi reply karenge.',
    later: (w) => `Zaroor 🙏 Hum aapse ${w} ko contact karenge. Tab tak koi bhi sawal ho to yahin likh dijiye.`,
  },
  english: {
    ask: 'Thank you for your message! 🙏 To share the best package and price, please tell us your travel dates, number of travellers, and departure city.',
    noted: 'Thank you for your message! 🙏 We have noted it, and our travel expert will reply to you right here.',
    later: (w) => `Certainly 🙏 We will reach out to you at ${w}. Feel free to write here if you have any questions until then.`,
  },
  'mr-latn': {
    ask: 'Tumchya message baddal dhanyavad! 🙏 Yogya package ani kimmat sangnyasathi krupaya pravasachi tarikh, kiti jan yenar ahet ani konatya shaharatun nighnar te sanga.',
    noted: 'Tumchya message baddal dhanyavad! 🙏 Aamhi nond ghetli aahe. Aamche travel expert tumhala ithech uttar detil.',
    later: (w) => `Nakki 🙏 Aamhi tumchyashi ${w} la sampark karu. Toparyant kahi prashna aslyas ithech liha.`,
  },
  'bn-latn': {
    ask: 'Apnar message er jonno dhonyobad! 🙏 Sothik package ar dam janate please apnar bhromoner tarikh, kotojon jaben ar kon shohor theke rona deben janan.',
    noted: 'Apnar message er jonno dhonyobad! 🙏 Amra note kore rekhechi. Amader travel expert ekhanei uttor deben.',
    later: (w) => `Nishchoi 🙏 Amra ${w} te apnar sathe jogajog korbo. Tar age kono proshno thakle ekhanei likhun.`,
  },
  'gu-latn': {
    ask: 'Tamara message mate aabhar! 🙏 Sachi package ane kimmat janava mate krupaya musafri ni tarikh, ketla loko jasho ane kya shaher thi nikadsho te janavo.',
    noted: 'Tamara message mate aabhar! 🙏 Ame nondh kari lidhi chhe. Amara travel expert tamne ahin ja jawab aapse.',
    later: (w) => `Chokkas 🙏 Ame ${w} e tamaro sampark karishu. Tya sudhi koi prashna hoy to ahin lakho.`,
  },
  as: {
    ask: 'আপোনাৰ বাৰ্তাৰ বাবে ধন্যবাদ! 🙏 সঠিক পেকেজ আৰু দাম জনাবলৈ অনুগ্ৰহ কৰি ভ্ৰমণৰ তাৰিখ, যাত্ৰীৰ সংখ্যা আৰু কোন চহৰৰ পৰা যাত্ৰা কৰিব জনাওক।',
    noted: 'আপোনাৰ বাৰ্তাৰ বাবে ধন্যবাদ! 🙏 আমি এইটো টুকি ৰাখিছো। আমাৰ ট্ৰেভেল এক্সপাৰ্টে আপোনাক ইয়াতেই উত্তৰ দিব।',
    later: (w) => `নিশ্চয় 🙏 আমি ${w} ত আপোনাৰ সৈতে যোগাযোগ কৰিম। তেতিয়ালৈকে কিবা প্ৰশ্ন থাকিলে ইয়াতেই লিখক।`,
  },
  hi: {
    ask: 'आपके संदेश के लिए धन्यवाद! 🙏 आपको सही पैकेज और कीमत बताने के लिए कृपया यात्रा की तारीख, यात्रियों की संख्या और प्रस्थान शहर बता दीजिए।',
    noted: 'आपके संदेश के लिए धन्यवाद! 🙏 हमने इसे नोट कर लिया है। हमारे ट्रैवल एक्सपर्ट आपको यहीं जवाब देंगे।',
    later: (w) => `ज़रूर 🙏 हम आपसे इस समय संपर्क करेंगे: ${w}। तब तक कोई भी सवाल हो तो यहीं लिख दीजिए।`,
  },
  mr: {
    ask: 'तुमच्या संदेशाबद्दल धन्यवाद! 🙏 योग्य पॅकेज आणि किंमत सांगण्यासाठी कृपया प्रवासाची तारीख, प्रवाशांची संख्या आणि कोणत्या शहरातून निघणार ते सांगा.',
    noted: 'तुमच्या संदेशाबद्दल धन्यवाद! 🙏 आम्ही त्याची नोंद घेतली आहे. आमचे ट्रॅव्हल एक्सपर्ट तुम्हाला इथेच उत्तर देतील.',
    later: (w) => `नक्की 🙏 आम्ही तुमच्याशी या वेळी संपर्क करू: ${w}. तोपर्यंत काही प्रश्न असल्यास इथेच लिहा.`,
  },
  bn: {
    ask: 'আপনার বার্তার জন্য ধন্যবাদ! 🙏 সঠিক প্যাকেজ ও দাম জানাতে অনুগ্রহ করে ভ্রমণের তারিখ, কতজন যাবেন এবং কোন শহর থেকে রওনা দেবেন তা জানান।',
    noted: 'আপনার বার্তার জন্য ধন্যবাদ! 🙏 আমরা এটি নোট করেছি। আমাদের ট্রাভেল এক্সপার্ট আপনাকে এখানেই উত্তর দেবেন।',
    later: (w) => `নিশ্চয়ই 🙏 আমরা এই সময়ে আপনার সঙ্গে যোগাযোগ করব: ${w}। তার আগে কোনো প্রশ্ন থাকলে এখানেই লিখুন।`,
  },
  gu: {
    ask: 'તમારા સંદેશ માટે આભાર! 🙏 યોગ્ય પેકેજ અને કિંમત જણાવવા માટે કૃપા કરીને મુસાફરીની તારીખ, મુસાફરોની સંખ્યા અને કયા શહેરથી નીકળશો તે જણાવો.',
    noted: 'તમારા સંદેશ માટે આભાર! 🙏 અમે તેની નોંધ લીધી છે. અમારા ટ્રાવેલ એક્સપર્ટ તમને અહીં જ જવાબ આપશે.',
    later: (w) => `ચોક્કસ 🙏 અમે આ સમયે તમારો સંપર્ક કરીશું: ${w}. ત્યાં સુધી કોઈ પ્રશ્ન હોય તો અહીં જ લખો.`,
  },
  pa: {
    ask: 'ਤੁਹਾਡੇ ਸੁਨੇਹੇ ਲਈ ਧੰਨਵਾਦ! 🙏 ਸਹੀ ਪੈਕੇਜ ਅਤੇ ਕੀਮਤ ਦੱਸਣ ਲਈ ਕਿਰਪਾ ਕਰਕੇ ਯਾਤਰਾ ਦੀ ਤਾਰੀਖ, ਯਾਤਰੀਆਂ ਦੀ ਗਿਣਤੀ ਅਤੇ ਕਿਸ ਸ਼ਹਿਰ ਤੋਂ ਚੱਲੋਗੇ, ਇਹ ਦੱਸੋ।',
    noted: 'ਤੁਹਾਡੇ ਸੁਨੇਹੇ ਲਈ ਧੰਨਵਾਦ! 🙏 ਅਸੀਂ ਇਸਨੂੰ ਨੋਟ ਕਰ ਲਿਆ ਹੈ। ਸਾਡੇ ਟ੍ਰੈਵਲ ਐਕਸਪਰਟ ਤੁਹਾਨੂੰ ਇੱਥੇ ਹੀ ਜਵਾਬ ਦੇਣਗੇ।',
    later: (w) => `ਜ਼ਰੂਰ 🙏 ਅਸੀਂ ਇਸ ਸਮੇਂ ਤੁਹਾਡੇ ਨਾਲ ਸੰਪਰਕ ਕਰਾਂਗੇ: ${w}। ਉਦੋਂ ਤੱਕ ਕੋਈ ਸਵਾਲ ਹੋਵੇ ਤਾਂ ਇੱਥੇ ਹੀ ਲਿਖੋ।`,
  },
  ta: {
    ask: 'உங்கள் செய்திக்கு நன்றி! 🙏 சரியான பேக்கேஜ் மற்றும் விலையைச் சொல்ல, பயணத் தேதி, பயணிகளின் எண்ணிக்கை மற்றும் புறப்படும் நகரத்தைத் தெரிவிக்கவும்.',
    noted: 'உங்கள் செய்திக்கு நன்றி! 🙏 அதைக் குறித்துக்கொண்டோம். எங்கள் பயண நிபுணர் உங்களுக்கு இங்கேயே பதிலளிப்பார்.',
    later: (w) => `நிச்சயமாக 🙏 இந்த நேரத்தில் உங்களைத் தொடர்பு கொள்வோம்: ${w}. அதற்கு முன் கேள்வி இருந்தால் இங்கேயே எழுதுங்கள்.`,
  },
  te: {
    ask: 'మీ సందేశానికి ధన్యవాదాలు! 🙏 సరైన ప్యాకేజీ మరియు ధర చెప్పడానికి దయచేసి ప్రయాణ తేదీ, ప్రయాణికుల సంఖ్య మరియు ఏ నగరం నుండి బయలుదేరుతారో తెలియజేయండి.',
    noted: 'మీ సందేశానికి ధన్యవాదాలు! 🙏 మేము దీన్ని నోట్ చేసుకున్నాము. మా ట్రావెల్ ఎక్స్‌పర్ట్ మీకు ఇక్కడే సమాధానం ఇస్తారు.',
    later: (w) => `తప్పకుండా 🙏 ఈ సమయంలో మిమ్మల్ని సంప్రదిస్తాము: ${w}. అంతలోపు ఏదైనా ప్రశ్న ఉంటే ఇక్కడే రాయండి.`,
  },
  kn: {
    ask: 'ನಿಮ್ಮ ಸಂದೇಶಕ್ಕೆ ಧನ್ಯವಾದಗಳು! 🙏 ಸರಿಯಾದ ಪ್ಯಾಕೇಜ್ ಮತ್ತು ಬೆಲೆ ತಿಳಿಸಲು ದಯವಿಟ್ಟು ಪ್ರಯಾಣದ ದಿನಾಂಕ, ಪ್ರಯಾಣಿಕರ ಸಂಖ್ಯೆ ಮತ್ತು ಹೊರಡುವ ನಗರವನ್ನು ತಿಳಿಸಿ.',
    noted: 'ನಿಮ್ಮ ಸಂದೇಶಕ್ಕೆ ಧನ್ಯವಾದಗಳು! 🙏 ನಾವು ಅದನ್ನು ಗಮನಿಸಿದ್ದೇವೆ. ನಮ್ಮ ಟ್ರಾವೆಲ್ ಎಕ್ಸ್‌ಪರ್ಟ್ ನಿಮಗೆ ಇಲ್ಲಿಯೇ ಉತ್ತರಿಸುತ್ತಾರೆ.',
    later: (w) => `ಖಂಡಿತ 🙏 ಈ ಸಮಯದಲ್ಲಿ ನಿಮ್ಮನ್ನು ಸಂಪರ್ಕಿಸುತ್ತೇವೆ: ${w}. ಅಲ್ಲಿಯವರೆಗೆ ಯಾವುದೇ ಪ್ರಶ್ನೆ ಇದ್ದರೆ ಇಲ್ಲಿಯೇ ಬರೆಯಿರಿ.`,
  },
  ml: {
    ask: 'നിങ്ങളുടെ സന്ദേശത്തിന് നന്ദി! 🙏 ശരിയായ പാക്കേജും വിലയും അറിയിക്കാൻ യാത്രാ തീയതി, യാത്രക്കാരുടെ എണ്ണം, പുറപ്പെടുന്ന നഗരം എന്നിവ അറിയിക്കുക.',
    noted: 'നിങ്ങളുടെ സന്ദേശത്തിന് നന്ദി! 🙏 ഞങ്ങൾ അത് കുറിച്ചുവെച്ചിട്ടുണ്ട്. ഞങ്ങളുടെ ട്രാവൽ എക്സ്പെർട്ട് ഇവിടെത്തന്നെ മറുപടി നൽകും.',
    later: (w) => `തീർച്ചയായും 🙏 ഈ സമയത്ത് ഞങ്ങൾ നിങ്ങളെ ബന്ധപ്പെടും: ${w}. അതിനുമുമ്പ് എന്തെങ്കിലും ചോദ്യമുണ്ടെങ്കിൽ ഇവിടെ എഴുതുക.`,
  },
  or: {
    ask: 'ଆପଣଙ୍କ ବାର୍ତ୍ତା ପାଇଁ ଧନ୍ୟବାଦ! 🙏 ସଠିକ୍ ପ୍ୟାକେଜ୍ ଓ ମୂଲ୍ୟ ଜଣାଇବା ପାଇଁ ଦୟାକରି ଯାତ୍ରା ତାରିଖ, ଯାତ୍ରୀଙ୍କ ସଂଖ୍ୟା ଏବଂ କେଉଁ ସହରରୁ ବାହାରିବେ ତାହା ଜଣାନ୍ତୁ।',
    noted: 'ଆପଣଙ୍କ ବାର୍ତ୍ତା ପାଇଁ ଧନ୍ୟବାଦ! 🙏 ଆମେ ଏହାକୁ ନୋଟ୍ କରିଛୁ। ଆମର ଟ୍ରାଭେଲ୍ ଏକ୍ସପର୍ଟ ଆପଣଙ୍କୁ ଏଠାରେ ହିଁ ଉତ୍ତର ଦେବେ।',
    later: (w) => `ନିଶ୍ଚୟ 🙏 ଆମେ ଏହି ସମୟରେ ଆପଣଙ୍କ ସହ ଯୋଗାଯୋଗ କରିବୁ: ${w}। ସେପର୍ଯ୍ୟନ୍ତ କୌଣସି ପ୍ରଶ୍ନ ଥିଲେ ଏଠାରେ ଲେଖନ୍ତୁ।`,
  },
  ur: {
    ask: 'آپ کے پیغام کا شکریہ! 🙏 صحیح پیکیج اور قیمت بتانے کے لیے براہ کرم سفر کی تاریخ، مسافروں کی تعداد اور روانگی کا شہر بتا دیں۔',
    noted: 'آپ کے پیغام کا شکریہ! 🙏 ہم نے اسے نوٹ کر لیا ہے۔ ہمارے ٹریول ایکسپرٹ آپ کو یہیں جواب دیں گے۔',
    later: (w) => `ضرور 🙏 ہم اس وقت آپ سے رابطہ کریں گے: ${w}۔ تب تک کوئی سوال ہو تو یہیں لکھ دیں۔`,
  },
};
export const ackIn = (lang: CustomerLanguage | null): Ack | null => (lang && ACK[lang.code]) ?? null;

/** Travel words in regional scripts, for the lead filter when AI is not available. */
export const REGIONAL_TRAVEL =
  /यात्रा|टूर|पैकेज|पॅकेज|घूम|फिरा|प्रवास|सहल|होटल|हॉटेल|टिकट|तिकीट|बुकिंग|केदारनाथ|बद्रीनाथ|चारधाम|चार धाम|कश्मीर|काश्मीर|मनाली|शिमला|ट्रिप|दर्शन|ভ্রমণ|ট্যুর|টুর|প্যাকেজ|বেড়া|হোটেল|টিকিট|বুকিং|কেদারনাথ|কাশ্মীর|দার্জিলিং|যাত্রা|પ્રવાસ|ટૂર|ટુર|પેકેજ|યાત્રા|ફરવા|હોટેલ|હોટલ|ટિકિટ|બુકિંગ|કેદારનાથ|કાશ્મીર|ਯਾਤਰਾ|ਟੂਰ|ਪੈਕੇਜ|ਘੁੰਮ|ਹੋਟਲ|ਬੁਕਿੰਗ|சுற்றுலா|பயண|பேக்கேஜ்|ஹோட்டல்|டூர்|யாத்திரை|కేదార్|టూర్|ప్యాకేజీ|ప్రయాణ|యాత్ర|హోటల్|ಪ್ರವಾಸ|ಟೂರ್|ಪ್ಯಾಕೇಜ್|ಯಾತ್ರೆ|ಹೋಟೆಲ್|യാത്ര|ടൂർ|പാക്കേജ്|ഹോട്ടൽ|ଯାତ୍ରା|ଟୁର|ପ୍ୟାକେଜ|ହୋଟେଲ|سفر|ٹور|پیکیج|پیکج|ہوٹل/;
