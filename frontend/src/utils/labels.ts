export const ENQUIRY_STATUSES = [
  { key: 'NEW', label: 'New', color: 'bg-saffron-50 text-saffron-700' },
  { key: 'CONTACTED', label: 'Contacted', color: 'bg-sky-50 text-sky-700' },
  { key: 'REQUIREMENT_GATHERED', label: 'Requirement gathered', color: 'bg-indigo-50 text-indigo-700' },
  { key: 'QUOTE_SENT', label: 'Quote sent', color: 'bg-violet-50 text-violet-700' },
  { key: 'NEGOTIATION', label: 'Negotiation', color: 'bg-amber-50 text-amber-700' },
  { key: 'ADVANCE_PENDING', label: 'Advance pending', color: 'bg-orange-50 text-orange-700' },
  { key: 'BOOKED', label: 'Booked', color: 'bg-emerald-50 text-emerald-700' },
  { key: 'LOST', label: 'Lost', color: 'bg-red-50 text-red-700' },
  { key: 'NOT_INTERESTED', label: 'Not interested', color: 'bg-slate-100 text-slate-600' },
  { key: 'INVALID', label: 'Invalid', color: 'bg-slate-100 text-slate-500' },
] as const;
export const statusMeta = (k: string) => ENQUIRY_STATUSES.find((s) => s.key === k) ?? { key: k, label: k, color: 'bg-slate-100 text-slate-600' };

export const SOURCES: Record<string, string> = {
  WEBSITE_FORM: 'Website form',
  WHATSAPP: 'WhatsApp',
  WHATSAPP_CLICK: 'WhatsApp click',
  CALL: 'Call',
  MISSED_CALL: 'Missed call',
  GOOGLE_ADS: 'Google Ads',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  META_LEAD_AD: 'Meta lead ad',
  REFERRAL: 'Referral',
  WALK_IN: 'Walk-in',
  EMAIL: 'Email',
  PARTNER: 'Partner',
  OTHER: 'Other',
};

export const SOURCE_COLORS: Record<string, string> = {
  WEBSITE_FORM: '#08342C',
  WHATSAPP: '#25D366',
  WHATSAPP_CLICK: '#16A34A',
  CALL: '#FEA116',
  MISSED_CALL: '#FA8B00',
  GOOGLE_ADS: '#4285F4',
  INSTAGRAM: '#C13584',
  FACEBOOK: '#1877F2',
  META_LEAD_AD: '#5B6EE1',
  REFERRAL: '#7C3AED',
  WALK_IN: '#64748B',
  EMAIL: '#0EA5E9',
  PARTNER: '#B45309',
  OTHER: '#94A3B8',
};

export const LOST_REASONS = [
  ['PRICE_TOO_HIGH', 'Price too high'],
  ['BOOKED_ELSEWHERE', 'Booked elsewhere'],
  ['PLAN_POSTPONED', 'Plan postponed'],
  ['NOT_REACHABLE', 'Not reachable'],
  ['DARSHAN_UNAVAILABLE', 'Darshan / helicopter unavailable'],
  ['WEATHER_ROUTE_CLOSURE', 'Weather / route closure'],
  ['OTHER', 'Other'],
] as const;

export const GROUP_SIZES = [
  ['SOLO', 'Solo / 1 person'],
  ['COUPLE', '2 Adults (Couple)'],
  ['FAMILY_3_4', '3–4 (Family)'],
  ['GROUP_5_8', '5–8 (Group / Innova)'],
  ['LARGE_9_PLUS', '9+ (Tempo / Large group)'],
  ['FAMILY_WITH_SENIORS', 'Family with seniors'],
  ['FAMILY_WITH_KIDS', 'Family with kids'],
  ['FRIENDS_6_PLUS', 'Friends 6+'],
  ['SENIOR_GROUP', 'Senior citizens group'],
] as const;
export const groupLabel = (k?: string | null) => GROUP_SIZES.find(([g]) => g === k)?.[1] ?? '—';

export const HOTEL_CATEGORIES = [
  ['BUDGET', 'Budget'],
  ['STANDARD', 'Standard'],
  ['DELUXE_3_STAR', 'Deluxe 3-Star'],
  ['LUXURY_4_STAR', 'Luxury 4-Star'],
  ['LUXURY_5_STAR', 'Luxury 5-Star'],
  ['SWISS_CAMP', 'Swiss camps'],
  ['HOUSEBOAT', 'Houseboat'],
] as const;
export const hotelLabel = (k?: string | null) => HOTEL_CATEGORIES.find(([g]) => g === k)?.[1] ?? '—';

export const SERVICE_TYPES = [
  ['HOTEL', 'Hotel'],
  ['TRANSPORT', 'Transport'],
  ['DARSHAN_PASS', 'Darshan pass'],
  ['HELICOPTER', 'Helicopter'],
  ['GUIDE', 'Guide'],
  ['PERMIT', 'Permits'],
  ['MEALS', 'Meals'],
  ['ACTIVITY', 'Activity'],
  ['GONDOLA', 'Gondola'],
  ['HOUSEBOAT', 'Houseboat'],
  ['FLIGHT', 'Flight'],
  ['TRAIN', 'Train'],
  ['INSURANCE', 'Insurance'],
  ['OTHER', 'Other'],
] as const;
export const serviceLabel = (k: string) => SERVICE_TYPES.find(([s]) => s === k)?.[1] ?? k;

export const BOOKING_STATUS_COLORS: Record<string, string> = {
  CONFIRMED: 'bg-sky-50 text-sky-700',
  VOUCHERED: 'bg-violet-50 text-violet-700',
  ON_TRIP: 'bg-saffron-50 text-saffron-700',
  COMPLETED: 'bg-emerald-50 text-emerald-700',
  CANCELLED: 'bg-red-50 text-red-700',
  REFUNDED: 'bg-slate-100 text-slate-600',
};
export const PAYMENT_STATUS_COLORS: Record<string, string> = {
  UNPAID: 'bg-red-50 text-red-700',
  PARTIALLY_PAID: 'bg-amber-50 text-amber-700',
  FULLY_PAID: 'bg-emerald-50 text-emerald-700',
  REFUNDED: 'bg-slate-100 text-slate-600',
};
export const PAYMENT_MODES = [
  ['UPI', 'UPI'],
  ['BANK_TRANSFER', 'Bank transfer'],
  ['CARD', 'Card'],
  ['CASH', 'Cash'],
  ['PAYMENT_GATEWAY', 'Payment gateway'],
  ['CHEQUE', 'Cheque'],
] as const;
