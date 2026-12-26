/**
 * The assistant's tools. Each one maps to an existing CRM REST endpoint (see internalApi.ts),
 * so it can only see and do what the signed-in user could in the UI.
 *
 * - READ tools run straight away.
 * - WRITE tools never run inside the model loop: they become an AssistantAction the user
 *   confirms (or rejects) in the chat. Messages to customers are WRITE tools too.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { PermissionKey } from '../../config/permissions';

type Schema = Anthropic.Beta.BetaTool['input_schema'];
type Method = 'GET' | 'POST' | 'PATCH';

interface BaseTool {
  name: string;
  description: string;
  input_schema: Schema;
  /** the user needs ANY of these (empty = every assistant user) */
  perms: PermissionKey[];
  validate: z.ZodType<Record<string, unknown>>;
}
export interface ReadTool extends BaseTool {
  kind: 'read';
  request: (input: Record<string, any>) => { path: string };
  /** keeps only what the model needs: less to read means a faster answer */
  shape?: (data: any) => unknown;
}
export interface WriteTool extends BaseTool {
  kind: 'write';
  /** GET used before proposing, so a wrong id fails at once instead of at confirmation */
  precheck?: (input: Record<string, any>) => string | null;
  /** runs at once, without a Confirm card (owner's decision: messages never wait for approval) */
  direct?: boolean;
  request: (input: Record<string, any>) => { method: Method; path: string; body?: unknown };
}
export type CrmTool = ReadTool | WriteTool;

/* eslint-disable @typescript-eslint/no-explicit-any */
const obj = (properties: Record<string, unknown>, required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false }) as Schema;
const str = (description: string) => ({ type: 'string', description });
const int = (description: string) => ({ type: 'integer', description });
const bool = (description: string) => ({ type: 'boolean', description });
const enm = (values: readonly string[], description: string) => ({ type: 'string', enum: values, description });
const strArr = (description: string, values?: readonly string[]) => ({ type: 'array', items: values ? { type: 'string', enum: values } : { type: 'string' }, description });

const qs = (params: Record<string, unknown>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
};
const id = (v: unknown) => encodeURIComponent(String(v));
const pick = (input: Record<string, any>, keys: string[]) => Object.fromEntries(keys.filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== '').map((k) => [k, input[k]]));

export const ENQUIRY_STATUSES = ['NEW', 'CONTACTED', 'REQUIREMENT_GATHERED', 'QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING', 'BOOKED', 'LOST', 'NOT_INTERESTED', 'INVALID'] as const;
const LOST_REASONS = ['PRICE_TOO_HIGH', 'BOOKED_ELSEWHERE', 'PLAN_POSTPONED', 'NOT_REACHABLE', 'DARSHAN_UNAVAILABLE', 'WEATHER_ROUTE_CLOSURE', 'OTHER'] as const;
const SOURCES = ['WEBSITE_FORM', 'WHATSAPP', 'WHATSAPP_CLICK', 'CALL', 'MISSED_CALL', 'GOOGLE_ADS', 'INSTAGRAM', 'FACEBOOK', 'META_LEAD_AD', 'REFERRAL', 'WALK_IN', 'EMAIL', 'PARTNER', 'OTHER'] as const;
const HOTELS = ['BUDGET', 'STANDARD', 'DELUXE_3_STAR', 'LUXURY_4_STAR', 'LUXURY_5_STAR', 'SWISS_CAMP', 'HOUSEBOAT'] as const;
const FOLLOW_UP_TYPES = ['CALL', 'WHATSAPP', 'EMAIL', 'MEETING'] as const;
const CALL_OUTCOMES = ['CONNECTED', 'NO_ANSWER', 'BUSY', 'SWITCHED_OFF', 'WRONG_NUMBER', 'CALL_BACK'] as const;
const BOOKING_STATUSES = ['CONFIRMED', 'VOUCHERED', 'ON_TRIP', 'COMPLETED', 'CANCELLED', 'REFUNDED'] as const;
const PAYMENT_STATUSES = ['UNPAID', 'PARTIAL', 'PAID', 'REFUNDED'] as const;
const REPORTS = ['outstanding', 'collections', 'consultants', 'packages', 'lost-reasons', 'response-sla', 'campaigns', 'repeat-customers', 'char-dham-season'] as const;

const SUMMARY = str('One short sentence, in the user’s language, describing exactly what will happen – shown on the Confirm button card.');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'Use an ISO date / date-time');

