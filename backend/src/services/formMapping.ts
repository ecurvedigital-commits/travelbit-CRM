/**
 * Website form → Enquiry mapping for travelbitholidays.co.
 *
 * Every website form posts its own field names. This module turns any of those
 * payloads into one normalised shape. It is pure (no DB) so every form payload
 * is unit-tested in tests/unit/formMapping.test.ts.
 */
import type { GroupSize, HotelCategory } from '@prisma/client';

export type FormKind = 'ENQUIRY' | 'SEARCH_INTENT' | 'NEWSLETTER' | 'WHATSAPP_CLICK';

export interface BuiltinForm {
  formKey: string;
  name: string;
  pageUrl: string;
  kind: FormKind;
  defaultDestination?: string; // destination slug
}

/** Registry of the forms that exist on the live website (see docs/WEBSITE_INTEGRATION.md). */
export const BUILTIN_FORMS: BuiltinForm[] = [
  { formKey: 'heroLeadForm', name: 'Home – Get a quote on WhatsApp', pageUrl: '/', kind: 'ENQUIRY' },
  { formKey: 'holidifyHeroSearchForm', name: 'Home – Hero package search', pageUrl: '/', kind: 'SEARCH_INTENT' },
  { formKey: 'landingBookingForm', name: 'Home – Quick Tour Inquiry', pageUrl: '/', kind: 'ENQUIRY' },
  { formKey: 'bookingPageForm', name: 'Booking page – Quick Tour Inquiry', pageUrl: '/booking.html', kind: 'ENQUIRY' },
  { formKey: 'planMyTripForm', name: 'Plan-My-Trip modal', pageUrl: '/', kind: 'ENQUIRY' },
  { formKey: 'welcomePopupForm', name: 'Welcome popup', pageUrl: '/', kind: 'ENQUIRY' },
  { formKey: 'contactPageForm', name: 'Contact page form', pageUrl: '/contact.html', kind: 'ENQUIRY' },
  { formKey: 'chardhamEnquiryForm', name: 'Char Dham enquiry (Web3Forms)', pageUrl: '/chardham/', kind: 'ENQUIRY', defaultDestination: 'char-dham' },
  { formKey: 'chardhamPopupForm', name: 'Char Dham popup', pageUrl: '/chardham/', kind: 'ENQUIRY', defaultDestination: 'char-dham' },
  { formKey: 'chardhamSearchForm', name: 'Char Dham yatra search', pageUrl: '/chardham/', kind: 'SEARCH_INTENT', defaultDestination: 'char-dham' },
  { formKey: 'uttarakhandQuoteForm', name: 'Uttarakhand – Get Instant Custom Quote', pageUrl: '/uttarakhand/', kind: 'ENQUIRY', defaultDestination: 'uttarakhand' },
  { formKey: 'uttarakhandSearchForm', name: 'Uttarakhand package search', pageUrl: '/uttarakhand/', kind: 'SEARCH_INTENT', defaultDestination: 'uttarakhand' },
  { formKey: 'kashmirQuoteForm', name: 'Kashmir custom quote modal', pageUrl: '/kashmir/', kind: 'ENQUIRY', defaultDestination: 'kashmir' },
  { formKey: 'kashmirSearchForm', name: 'Kashmir itinerary search', pageUrl: '/kashmir/', kind: 'SEARCH_INTENT', defaultDestination: 'kashmir' },
  { formKey: 'himachalQuoteForm', name: 'Himachal quote modal', pageUrl: '/himachal/', kind: 'ENQUIRY', defaultDestination: 'himachal' },
  { formKey: 'himachalEnquiryForm', name: 'Himachal enquiry form', pageUrl: '/himachal/', kind: 'ENQUIRY', defaultDestination: 'himachal' },
  { formKey: 'himachalSearchForm', name: 'Himachal package search', pageUrl: '/himachal/', kind: 'SEARCH_INTENT', defaultDestination: 'himachal' },
  { formKey: 'keralaSearchForm', name: 'Kerala package search', pageUrl: '/kerala/', kind: 'SEARCH_INTENT', defaultDestination: 'kerala' },
  { formKey: 'thailandQuickQuote', name: 'Thailand quick quote', pageUrl: '/thailand/', kind: 'ENQUIRY', defaultDestination: 'thailand' },
  { formKey: 'ayodhyaQuoteForm', name: 'Ayodhya – Get Quote', pageUrl: '/ayodhya/', kind: 'ENQUIRY', defaultDestination: 'ayodhya' },
  { formKey: 'toursPlanTripForm', name: 'Tours – Plan Trip', pageUrl: '/room.html', kind: 'ENQUIRY' },
  { formKey: 'servicesPlanTripForm', name: 'Services – Plan Trip', pageUrl: '/service.html', kind: 'ENQUIRY' },
  { formKey: 'newsletterForm', name: 'Newsletter signup', pageUrl: '*', kind: 'NEWSLETTER' },
  { formKey: 'whatsappClick', name: 'WhatsApp button click', pageUrl: '*', kind: 'WHATSAPP_CLICK' },
];

