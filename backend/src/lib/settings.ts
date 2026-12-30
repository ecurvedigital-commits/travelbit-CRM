import { prisma } from './prisma';

/**
 * Business settings, editable from Settings in the CRM. Defaults reflect the
 * live TravelBit website; nothing here is hard-coded anywhere else.
 */
export const SETTING_DEFAULTS = {
  company: {
    name: 'TravelBit Holidays Pvt. Ltd.',
    shortName: 'TravelBit Holidays',
    website: 'https://travelbitholidays.co',
    gstin: '',
    pan: '',
    stateName: 'Delhi',
    stateCode: '07',
    address: '316, 3rd Floor, Vishwadeep Tower, District Centre, Janakpuri, New Delhi 110058',
    tollFree: '1800-8890-379',
    mobile: '+91 88517 70775',
    whatsapp: '+91 87507 64165',
    email: 'info@travelbitholidays.co.in',
    supportHours: 'Mon–Sun, 24/7',
    logoUrl: '/img/travelbit-logo.png',
    establishedYear: 2012,
    social: {
      facebook: 'https://www.facebook.com/travelbitholidays',
      instagram: 'https://www.instagram.com/travelbitholidays',
      twitter: 'https://x.com/TravelBitHolid2',
      linkedin: '',
      youtube: '',
    },
    bank: { accountName: '', accountNumber: '', ifsc: '', bankName: '', upiId: '' },
  },
  codes: {
    enquiryPrefix: 'TB-ENQ-',
    bookingPrefix: 'TB-BKG-',
    quotationPrefix: 'TB-QT-',
    receiptPrefix: 'TB-RCT-',
    invoicePrefix: 'TB',
  },
  tax: {
    gstPct: 5, // GST on tour packages (without ITC)
    tcsPct: 5, // TCS on overseas tour packages (configurable as rules change)
    tcsAppliesToInternational: true,
  },
  sales: {
    discountApprovalLimitPct: 10,
    enquiryMergeWindowDays: 15,
    assignmentMode: 'ROUND_ROBIN' as 'ROUND_ROBIN' | 'DESTINATION_SPECIALIST' | 'MANUAL',
    firstResponseSlaMinutes: 15, // website promise: "Reply in 15 mins"
    whatsappAlertToConsultant: true,
    whatsappClickStubMatchHours: 48,
  },
  quotation: {
    validityDays: 7,
    paymentTerms:
      '25% advance to confirm the booking. Balance 15 days before departure. For Char Dham / Kedarnath helicopter and VIP darshan passes, 100% of the pass cost is payable at the time of booking.',
    terms:
      'Prices are per the itinerary and hotel category mentioned. Rates are subject to availability at the time of confirmation. Darshan passes and helicopter tickets are subject to government / operator allotment. Route closures due to weather or landslides are beyond our control; additional costs, if any, are payable directly.',
    usps: [
      'VIP shrine passes',
      'Safety-first fleet with oxygen kits',
      'Handpicked 3-star / 4-star stays and Swiss camps',
      '24/7 live yatra concierge',
      'Verified houseboats and native guides',
      'Satvik, Jain and Indian food options',
      'Senior-citizen and wheelchair care',
      'Transparent pricing – no hidden charges',
    ],
  },
  cancellation: {
    policyText:
      'Cancellation charges are calculated on the total tour cost based on the number of days before departure. Non-refundable components (helicopter tickets, darshan passes, flights, train tickets) are charged at actuals.',
    slabs: [
      { minDaysBefore: 30, chargePct: 10 },
      { minDaysBefore: 15, chargePct: 25 },
      { minDaysBefore: 7, chargePct: 50 },
      { minDaysBefore: 0, chargePct: 100 },
    ],
  },
  /** Built-in automation engine (Settings → Automations). All times are IST. */
  automation: {
    enabled: true, // global kill switch
    dryRun: false, // log what would happen without sending any external message
    officeHours: { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5, 6, 0] as number[], start: '09:30', end: '19:30', holidays: [] as string[] },
    quietHours: { enabled: true, start: '21:30', end: '08:30' },
    rateLimits: { maxOutboundPerCustomerPerDay: 4, maxGlobalWhatsAppPerHour: 120 },
    welcome: { enabled: true, channels: ['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER'] as string[], language: 'hinglish' as 'hinglish' | 'english' },
    offHours: { enabled: true },
    drip: { quoteFollowUpDays: [1, 3, 7] as number[], lostFollowUpDays: 7, coldLeadArchiveDays: 30, untouchedEscalateHours: 24 },
    quoteExpiryReminderHours: 24,
    preTrip: { enabled: true, t7: true, t3: true, t1: true, midTripDay: 2 },
    payments: { reminderDaysBefore: [7, 3, 1] as number[], autoReceipt: true, autoInvoiceOnFullPayment: false, payableAlertDaysBefore: 2, autoRefundNotification: true },
    reviews: { googleReviewUrl: '', tripAdvisorUrl: '', referralEnabled: false, referralDelayDays: 10, referralCodePrefix: 'TBREF', referralOfferText: '' },
    wishes: { birthdayEnabled: false, anniversaryEnabled: false, yatraLaunchEnabled: false, yatraNoticeDays: 30, yatraOpenings: [] as { shrine: string; openingDate: string }[] },
    digest: { morningEnabled: true, morningTime: '09:00', eveningEnabled: true, eveningTime: '20:00', recipients: [] as string[], channels: ['EMAIL'] as ('EMAIL' | 'WHATSAPP')[] },
    leadReport: { enabled: true, time: '21:00', emails: [] as string[] },
    /** Monthly full CRM report emailed on the 1st of each month for the completed previous month. */
    monthlyReport: { enabled: true, time: '09:00', emails: ['info@travelbitholidays.co.in'] as string[] },
    /** Facebook Messenger: on by default so FB replies match WhatsApp/Instagram/Email; staff can pause in Automations settings. */
    messenger: { autoSend: true },
    autoReply: { enabled: true, useAi: true, maxPerConversationPerDay: 50, fallbackText: '' },
    ai: { autoExtract: true, autoScore: true, copilotEnabled: true, attachmentParseEnabled: true, defaultLanguage: 'hinglish' as 'hinglish' | 'english', model: 'gemini-3.5-flash-lite' },
  },
};