/** One lead in a list. Tracking, form and AI-extract fields stay out; get_enquiry has the full record. */
const leadRow = (e: Record<string, any>) => ({
  ...pick(e, ['id', 'code', 'status', 'priority', 'leadTier', 'leadScore', 'source', 'packageInterest', 'travelDateText', 'travelMonth', 'paxCount', 'budget', 'createdAt', 'nextFollowUpAt', 'lastActivityAt', 'lostReason']),
  customer: e.customer ? pick(e.customer, ['id', 'name', 'phone', 'email', 'city']) : undefined,
  destination: e.destination?.name,
  package: e.package?.name,
  assignedTo: e.assignedTo?.name,
});

/** Times reach Claude already in IST, so it neither converts them nor gets them wrong. */
const istTime = (v: unknown) => {
  const d = new Date(String(v));
  return v && !Number.isNaN(d.getTime()) ? `${d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} IST` : undefined;
};
const cut = (v: unknown, max: number) => (typeof v === 'string' && v.length > max ? `${v.slice(0, max)}…` : v);

const followUpRow = (f: Record<string, any>) => {
  const c = f.customer ?? f.enquiry?.customer;
  return {
    ...pick(f, ['id', 'type', 'title', 'status', 'sendError']),
    due: istTime(f.dueAt),
    notes: cut(f.notes, 300),
    outcome: cut(f.outcome, 300),
    completed: istTime(f.completedAt),
    rescheduled: f.rescheduleCount || undefined,
    sendsAutomatically: f.autoSend || undefined,
    message: cut(f.message, 300),
    customer: c ? pick(c, ['id', 'name', 'phone']) : undefined,
    enquiry: f.enquiry ? pick(f.enquiry, ['id', 'code', 'status', 'packageInterest']) : undefined,
    booking: f.booking ? pick(f.booking, ['id', 'code', 'title']) : undefined,
    assignedTo: f.assignedTo?.name,
  };
};

const bookingRow = (b: Record<string, any>) => ({
  ...pick(b, ['id', 'code', 'title', 'status', 'paymentStatus', 'startDate', 'endDate', 'paxCount', 'totalAmount', 'paidAmount', 'balanceAmount', 'balanceDueDate', 'enquiryId']),
  customer: b.customer ? pick(b.customer, ['id', 'name', 'phone']) : undefined,
  consultant: b.consultant?.name,
  operations: b.opsUser?.name,
});

/** Itinerary, terms and cost breakdown stay out; get_quotation has them. */
const quotationRow = (q: Record<string, any>) => ({
  ...pick(q, ['id', 'code', 'version', 'title', 'status', 'approvalStatus', 'travelStart', 'travelEnd', 'adults', 'children', 'grandTotal', 'discountPct', 'validUntil', 'sentAt', 'viewedAt', 'viewCount', 'createdAt', 'enquiryId']),
  enquiry: q.enquiry?.code,
  customer: q.enquiry?.customer?.name,
  createdBy: q.createdBy?.name,
});

const messageRow = (m: Record<string, any>) => ({
  ...pick(m, ['direction', 'channel', 'status', 'subject', 'templateName', 'error']),
  at: istTime(m.createdAt),
  body: cut(m.body, 1500),
  attachment: m.mediaUrl ? true : undefined,
  sentBy: m.sentBy?.name,
});
const CONVERSATION_MESSAGES = 25;