export const BUILTIN_FORM_MAP = new Map(BUILTIN_FORMS.map((f) => [f.formKey, f]));

/** Canonical field → accepted website field names (case-insensitive). */
const ALIASES: Record<string, string[]> = {
  name: ['name', 'fullname', 'full_name', 'your_name', 'customer_name', 'username'],
  phone: ['phone', 'mobile', 'whatsapp', 'phone_number', 'phonenumber', 'mobile_number', 'contact', 'tel', 'number'],
  email: ['email', 'email_address', 'mail'],
  package: ['package', 'packagename', 'package_name', 'topic', 'tour', 'subject', 'yatratype', 'yatra_type', 'interest'],
  destination: ['destination', 'where', 'whereto', 'where_to', 'region', 'place'],
  travelDate: ['travel_date', 'traveldate', 'dateoftravel', 'date_of_travel', 'date', 'departure_date', 'departuredate', 'month', 'when'],
  travellers: ['adults', 'travelers', 'travellers', 'person', 'persons', 'group', 'groupsize', 'group_size', 'pax', 'guests', 'travellertype', 'travelertype', 'traveller_type'],
  departureCity: ['departurecity', 'departure_city', 'from', 'from_city', 'city', 'departure'],
  message: ['message', 'requirement', 'requirements', 'special_requirements', 'specialrequirements', 'notes', 'comments', 'query'],
  duration: ['duration', 'days', 'nights'],
  season: ['season'],
  packageType: ['packagetype', 'package_type', 'hotel', 'hotelcategory', 'hotel_category', 'category'],
  children: ['children', 'kids', 'child'],
};

export interface NormalisedSubmission {
  kind: FormKind;
  formKey: string;
  formName: string;
  name?: string;
  phoneRaw?: string;
  email?: string;
  destinationSlug?: string;
  packageInterest?: string;
  travelDateText?: string;
  travelDate?: Date;
  travelMonth?: string;
  paxCount?: number;
  groupSize?: GroupSize;
  adults?: number;
  children?: number;
  seniors?: number;
  departureCity?: string;
  hotelCategory?: HotelCategory;
  packageTypePref?: string;
  specialRequirements?: string;
  durationText?: string;
  season?: string;
  extra: Record<string, string>;
}

const clean = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, 2000) : undefined;
};

/** Pick the first matching value for a canonical field. */
function pick(payload: Record<string, unknown>, canonical: string, fieldMap: Record<string, string>): string | undefined {
  // explicit per-form mapping from WebsiteForm.fieldMap (Settings → Website forms) wins
  for (const [websiteField, target] of Object.entries(fieldMap)) {
    if (target === canonical && payload[websiteField] !== undefined) {
      const v = clean(payload[websiteField]);
      if (v) return v;
    }
  }
  const lower = new Map(Object.entries(payload).map(([k, v]) => [k.toLowerCase(), v]));
  for (const alias of ALIASES[canonical] || []) {
    const v = clean(lower.get(alias));
    if (v) return v;
  }
  return undefined;
}

const PLACEHOLDER_PACKAGES = /^(help me choose|something else|select|choose|other|any|--.*|not sure)$/i;

const DESTINATION_KEYWORDS: [string, RegExp][] = [
  ['char-dham', /char\s?dham|chardham|do\s?dham|kedarnath|badrinath|gangotri|yamunotri|hemkund|vip yatra/i],
  ['kashmir', /kashmir|gulmarg|pahalgam|srinagar|sonamarg|gurez|dal lake|doodhpathri|shikara|houseboat|kgl/i],
  ['himachal', /himachal|shimla|manali|spiti|dharamshala|dalhousie|kasol|kheerganga|jibhi|jalori|lahaul/i],
  ['kerala', /kerala|munnar|alleppey|alappuzha|wayanad|thekkady|backwater/i],
  ['ayodhya', /ayodhya|ram mandir|ram lalla/i],
  ['thailand', /thailand|phuket|krabi|bangkok|pattaya|samui|chiang/i],
  ['uttarakhand', /uttarakhand|corbett|nainital|rishikesh|mussoorie|auli|chopta|tungnath|valley of flowers|haridwar|kausani|binsar|almora|kainchi|joshimath|devbhoomi/i],
];