export type Settings = typeof SETTING_DEFAULTS;
export type SettingKey = keyof Settings;

const cache = new Map<string, { value: unknown; at: number }>();
const TTL = 30_000;

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Stored values over the defaults, one level deep: a nested group saved partially
 * (e.g. automation.officeHours without holidays) keeps the default for the missing keys.
 * Arrays and scalars are replaced as a whole.
 */
export function mergeWithDefaults<T extends object>(defaults: T, stored: unknown): T {
  const out: Record<string, unknown> = { ...(defaults as Record<string, unknown>) };
  if (!isPlainObject(stored)) return out as T;
  for (const [k, v] of Object.entries(stored)) {
    const d = out[k];
    out[k] = isPlainObject(d) && isPlainObject(v) ? { ...d, ...v } : v;
  }
  return out as T;
}

export async function getSetting<K extends SettingKey>(key: K): Promise<Settings[K]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value as Settings[K];
  const row = await prisma.setting.findUnique({ where: { key } });
  const value = mergeWithDefaults(SETTING_DEFAULTS[key], row?.value) as Settings[K];
  cache.set(key, { value, at: Date.now() });
  return value;
}

export async function setSetting<K extends SettingKey>(key: K, value: Partial<Settings[K]>): Promise<Settings[K]> {
  const current = await getSetting(key);
  const merged = mergeWithDefaults(current as object, value) as Settings[K];
  await prisma.setting.upsert({ where: { key }, create: { key, value: merged as object }, update: { value: merged as object } });
  cache.delete(key);
  return merged as Settings[K];
}

export async function getAllSettings(): Promise<Settings> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(SETTING_DEFAULTS) as SettingKey[]) out[k] = await getSetting(k);
  return out as Settings;
}

export const clearSettingsCache = () => cache.clear();