export const TOOLS: CrmTool[] = [
  // ─────────────── read ───────────────
  {
    kind: 'read',
    name: 'search_crm',
    description: 'Quick search across enquiries, bookings and customers by name, phone (last digits are fine), enquiry/booking code or email. Start here when the user names a person or a code.',
    input_schema: obj({ query: str('At least 2 characters') }, ['query']),
    validate: z.object({ query: z.string().min(2).max(100) }),
    perms: [],
    request: (i) => ({ path: `/search${qs({ q: i.query })}` }),
  },
  {
    kind: 'read',
    name: 'list_enquiries',
    description: 'List enquiries (leads) with filters. Returns code, customer, status, priority, lead tier/score, destination/package, travel date, assigned consultant and next follow-up. Use for “my new leads”, “overdue follow-ups”, “leads for Kedarnath”, pipeline questions.',
    input_schema: obj({
      query: str('Free text: name, phone, code'),
      status: strArr('Only these statuses', ENQUIRY_STATUSES),
      followUp: enm(['today', 'overdue', 'none'], 'Next follow-up due today / overdue / not scheduled'),
      destinationId: str('Destination id from get_lookups'),
      assignedToId: str('Consultant user id from get_lookups'),
      travelMonth: str('YYYY-MM'),
      from: str('Created on/after, YYYY-MM-DD'),
      to: str('Created on/before, YYYY-MM-DD'),
      sort: enm(['createdAt', 'nextFollowUpAt', 'lastActivityAt', 'priority'], 'Sort field (default createdAt)'),
      dir: enm(['asc', 'desc'], 'Sort direction (default desc)'),
      page: int('Page, 1-based (25 per page)'),
    }),
    validate: z.object({
      query: z.string().max(100).optional(),
      status: z.array(z.enum(ENQUIRY_STATUSES)).optional(),
      followUp: z.enum(['today', 'overdue', 'none']).optional(),
      destinationId: z.string().optional(),
      assignedToId: z.string().optional(),
      travelMonth: z.string().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      sort: z.enum(['createdAt', 'nextFollowUpAt', 'lastActivityAt', 'priority']).optional(),
      dir: z.enum(['asc', 'desc']).optional(),
      page: z.number().int().min(1).max(200).optional(),
    }),
    perms: ['enquiry.read.all', 'enquiry.read.own'],
    request: (i) => ({ path: `/enquiries${qs({ q: i.query, status: i.status, followUp: i.followUp, destinationId: i.destinationId, assignedToId: i.assignedToId, travelMonth: i.travelMonth, from: i.from, to: i.to, sort: i.sort, dir: i.dir, page: i.page, pageSize: 25 })}` }),
    shape: (d) => (Array.isArray(d?.items) ? { ...d, items: d.items.map(leadRow) } : d),
  },
  {
    kind: 'read',
    name: 'get_enquiry',
    description: 'Full enquiry: requirement, customer, AI insight, quotations, follow-ups, bookings and the recent activity timeline.',
    input_schema: obj({ enquiryId: str('Enquiry id (not the code – use search_crm to find the id)') }, ['enquiryId']),
    validate: z.object({ enquiryId: z.string().min(1) }),
    perms: ['enquiry.read.all', 'enquiry.read.own'],
    request: (i) => ({ path: `/enquiries/${id(i.enquiryId)}` }),
  },
  {
    kind: 'read',
    name: 'get_customer_conversation',
    description: 'The latest messages exchanged with a customer across WhatsApp, email, Instagram, Messenger, calls and internal notes – use before drafting a reply.',
    input_schema: obj({ customerId: str('Customer id') }, ['customerId']),
    validate: z.object({ customerId: z.string().min(1) }),
    perms: ['inbox.use'],
    request: (i) => ({ path: `/inbox/customers/${id(i.customerId)}/thread` }),
    // the thread is oldest first: keep its end, which is what a reply has to answer
    shape: (d) =>
      Array.isArray(d?.messages)
        ? { customer: d.customer, serviceWindow: d.serviceWindow, olderMessagesNotShown: Math.max(0, d.messages.length - CONVERSATION_MESSAGES) || undefined, messages: d.messages.slice(-CONVERSATION_MESSAGES).map(messageRow) }
        : d,
  },
  {
    kind: 'read',
    name: 'list_customers',
    description: 'Search customers by name, phone or email.',
    input_schema: obj({ query: str('Name, phone or email'), page: int('Page, 1-based') }),
    validate: z.object({ query: z.string().max(100).optional(), page: z.number().int().min(1).max(200).optional() }),
    perms: ['customer.read'],
    request: (i) => ({ path: `/customers${qs({ q: i.query, page: i.page, pageSize: 25 })}` }),
  },
  {
    kind: 'read',
    name: 'get_customer',
    description: 'Customer profile with their enquiries, bookings, travellers and lifetime value.',
    input_schema: obj({ customerId: str('Customer id') }, ['customerId']),
    validate: z.object({ customerId: z.string().min(1) }),
    perms: ['customer.read'],
    request: (i) => ({ path: `/customers/${id(i.customerId)}` }),
  },
  {
    kind: 'read',
    name: 'list_bookings',
    description: 'List bookings (confirmed trips) with status, travel dates, total, paid and balance.',
    input_schema: obj({
      query: str('Name, phone or booking code'),
      status: strArr('Only these booking statuses', BOOKING_STATUSES),
      paymentStatus: strArr('Only these payment statuses', PAYMENT_STATUSES),
      outstanding: bool('Only bookings with a balance due'),
      from: str('Trip starts on/after, YYYY-MM-DD'),
      to: str('Trip starts on/before, YYYY-MM-DD'),
      page: int('Page, 1-based'),
    }),
    validate: z.object({
      query: z.string().max(100).optional(),
      status: z.array(z.enum(BOOKING_STATUSES)).optional(),
      paymentStatus: z.array(z.enum(PAYMENT_STATUSES)).optional(),
      outstanding: z.boolean().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      page: z.number().int().min(1).max(200).optional(),
    }),
    perms: ['booking.read'],
    request: (i) => ({ path: `/bookings${qs({ q: i.query, status: i.status, paymentStatus: i.paymentStatus, outstanding: i.outstanding ? 'true' : undefined, from: i.from, to: i.to, page: i.page, pageSize: 25 })}` }),
    shape: (d) => (Array.isArray(d?.items) ? { ...d, items: d.items.map(bookingRow) } : d),
  },
  {
    kind: 'read',
    name: 'get_booking',
    description: 'Full booking: services and suppliers, travellers, payments, refunds, vouchers and timeline.',
    input_schema: obj({ bookingId: str('Booking id') }, ['bookingId']),
    validate: z.object({ bookingId: z.string().min(1) }),
    perms: ['booking.read'],
    request: (i) => ({ path: `/bookings/${id(i.bookingId)}` }),
  },
  {
    kind: 'read',
    name: 'list_follow_ups',
    description: 'The user’s follow-ups (managers see the team’s): today, upcoming, overdue or completed.',
    input_schema: obj({ tab: enm(['today', 'upcoming', 'overdue', 'completed'], 'Which list (default today)'), mine: bool('Managers: only my own') }),
    validate: z.object({ tab: z.enum(['today', 'upcoming', 'overdue', 'completed']).optional(), mine: z.boolean().optional() }),
    perms: ['followup.manage'],
    request: (i) => ({ path: `/follow-ups${qs({ tab: i.tab ?? 'today', mine: i.mine ? 'true' : undefined })}` }),
    shape: (d) => (Array.isArray(d?.items) ? { ...d, items: d.items.map(followUpRow) } : d),
  },
  {
    kind: 'read',
    name: 'list_quotations',
    description: 'Quotations, optionally for one enquiry or with a status (DRAFT, SENT, VIEWED, ACCEPTED, REJECTED, EXPIRED).',
    input_schema: obj({ enquiryId: str('Enquiry id'), status: str('Quotation status') }),
    validate: z.object({ enquiryId: z.string().optional(), status: z.string().max(30).optional() }),
    perms: ['quotation.read'],
    request: (i) => ({ path: `/quotations${qs({ enquiryId: i.enquiryId, status: i.status })}` }),
    shape: (d) => (Array.isArray(d) ? d.map(quotationRow) : d),
  },
  {
    kind: 'read',
    name: 'get_quotation',
    description: 'One quotation with itinerary, line items, pricing, discount approval and send status.',
    input_schema: obj({ quotationId: str('Quotation id') }, ['quotationId']),
    validate: z.object({ quotationId: z.string().min(1) }),
    perms: ['quotation.read'],
    request: (i) => ({ path: `/quotations/${id(i.quotationId)}` }),
  },
  {
    kind: 'read',
    name: 'list_packages',
    description: 'Tour packages from the catalogue with starting prices, nights and destination.',
    input_schema: obj({ destinationId: str('Destination id from get_lookups') }),
    validate: z.object({ destinationId: z.string().optional() }),
    perms: ['package.read', 'quotation.read'],
    request: (i) => ({ path: `/catalogue/packages${qs({ active: 'true', destinationId: i.destinationId })}` }),
  },
  {
    kind: 'read',
    name: 'get_lookups',
    description: 'Reference data: destinations (ids), staff users (ids, roles – for assigning), categories and settings needed to fill other tools.',
    input_schema: obj({}),
    validate: z.object({}),
    perms: [],
    request: () => ({ path: '/catalogue/lookups' }),
  },
  {
    kind: 'read',
    name: 'dashboard_summary',
    description: 'Today’s dashboard numbers: new leads, follow-ups due, quotes, bookings, collections and trends.',
    input_schema: obj({}),
    validate: z.object({}),
    perms: ['dashboard.read'],
    request: () => ({ path: '/dashboard' }),
  },
  {
    kind: 'read',
    name: 'run_report',
    description: 'Business reports: outstanding balances, collections, consultant conversion, package revenue & margin, lost reasons, response SLA, campaigns, repeat customers, Char Dham season.',
    input_schema: obj({ report: enm(REPORTS, 'Which report'), from: str('YYYY-MM-DD'), to: str('YYYY-MM-DD') }, ['report']),
    validate: z.object({ report: z.enum(REPORTS), from: z.string().optional(), to: z.string().optional() }),
    perms: ['report.read'],
    request: (i) => ({ path: `/reports/${i.report}${qs({ from: i.from, to: i.to })}` }),
  },

  // ─────────────── write (proposed – the user confirms) ───────────────
  {
    kind: 'write',
    name: 'create_enquiry',
    description: 'Propose a new enquiry (lead). Needs a name and a phone or email. The CRM rejects a duplicate when the customer already has an open enquiry.',
    input_schema: obj(
      {
        summary: SUMMARY,
        name: str('Customer name'),
        phone: str('Mobile number, 10 digits or +country code'),
        email: str('Email'),
        city: str('Customer city'),
        source: enm(SOURCES, 'Where the lead came from (default CALL)'),
        destinationId: str('Destination id from get_lookups'),
        packageInterest: str('What they want, e.g. “Char Dham 10 days”'),
        travelDateText: str('Travel date as said, e.g. “May 2027” or “2027-05-12”'),
        adults: int('Adults'),
        children: int('Children'),
        seniors: int('Senior citizens'),
        departureCity: str('Starting city'),
        hotelCategory: enm(HOTELS, 'Hotel category'),
        budget: int('Total budget in INR'),
        specialRequirements: str('Notes, e.g. helicopter, veg food, wheelchair'),
      },
      ['summary', 'name'],
    ),
    validate: z.object({
      summary: z.string().min(3).max(300),
      name: z.string().min(2).max(120),
      phone: z.string().max(30).optional(),
      email: z.string().email().max(200).optional(),
      city: z.string().max(100).optional(),
      source: z.enum(SOURCES).optional(),
      destinationId: z.string().optional(),
      packageInterest: z.string().max(300).optional(),
      travelDateText: z.string().max(100).optional(),
      adults: z.number().int().min(0).max(500).optional(),
      children: z.number().int().min(0).max(500).optional(),
      seniors: z.number().int().min(0).max(500).optional(),
      departureCity: z.string().max(100).optional(),
      hotelCategory: z.enum(HOTELS).optional(),
      budget: z.number().min(0).optional(),
      specialRequirements: z.string().max(4000).optional(),
    }),
    perms: ['enquiry.create'],
    request: (i) => ({ method: 'POST', path: '/enquiries', body: pick(i, ['name', 'phone', 'email', 'city', 'source', 'destinationId', 'packageInterest', 'travelDateText', 'adults', 'children', 'seniors', 'departureCity', 'hotelCategory', 'budget', 'specialRequirements']) }),
  },
  {
    kind: 'write',
    name: 'update_enquiry',
    description: 'Propose changes to an enquiry’s requirement (destination, package interest, dates, pax, hotel, budget, notes, priority).',
    input_schema: obj(
      {
        summary: SUMMARY,
        enquiryId: str('Enquiry id'),
        destinationId: str('Destination id'),
        packageInterest: str('Package interest'),
        travelDateText: str('Travel date as said'),
        adults: int('Adults'),
        children: int('Children'),
        seniors: int('Seniors'),
        departureCity: str('Starting city'),
        hotelCategory: enm(HOTELS, 'Hotel category'),
        budget: int('Budget INR'),
        specialRequirements: str('Notes'),
        priority: enm(['LOW', 'MEDIUM', 'HIGH', 'URGENT'], 'Priority'),
      },
      ['summary', 'enquiryId'],
    ),
    validate: z.object({
      summary: z.string().min(3).max(300),
      enquiryId: z.string().min(1),
      destinationId: z.string().optional(),
      packageInterest: z.string().max(300).optional(),
      travelDateText: z.string().max(100).optional(),
      adults: z.number().int().min(0).max(500).optional(),
      children: z.number().int().min(0).max(500).optional(),
      seniors: z.number().int().min(0).max(500).optional(),
      departureCity: z.string().max(100).optional(),
      hotelCategory: z.enum(HOTELS).optional(),
      budget: z.number().min(0).optional(),
      specialRequirements: z.string().max(4000).optional(),
      priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    }),
    perms: ['enquiry.update'],
    precheck: (i) => `/enquiries/${id(i.enquiryId)}`,
    request: (i) => ({ method: 'PATCH', path: `/enquiries/${id(i.enquiryId)}`, body: pick(i, ['destinationId', 'packageInterest', 'travelDateText', 'adults', 'children', 'seniors', 'departureCity', 'hotelCategory', 'budget', 'specialRequirements', 'priority']) }),
  },
  {
    kind: 'write',
    name: 'update_customer',
    description:
      'Propose updating an existing customer profile (email, phone, WhatsApp, name, city, state, country, language, GSTIN, tags, notes or marketing opt-in). IMPORTANT: ALWAYS search with list_customers or search_crm first. If MORE THAN ONE customer matches the name and the user did not already specify a unique identifier (phone, email, enquiry code or customer id), DO NOT guess and DO NOT call this tool yet – list all matching customers with their distinguishing details (name, phone, email, city, latest enquiry code/count) and ask the user which exact customer to update. Always include the customer’s name AND phone (and email/enquiry code if available) in summary so the Confirm card identifies the exact person.',
    input_schema: obj(
      {
        summary: SUMMARY,
        customerId: str('Exact customer id (never guess when multiple names match)'),
        name: str('Customer name'),
        phone: str('Mobile number, 10 digits or +country code'),
        whatsapp: str('WhatsApp number, 10 digits or +country code'),
        email: str('Email address'),
        city: str('City'),
        state: str('State'),
        country: str('Country'),
        language: str('Preferred language'),
        gstin: str('GSTIN'),
        tags: strArr('Customer tags'),
        notes: str('Profile notes'),
        marketingOptIn: bool('Marketing consent opt-in / opt-out'),
      },
      ['summary', 'customerId'],
    ),
    validate: z
      .object({
        summary: z.string().min(3).max(300),
        customerId: z.string().min(1),
        name: z.string().min(1).max(120).optional(),
        phone: z.string().max(30).optional(),
        whatsapp: z.string().max(30).optional(),
        email: z.string().email().max(200).optional(),
        city: z.string().max(100).optional(),
        state: z.string().max(100).optional(),
        country: z.string().max(100).optional(),
        language: z.string().max(50).optional(),
        gstin: z.string().max(20).optional(),
        tags: z.array(z.string().max(40)).max(20).optional(),
        notes: z.string().max(4000).optional(),
        marketingOptIn: z.boolean().optional(),
      })
      .refine((v) => Object.keys(v).some((k) => k !== 'summary' && k !== 'customerId' && v[k as keyof typeof v] !== undefined), { message: 'Provide at least one field to update' }),
    perms: ['customer.update'],
    precheck: (i) => `/customers/${id(i.customerId)}`,
    request: (i) => ({ method: 'PATCH', path: `/customers/${id(i.customerId)}`, body: pick(i, ['name', 'phone', 'whatsapp', 'email', 'city', 'state', 'country', 'language', 'gstin', 'tags', 'notes', 'marketingOptIn']) }),
  },
  {
    kind: 'write',
    name: 'change_enquiry_status',
    description: 'Propose moving an enquiry to another stage. LOST needs a lostReason.',
    input_schema: obj({ summary: SUMMARY, enquiryId: str('Enquiry id'), status: enm(ENQUIRY_STATUSES, 'New status'), lostReason: enm(LOST_REASONS, 'Required for LOST'), lostNote: str('Optional note') }, ['summary', 'enquiryId', 'status']),
    validate: z
      .object({ summary: z.string().min(3).max(300), enquiryId: z.string().min(1), status: z.enum(ENQUIRY_STATUSES), lostReason: z.enum(LOST_REASONS).optional(), lostNote: z.string().max(1000).optional() })
      .refine((v) => v.status !== 'LOST' || !!v.lostReason, { message: 'lostReason is required when status is LOST' }),
    perms: ['enquiry.update'],
    precheck: (i) => `/enquiries/${id(i.enquiryId)}`,
    request: (i) => ({ method: 'POST', path: `/enquiries/${id(i.enquiryId)}/status`, body: pick(i, ['status', 'lostReason', 'lostNote']) }),
  },
  {
    kind: 'write',
    name: 'assign_enquiry',
    description: 'Propose assigning an enquiry to a consultant (user id from get_lookups).',
    input_schema: obj({ summary: SUMMARY, enquiryId: str('Enquiry id'), assignedToId: str('User id') }, ['summary', 'enquiryId', 'assignedToId']),
    validate: z.object({ summary: z.string().min(3).max(300), enquiryId: z.string().min(1), assignedToId: z.string().min(1) }),
    perms: ['enquiry.assign'],
    precheck: (i) => `/enquiries/${id(i.enquiryId)}`,
    request: (i) => ({ method: 'POST', path: `/enquiries/${id(i.enquiryId)}/assign`, body: { assignedToId: i.assignedToId } }),
  },
  {
    kind: 'write',
    name: 'add_enquiry_note',
    description: 'Propose an internal note on an enquiry (the customer never sees it).',
    input_schema: obj({ summary: SUMMARY, enquiryId: str('Enquiry id'), body: str('Note text') }, ['summary', 'enquiryId', 'body']),
    validate: z.object({ summary: z.string().min(3).max(300), enquiryId: z.string().min(1), body: z.string().min(1).max(4000) }),
    perms: ['enquiry.update'],
    precheck: (i) => `/enquiries/${id(i.enquiryId)}`,
    request: (i) => ({ method: 'POST', path: `/enquiries/${id(i.enquiryId)}/notes`, body: { body: i.body } }),
  },
  {
    kind: 'write',
    name: 'log_call',
    description: 'Propose logging a phone call the user made on an enquiry (a CONNECTED call also moves NEW → CONTACTED).',
    input_schema: obj({ summary: SUMMARY, enquiryId: str('Enquiry id'), outcome: enm(CALL_OUTCOMES, 'Call outcome'), notes: str('What was discussed'), durationSec: int('Duration in seconds') }, ['summary', 'enquiryId', 'outcome']),
    validate: z.object({ summary: z.string().min(3).max(300), enquiryId: z.string().min(1), outcome: z.enum(CALL_OUTCOMES), notes: z.string().max(2000).optional(), durationSec: z.number().int().min(0).optional() }),
    perms: ['enquiry.update'],
    precheck: (i) => `/enquiries/${id(i.enquiryId)}`,
    request: (i) => ({ method: 'POST', path: `/enquiries/${id(i.enquiryId)}/call-log`, body: pick(i, ['outcome', 'notes', 'durationSec']) }),
  },
  {
    kind: 'write',
    name: 'schedule_follow_up',
    description: 'Propose a follow-up reminder on an enquiry or booking. dueAt is an ISO date-time with +05:30 (IST).',
    input_schema: obj(
      { summary: SUMMARY, enquiryId: str('Enquiry id (or bookingId)'), bookingId: str('Booking id (or enquiryId)'), type: enm(FOLLOW_UP_TYPES, 'Kind of follow-up'), dueAt: str('ISO date-time, e.g. 2026-12-26T11:00:00+05:30'), title: str('Short title'), notes: str('Notes'), assignedToId: str('Managers only: assign to this user') },
      ['summary', 'type', 'dueAt'],
    ),
    validate: z
      .object({ summary: z.string().min(3).max(300), enquiryId: z.string().optional(), bookingId: z.string().optional(), type: z.enum(FOLLOW_UP_TYPES), dueAt: isoDate, title: z.string().max(200).optional(), notes: z.string().max(2000).optional(), assignedToId: z.string().optional() })
      .refine((v) => !!v.enquiryId || !!v.bookingId, { message: 'Give an enquiryId or a bookingId' }),
    perms: ['followup.manage'],
    precheck: (i) => (i.enquiryId ? `/enquiries/${id(i.enquiryId)}` : `/bookings/${id(i.bookingId)}`),
    request: (i) => ({ method: 'POST', path: '/follow-ups', body: pick(i, ['enquiryId', 'bookingId', 'type', 'dueAt', 'title', 'notes', 'assignedToId']) }),
  },
  {
    kind: 'write',
    name: 'complete_follow_up',
    description: 'Propose marking a pending follow-up done (follow-up id from list_follow_ups or get_enquiry), optionally scheduling the next one.',
    input_schema: obj(
      { summary: SUMMARY, followUpId: str('Follow-up id'), outcome: str('What happened'), nextType: enm(FOLLOW_UP_TYPES, 'Next follow-up type'), nextDueAt: str('Next follow-up ISO date-time (+05:30)'), nextNotes: str('Next follow-up notes') },
      ['summary', 'followUpId', 'outcome'],
    ),
    validate: z
      .object({ summary: z.string().min(3).max(300), followUpId: z.string().min(1), outcome: z.string().min(1).max(1000), nextType: z.enum(FOLLOW_UP_TYPES).optional(), nextDueAt: isoDate.optional(), nextNotes: z.string().max(1000).optional() })
      .refine((v) => !v.nextType === !v.nextDueAt, { message: 'Give both nextType and nextDueAt, or neither' }),
    perms: ['followup.manage'],
    request: (i) => ({ method: 'POST', path: `/follow-ups/${id(i.followUpId)}/complete`, body: { outcome: i.outcome, ...(i.nextType ? { next: { type: i.nextType, dueAt: i.nextDueAt, notes: i.nextNotes } } : {}) } }),
  },
  {
    kind: 'write',
    name: 'reschedule_follow_up',
    description: 'Propose moving a pending follow-up to another time.',
    input_schema: obj({ summary: SUMMARY, followUpId: str('Follow-up id'), dueAt: str('New ISO date-time (+05:30)'), reason: str('Why') }, ['summary', 'followUpId', 'dueAt']),
    validate: z.object({ summary: z.string().min(3).max(300), followUpId: z.string().min(1), dueAt: isoDate, reason: z.string().max(500).optional() }),
    perms: ['followup.manage'],
    request: (i) => ({ method: 'POST', path: `/follow-ups/${id(i.followUpId)}/reschedule`, body: pick(i, ['dueAt', 'reason']) }),
  },
  {
    kind: 'write',
    name: 'send_customer_message',
    description:
      'Send a message to a customer on WhatsApp, email, Instagram or Messenger (or log an internal NOTE on the customer). It is sent IMMEDIATELY – no confirmation step – so only call it when the user asked for the message and the text is final. Write the exact final text – no {{placeholders}}. WhatsApp/Instagram/Messenger free text only works within 24 h of the customer’s last message; check get_customer_conversation first.',
    input_schema: obj({ summary: SUMMARY, customerId: str('Customer id'), channel: enm(['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER', 'NOTE'], 'Channel'), text: str('Exact message text'), subject: str('Email subject') }, ['summary', 'customerId', 'channel', 'text']),
    validate: z.object({ summary: z.string().min(3).max(300), customerId: z.string().min(1), channel: z.enum(['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER', 'NOTE']), text: z.string().min(1).max(4000).refine((t) => !/\{\{\s*\w+\s*\}\}/.test(t), 'Replace the {{placeholders}} with real details'), subject: z.string().max(200).optional() }),
    perms: ['inbox.use'],
    direct: true,
    precheck: (i) => `/customers/${id(i.customerId)}`,
    request: (i) => ({ method: 'POST', path: '/inbox/start', body: pick(i, ['customerId', 'channel', 'text', 'subject']) }),
  },
  {
    kind: 'write',
    name: 'draft_quotations',
    description: 'Propose drafting quotations for an enquiry: 3 tiers (Budget / Standard / Premium) or 1, priced by the CRM pricing engine. They are saved as DRAFT – nothing is sent.',
    input_schema: obj({ summary: SUMMARY, enquiryId: str('Enquiry id'), tiers: bool('true = three options (default), false = one'), packageId: str('Base package id (optional)'), instructions: str('Notes for the draft, e.g. helicopter, senior citizens') }, ['summary', 'enquiryId']),
    validate: z.object({ summary: z.string().min(3).max(300), enquiryId: z.string().min(1), tiers: z.boolean().optional(), packageId: z.string().optional(), instructions: z.string().max(1000).optional() }),
    perms: ['quotation.manage'],
    precheck: (i) => `/enquiries/${id(i.enquiryId)}`,
    request: (i) => ({ method: 'POST', path: '/quotations/ai-draft', body: { enquiryId: i.enquiryId, tiers: i.tiers ?? true, packageId: i.packageId, instructions: i.instructions, save: true } }),
  },
  {
    kind: 'write',
    name: 'send_quotation',
    description: 'Send an existing quotation to the customer by WhatsApp and/or email (link + PDF). It is sent IMMEDIATELY – no confirmation step – so only call it when the user asked to send it. Blocked by the CRM while a discount approval is pending.',
    input_schema: obj({ summary: SUMMARY, quotationId: str('Quotation id'), channels: strArr('Channels', ['WHATSAPP', 'EMAIL']), message: str('Optional covering message') }, ['summary', 'quotationId', 'channels']),
    validate: z.object({ summary: z.string().min(3).max(300), quotationId: z.string().min(1), channels: z.array(z.enum(['WHATSAPP', 'EMAIL'])).min(1), message: z.string().max(3000).optional() }),
    perms: ['quotation.manage'],
    direct: true,
    precheck: (i) => `/quotations/${id(i.quotationId)}`,
    request: (i) => ({ method: 'POST', path: `/quotations/${id(i.quotationId)}/send`, body: pick(i, ['channels', 'message']) }),
  },
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Tools this user may use – the model is only told about these. */
export function toolsFor(perms: Set<string>) {
  return TOOLS.filter((t) => !t.perms.length || t.perms.some((p) => perms.has(p)));
}

/** API tool definitions (strict: arguments always match the schema). Order is fixed so the prompt cache holds. */
export function toolDefinitions(tools: CrmTool[]): Anthropic.Beta.BetaTool[] {
  return tools.map((t) => ({ name: t.name, description: t.kind === 'write' && !t.direct ? `${t.description} NOT executed until the user confirms it in the chat.` : t.description, input_schema: t.input_schema, strict: true }));
}

/* ───────── shrinking API responses for the model ───────── */
const DROP_KEYS = new Set(['passwordHash', 'configEnc', 'tokenHash', 'idNumberEnc', 'publicToken', 'raw', 'rawPayload', 'meta']);
const MAX_ARRAY = 30;
export const MAX_RESULT_CHARS = 24_000;

export function compact(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined || v === '') return undefined;
  if (Array.isArray(v)) {
    const items = v.slice(0, MAX_ARRAY).map((x) => compact(x, depth + 1)).filter((x) => x !== undefined);
    if (v.length > MAX_ARRAY) items.push(`… ${v.length - MAX_ARRAY} more not shown – narrow the filter`);
    return items.length ? items : undefined;
  }
  if (typeof v === 'object') {
    if (depth > 6) return '[nested]';
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (DROP_KEYS.has(k) || k.endsWith('Enc')) continue;
      const c = compact(x, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return v;
}

export function toModelText(data: unknown) {
  const s = JSON.stringify(compact(data) ?? null);
  return s.length > MAX_RESULT_CHARS ? `${s.slice(0, MAX_RESULT_CHARS)}\n[Result cut at ${MAX_RESULT_CHARS} characters – ask with narrower filters or open one record.]` : s;
}