export function detectDestination(...texts: (string | undefined)[]): string | undefined {
  const t = texts.filter(Boolean).join(' ');
  if (!t) return undefined;
  for (const [slug, re] of DESTINATION_KEYWORDS) if (re.test(t)) return slug;
  return undefined;
}

export function destinationFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const m = url.match(/\/(chardham|uttarakhand|kashmir|himachal|kerala|ayodhya|thailand)\b/i);
  if (!m) return undefined;
  return m[1].toLowerCase() === 'chardham' ? 'char-dham' : m[1].toLowerCase();
}

/** Turns the website's traveller choices into a bucket + head-count. */
export function parseTravellers(input?: string): { groupSize?: GroupSize; paxCount?: number; seniors?: number } {
  if (!input) return {};
  const t = input.toLowerCase();
  if (/senior/.test(t) && /group/.test(t)) return { groupSize: 'SENIOR_GROUP', paxCount: 6 };
  if (/senior/.test(t)) return { groupSize: 'FAMILY_WITH_SENIORS', seniors: 1 };
  if (/kid|child/.test(t)) return { groupSize: 'FAMILY_WITH_KIDS' };
  if (/friend/.test(t)) return { groupSize: 'FRIENDS_6_PLUS', paxCount: 6 };
  if (/solo|^1\b|1 person|single/.test(t)) return { groupSize: 'SOLO', paxCount: 1 };
  if (/couple|^2\b|2 adult|honeymoon/.test(t)) return { groupSize: 'COUPLE', paxCount: 2 };
  if (/9\s*\+|large|bus|tempo/.test(t)) return { groupSize: 'LARGE_9_PLUS', paxCount: 9 };
  if (/8\s*\+/.test(t)) return { groupSize: 'LARGE_9_PLUS', paxCount: 8 };
  if (/5\s*[-–]\s*8|innova|group/.test(t)) return { groupSize: 'GROUP_5_8', paxCount: 5 };
  if (/4\s*[-–]\s*6/.test(t)) return { groupSize: 'FAMILY_3_4', paxCount: 4 };
  if (/3\s*[-–]\s*4|family/.test(t)) return { groupSize: 'FAMILY_3_4', paxCount: 3 };
  const n = parseInt(t.match(/\d+/)?.[0] || '', 10);
  if (Number.isFinite(n) && n > 0 && n < 500) return { paxCount: n, groupSize: bucketForPax(n) };
  return {};
}

export function bucketForPax(n: number): GroupSize {
  if (n <= 1) return 'SOLO';
  if (n === 2) return 'COUPLE';
  if (n <= 4) return 'FAMILY_3_4';
  if (n <= 8) return 'GROUP_5_8';
  return 'LARGE_9_PLUS';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Best-effort parse of free-text travel dates. The original text is always kept.
 * "2026-05-15" → date; "15/06/2026" → date; "2026-05" → month; "May 2026" → month;
 * "15th June" → date in the next upcoming June.
 */
export function parseTravelDate(text?: string, now = new Date()): { travelDate?: Date; travelMonth?: string } {
  if (!text) return {};
  const t = text.trim().toLowerCase();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return withMonth(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return withMonth(new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])));
  m = t.match(/^(\d{4})-(\d{2})$/);
  if (m) return { travelMonth: `${m[1]}-${m[2]}` };

  const found = MONTHS.map((mo, i) => ({ i, pos: t.search(new RegExp(`\\b${mo}`)) })).filter((x) => x.pos >= 0);
  if (!found.length) return {};
  found.sort((a, b) => a.pos - b.pos);
  const monthIdx = found[0].i;
  const ambiguous = found.length > 1 || /\bor\b|\//.test(t);
  const yearMatch = t.match(/\b(20\d{2})\b/);
  const dayMatch = t.match(/\b(\d{1,2})(st|nd|rd|th)?\b(?!\d)/);
  let year = yearMatch ? +yearMatch[1] : now.getUTCFullYear();
  if (!yearMatch && monthIdx < now.getUTCMonth()) year += 1;
  const travelMonth = `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
  const day = dayMatch && (!yearMatch || dayMatch[1] !== yearMatch[1]) ? +dayMatch[1] : undefined;
  if (!ambiguous && day && day >= 1 && day <= 31) return { travelDate: new Date(Date.UTC(year, monthIdx, day)), travelMonth };
  return { travelMonth };
}

function withMonth(d: Date) {
  if (isNaN(d.getTime())) return {};
  return { travelDate: d, travelMonth: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}` };
}

export function parsePackageType(input?: string): { hotelCategory?: HotelCategory; packageTypePref?: string } {
  if (!input) return {};
  const t = input.toLowerCase();
  if (/vip/.test(t)) return { packageTypePref: 'VIP Darshan' };
  if (/5[\s-]?star/.test(t)) return { hotelCategory: 'LUXURY_5_STAR', packageTypePref: input };
  if (/luxury|4[\s-]?star/.test(t)) return { hotelCategory: 'LUXURY_4_STAR', packageTypePref: 'Luxury 4-Star' };
  if (/deluxe|3[\s-]?star/.test(t)) return { hotelCategory: 'DELUXE_3_STAR', packageTypePref: 'Deluxe 3-Star' };
  if (/standard/.test(t)) return { hotelCategory: 'STANDARD', packageTypePref: 'Standard' };
  if (/budget/.test(t)) return { hotelCategory: 'BUDGET', packageTypePref: 'Budget' };
  if (/swiss|camp/.test(t)) return { hotelCategory: 'SWISS_CAMP', packageTypePref: input };
  return { packageTypePref: input };
}

const KNOWN_META = new Set([
  'form_id', 'formid', 'page_url', 'referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'gclid', 'fbclid', 'consent', 'recaptcha_token', 'g-recaptcha-response', 'botcheck', '_hp', 'website_url', 'access_key',
  'redirect', 'from_name', 'click_id',
]);

export function normaliseSubmission(
  payload: Record<string, unknown>,
  opts: { formKey?: string; pageUrl?: string; fieldMap?: Record<string, string>; kind?: FormKind; formName?: string; defaultDestination?: string } = {},
): NormalisedSubmission {
  const formKey = opts.formKey || 'unknown';
  const builtin = BUILTIN_FORM_MAP.get(formKey);
  const fieldMap = opts.fieldMap || {};
  const get = (c: string) => pick(payload, c, fieldMap);

  const name = get('name');
  const phoneRaw = get('phone');
  const emailRaw = get('email');
  const email = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw.toLowerCase() : undefined;
  const pkgRaw = get('package');
  const packageInterest = pkgRaw && !PLACEHOLDER_PACKAGES.test(pkgRaw) ? pkgRaw : undefined;
  const destinationText = get('destination');
  const travelDateText = get('travelDate');
  const travellersText = get('travellers');
  const message = get('message');
  const packageTypeText = get('packageType');
  const season = get('season');
  const durationText = get('duration');
  const childrenText = get('children');

  let kind: FormKind = opts.kind || builtin?.kind || (phoneRaw || email ? 'ENQUIRY' : 'SEARCH_INTENT');
  // An "enquiry" form that arrives with no way to contact the visitor is only search intent.
  if (kind === 'ENQUIRY' && !phoneRaw && !email) kind = 'SEARCH_INTENT';

  const destinationSlug =
    detectDestination(packageInterest, destinationText) ||
    opts.defaultDestination ||
    builtin?.defaultDestination ||
    destinationFromUrl(opts.pageUrl) ||
    detectDestination(message);

  const trav = parseTravellers(travellersText);
  const dates = parseTravelDate(travelDateText);
  const pt = parsePackageType(packageTypeText);

  const reqParts: string[] = [];
  if (message) reqParts.push(message);
  if (pt.packageTypePref === 'VIP Darshan') reqParts.push('VIP Darshan requested');
  if (travellersText && !trav.paxCount && !trav.groupSize) reqParts.push(`Travellers: ${travellersText}`);

  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (KNOWN_META.has(k.toLowerCase())) continue;
    const s = clean(v);
    if (s) extra[k] = s.slice(0, 500);
  }
  const children = childrenText ? parseInt(childrenText, 10) : undefined;

  return {
    kind,
    formKey,
    formName: opts.formName || builtin?.name || formKey,
    name,
    phoneRaw,
    email,
    destinationSlug,
    packageInterest: packageInterest || (destinationText && !detectDestination(destinationText) ? destinationText : packageInterest),
    travelDateText,
    travelDate: dates.travelDate,
    travelMonth: dates.travelMonth,
    paxCount: trav.paxCount,
    groupSize: trav.groupSize,
    adults: trav.paxCount && trav.groupSize !== 'FAMILY_WITH_KIDS' ? trav.paxCount : undefined,
    children: Number.isFinite(children) ? children : undefined,
    seniors: trav.seniors,
    departureCity: get('departureCity'),
    hotelCategory: pt.hotelCategory,
    packageTypePref: pt.packageTypePref,
    specialRequirements: reqParts.length ? reqParts.join(' · ') : undefined,
    durationText,
    season,
    extra,
  };
}
