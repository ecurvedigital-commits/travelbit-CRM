/**
 * Built-in (system) automation rules and their message templates. Seeding is idempotent and
 * create-only: a rule an admin switched off, re-timed or edited is never overwritten; only
 * its name / description are refreshed. Runs on API start and from prisma/seed.ts.
 */
import type { AutomationTrigger, PrismaClient } from '@prisma/client';
import { prisma as defaultClient } from '../../lib/prisma';
import { AUTOMATION_TEMPLATES } from './templates';

export interface SystemRule {
  key: string;
  name: string;
  description: string;
  trigger: AutomationTrigger;
  conditions?: Record<string, unknown>;
  actions: Record<string, unknown>[];
  delayMinutes?: number;
  priority?: number;
  isActive?: boolean;
  requireApproval?: boolean;
}

const ORIGIN = { channel: 'ORIGIN' };

export const SYSTEM_RULES: SystemRule[] = [
  // ── Phase 1: sales & lead intake ──
  {
    key: 'sales.welcome',
    name: 'Instant welcome message',
    description: 'Greets a new enquiry on the channel it came from (WhatsApp, email, Instagram, Messenger) during office hours. Falls back to email; creates a manual task if nothing could be sent.',
    trigger: 'ENQUIRY_CREATED',
    conditions: { insideOfficeHours: true },
    actions: [{ type: 'SEND_TEMPLATE', template: 'welcome_enquiry', ...ORIGIN, channelsFrom: 'welcome', gate: 'welcome.enabled', unlessResponded: true, category: 'SERVICE', respectQuietHours: false, onFailTask: true }],
    priority: 10,
  },
  {
    key: 'sales.off_hours',
    name: 'Off-hours auto-reply + morning call task',
    description: 'Outside office hours or on a holiday: thanks the customer and asks for the trip details (it never says the office is closed), and creates a priority call task for opening time.',
    trigger: 'ENQUIRY_CREATED',
    conditions: { insideOfficeHours: false },
    actions: [
      { type: 'SEND_TEMPLATE', template: 'off_hours_reply', ...ORIGIN, channelsFrom: 'welcome', gate: 'offHours.enabled', category: 'SERVICE', respectQuietHours: false },
      { type: 'CREATE_FOLLOWUP', gate: 'offHours.enabled', title: 'Priority call-back: off-hours enquiry {{enquiryCode}}', due: 'NEXT_OFFICE_OPEN', followUpType: 'CALL' },
    ],
    priority: 10,
  },
  {
    key: 'sales.ask_phone',
    name: 'Ask Instagram / Messenger / email leads for a phone number',
    description: 'Politely asks for a WhatsApp / mobile number, captures it from the reply, normalises it and merges with an existing customer that has the same number.',
    trigger: 'ENQUIRY_CREATED',
    conditions: { hasPhone: false, originChannel: ['INSTAGRAM', 'MESSENGER', 'EMAIL'] },
    actions: [{ type: 'WORKFLOW', name: 'askPhone' }],
    priority: 20,
  },
  {
    key: 'sales.callback',
    name: 'Customer says "message me after 2-3 days" → sent automatically',
    description: 'Claude (else Gemini, else simple rules) reads each customer message. If the customer asks to be contacted later, a follow-up is created for that time and the CRM sends the message by itself; a new time moves it. A request for a phone call becomes a call task.',
    trigger: 'MESSAGE_RECEIVED',
    conditions: { hasText: true },
    actions: [{ type: 'WORKFLOW', name: 'readCallback' }],
    priority: 5,
  },
  {
    key: 'sales.auto_reply',
    name: 'Auto-reply to every customer message',
    description: 'About a minute after a customer writes (WhatsApp, email, Instagram, Messenger), replies on the same channel with an AI answer – no approval. Skipped when a consultant or the welcome message already replied, or a newer message is waiting. Without AI, a short acknowledgement is sent.',
    trigger: 'MESSAGE_RECEIVED',
    actions: [{ type: 'WORKFLOW', name: 'autoReply' }],
    delayMinutes: 1,
    priority: 30,
  },
  {
    key: 'sales.status_followup',
    name: 'Follow-up task on pipeline stage',
    description: 'Creates a call task for the consultant 24 h after an enquiry moves to Quote sent, Negotiation or Advance pending.',
    trigger: 'ENQUIRY_STATUS_CHANGED',
    conditions: { statusTo: ['QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING'] },
    actions: [{ type: 'CREATE_FOLLOWUP', title: 'Follow up ({{statusLabel}}): {{customerFullName}}', dueInMinutes: 1440, followUpType: 'CALL' }],
  },
  {
    key: 'sales.lost_followup',
    name: 'Lost lead follow-up (default 1 week)',
    description: 'When an enquiry moves to Lost, schedules a re-engagement message and follow-up task after the chosen days (or Settings → Lost follow-up days, default 7). Cancelled if the customer replies or the status changes.',
    trigger: 'ENQUIRY_STATUS_CHANGED',
    conditions: { statusTo: ['LOST'] },
    actions: [{ type: 'WORKFLOW', name: 'scheduleLostFollowUp' }],
    priority: 25,
  },
  {
    key: 'sales.quote_drip',
    name: 'Quotation follow-up drip (Day 1 / 3 / 7)',
    description: 'Schedules follow-ups after a quotation is sent (days from Settings). Cancelled automatically when the customer replies, the status changes, a newer version is sent or the quote is accepted / rejected / expired.',
    trigger: 'QUOTATION_SENT',
    actions: [{ type: 'WORKFLOW', name: 'scheduleQuoteDrip' }],
  },
  {
    key: 'sales.quote_viewed_task',
    name: 'Quotation viewed → call task',
    description: 'When the customer opens the quotation link for the first time, the consultant gets a call task due in 30 minutes.',
    trigger: 'QUOTATION_VIEWED',
    conditions: { firstView: true },
    actions: [{ type: 'CREATE_FOLLOWUP', title: 'Quote viewed – call {{customerFullName}} now', dueInMinutes: 30, followUpType: 'CALL' }],
  },
  {
    key: 'sales.quote_viewed_message',
    name: 'Quotation viewed → follow-up message (2 h later)',
    description: 'Optional: sends a short "any questions?" message 2 hours after the first view, if the quote is still open.',
    trigger: 'QUOTATION_VIEWED',
    conditions: { firstView: true },
    actions: [{ type: 'SEND_TEMPLATE', template: 'quote_viewed_followup', ...ORIGIN, requireQuoteStatus: ['SENT', 'VIEWED'], unlessCustomerReplied: true, category: 'SERVICE' }],
    delayMinutes: 120,
    isActive: false,
  },
  {
    key: 'sales.quote_expiry',
    name: 'Quotation expiry reminder',
    description: 'Before a quotation expires (hours from Settings) the customer gets a reminder and the consultant a notification.',
    trigger: 'QUOTATION_EXPIRING',
    actions: [
      { type: 'SEND_TEMPLATE', template: 'quote_expiry_reminder', ...ORIGIN, requireQuoteStatus: ['SENT', 'VIEWED'], category: 'SERVICE' },
      { type: 'NOTIFY_STAFF', to: ['ASSIGNEE'], title: 'Quotation for {{customerFullName}} expires {{validUntil}}', notificationType: 'QUOTE_EXPIRING' },
    ],
  },
  {
    key: 'sales.untouched_escalate',
    name: 'Untouched lead → escalate',
    description: 'A lead with no activity for the configured hours alerts the consultant and the sales managers.',
    trigger: 'ENQUIRY_UNTOUCHED',
    conditions: { stage: 'escalate' },
    actions: [{ type: 'NOTIFY_STAFF', to: ['ASSIGNEE', 'MANAGERS'], title: '{{enquiryCode}} untouched for {{hoursUntouched}} h', body: '{{customerFullName}} – {{packageName}}', notificationType: 'SLA_BREACH' }],
  },
  {
    key: 'sales.untouched_reassign',
    name: 'Untouched lead → auto-reassign',
    description: 'Still untouched after twice the threshold: reassigns to another consultant and tells the managers.',
    trigger: 'ENQUIRY_UNTOUCHED',
    conditions: { stage: 'reassign' },
    actions: [
      { type: 'ASSIGN_USER', strategy: 'AUTO_OTHER', reason: 'untouched lead' },
      { type: 'NOTIFY_STAFF', to: ['MANAGERS'], title: '{{enquiryCode}} reassigned after {{hoursUntouched}} h without activity', notificationType: 'SLA_BREACH' },
    ],
  },
  {
    key: 'sales.cold_revival',
    name: 'Cold lead revival message',
    description: 'One revival message to open leads silent for the configured days (Settings → cold lead days).',
    trigger: 'SCHEDULED_DAILY',
    conditions: { scan: 'cold_revival' },
    actions: [{ type: 'SEND_TEMPLATE', template: 'cold_lead_revival', ...ORIGIN, category: 'SERVICE' }],
  },
  {
    key: 'sales.cold_archive',
    name: 'Cold lead auto-archive',
    description: 'A lead still silent 7 days after the revival message is closed as Lost (not reachable).',
    trigger: 'SCHEDULED_DAILY',
    conditions: { scan: 'cold_archive' },
    actions: [{ type: 'WORKFLOW', name: 'archiveLead' }],
  },
  {
    key: 'sales.seasonal_reengage',
    name: 'Seasonal re-engagement',
    description: 'Leads lost with "plan postponed" get a message the month before their travel month (marketing consent required).',
    trigger: 'SCHEDULED_DAILY',
    conditions: { scan: 'seasonal_reengage' },
    actions: [{ type: 'SEND_TEMPLATE', template: 'cold_lead_revival', ...ORIGIN, category: 'MARKETING' }],
  },
  // ── Phase 2: AI ──
  {
    key: 'ai.enrich_new',
    name: 'AI: extract requirements + score new enquiries',
    description: 'Gemini reads the enquiry text, fills empty requirement fields (never overwrites a human edit) and scores the lead HOT / WARM / COLD. Skipped cleanly without a Gemini key.',
    trigger: 'ENQUIRY_CREATED',
    actions: [{ type: 'AI_EXTRACT' }, { type: 'AI_SCORE' }],
    priority: 5,
  },
  {
    key: 'ai.enrich_message',
    name: 'AI: update requirements from customer messages',
    description: 'Each inbound customer message on an open enquiry is read for new details and the lead score is refreshed.',
    trigger: 'MESSAGE_RECEIVED',
    conditions: { hasText: true, hasOpenEnquiry: true },
    actions: [{ type: 'AI_EXTRACT' }, { type: 'AI_SCORE' }],
  },
  // ── Phase 3: operations & accounts ──
  {
    key: 'ops.checklist',
    name: 'Booking confirmed → operations checklist',
    description: 'Adds the services the trip needs (hotels, transport; Char Dham: darshan pass, yatra registration, helicopter when booked; international: flights, visa, insurance) and tasks for operations.',
    trigger: 'BOOKING_CONFIRMED',
    actions: [{ type: 'CREATE_CHECKLIST' }],
  },
  {
    key: 'ops.supplier_request',
    name: 'Supplier booking request',
    description: 'Sends the booking request to the service supplier by email / WhatsApp as soon as the service is added – no approval needed.',
    trigger: 'BOOKING_SERVICE_ADDED',
    conditions: { hasSupplier: true },
    actions: [{ type: 'SEND_SUPPLIER_REQUEST' }],
  },
  { key: 'ops.pretrip_t7', name: 'Pre-trip T-7: ID proofs + packing list', description: '7 days before departure: asks for ID proofs and sends a destination packing / health checklist.', trigger: 'SCHEDULED_DAILY', conditions: { scan: 'pretrip', stage: 't7' }, actions: [{ type: 'WORKFLOW', name: 'tripMessage' }] },
  { key: 'ops.pretrip_t3', name: 'Pre-trip T-3: voucher', description: '3 days before departure: sends the voucher PDF with hotel and pickup summary.', trigger: 'SCHEDULED_DAILY', conditions: { scan: 'pretrip', stage: 't3' }, actions: [{ type: 'WORKFLOW', name: 'tripMessage' }] },
  { key: 'ops.pretrip_t1', name: 'Pre-trip T-1: driver details', description: 'The day before: driver name, phone, vehicle and pickup. If details are missing, operations are alerted instead.', trigger: 'SCHEDULED_DAILY', conditions: { scan: 'pretrip', stage: 't1' }, actions: [{ type: 'WORKFLOW', name: 'tripMessage' }] },
  { key: 'ops.midtrip_checkin', name: 'Mid-trip check-in', description: 'On trip day 2 (Settings): "Sab smooth chal raha hai?" A negative reply raises an urgent operations alert.', trigger: 'SCHEDULED_DAILY', conditions: { scan: 'pretrip', stage: 'midtrip' }, actions: [{ type: 'WORKFLOW', name: 'tripMessage' }] },
  {
    key: 'ops.midtrip_negative',
    name: 'Mid-trip problem reply → urgent alert',
    description: 'A negative reply to the mid-trip check-in alerts operations and managers and opens an immediate task.',
    trigger: 'MESSAGE_RECEIVED',
    conditions: { midtripReply: true, sentiment: 'negative' },
    actions: [
      { type: 'NOTIFY_STAFF', to: ['OPS', 'MANAGERS'], title: 'URGENT: problem reported on trip {{bookingCode}}', body: '{{customerFullName}}: {{text}}', notificationType: 'URGENT', link: '/bookings/{{bookingId}}' },
      { type: 'CREATE_FOLLOWUP', assignTo: 'OPS', title: 'URGENT: call {{customerFullName}} – trip issue ({{bookingCode}})', dueInMinutes: 0, followUpType: 'CALL' },
    ],
    priority: 1,
  },
  {
    key: 'accounts.payment_reminder',
    name: 'Payment reminder',
    description: 'Reminds the customer of the balance (total / paid / balance) the configured days before the due date and tells the consultant.',
    trigger: 'PAYMENT_DUE',
    actions: [
      { type: 'SEND_TEMPLATE', template: 'payment_reminder', channel: ['WHATSAPP', 'EMAIL'], category: 'TRANSACTIONAL' },
      { type: 'NOTIFY_STAFF', to: ['ASSIGNEE'], title: 'Balance {{balanceAmount}} due {{dueDate}} on {{bookingCode}}', notificationType: 'PAYMENT_DUE' },
    ],
  },
  { key: 'accounts.receipt', name: 'Payment received → receipt', description: 'Sends the receipt PDF and confirmation with the updated paid / balance.', trigger: 'PAYMENT_RECEIVED', actions: [{ type: 'WORKFLOW', name: 'paymentReceipt' }] },
  { key: 'accounts.invoice', name: 'Fully paid → GST invoice', description: 'Issues and emails the GST invoice when the booking is fully paid, or queues it for Accounts approval (Settings).', trigger: 'PAYMENT_RECEIVED', conditions: { paymentStatus: 'FULLY_PAID' }, actions: [{ type: 'ISSUE_INVOICE' }] },
  { key: 'accounts.refund_notice', name: 'Refund processed → customer update', description: 'Tells the customer the refund amount, mode and reference / UTR.', trigger: 'REFUND_PROCESSED', conditions: { refundStatus: 'PROCESSED' }, actions: [{ type: 'WORKFLOW', name: 'refundNotice' }] },
  {
    key: 'accounts.payable_alert',
    name: 'Supplier payable due alert',
    description: 'Alerts Accounts the configured days before a supplier payment is due.',
    trigger: 'PAYABLE_DUE',
    actions: [{ type: 'NOTIFY_STAFF', to: ['ACCOUNTS'], title: 'Supplier payment due {{dueDate}}: {{supplierName}} {{outstanding}}', body: '{{bookingCode}} {{serviceDescription}}', notificationType: 'PAYABLE_DUE', link: '/accounts' }],
  },
  // ── Phase 4: retention ──
  { key: 'retention.review_positive', name: '4–5★ review → Google / TripAdvisor invite', description: 'Happy customers get the public review link from Settings.', trigger: 'REVIEW_SUBMITTED', conditions: { ratingRange: [4, 5] }, actions: [{ type: 'WORKFLOW', name: 'reviewInvite' }] },
  {
    key: 'retention.review_negative',
    name: '1–3★ review → manager escalation',
    description: 'Flags the review and gives a sales manager a same-day call task.',
    trigger: 'REVIEW_SUBMITTED',
    conditions: { ratingRange: [1, 3] },
    actions: [{ type: 'CREATE_FOLLOWUP', assignTo: 'MANAGER', title: 'Low rating {{rating}}★ – call {{customerFullName}} today ({{bookingCode}})', dueInMinutes: 120, followUpType: 'CALL' }],
    priority: 1,
  },
  { key: 'retention.review_apology', name: '1–3★ review → apology message', description: 'Optional apology telling the customer a manager will call.', trigger: 'REVIEW_SUBMITTED', conditions: { ratingRange: [1, 3] }, actions: [{ type: 'SEND_TEMPLATE', template: 'review_low_apology', channel: ['WHATSAPP', 'EMAIL'], category: 'SERVICE' }] },
  { key: 'retention.referral', name: '5★ review → referral offer', description: 'Generates a referral code and sends the offer N days later (Settings → Reviews & referrals).', trigger: 'REVIEW_SUBMITTED', conditions: { ratingRange: [5, 5] }, actions: [{ type: 'GENERATE_REFERRAL' }] },
  { key: 'retention.birthday', name: 'Birthday wishes', description: 'Daily: wishes customers on their birthday (marketing consent required; off by default in Settings).', trigger: 'SCHEDULED_DAILY', conditions: { scan: 'birthday' }, actions: [{ type: 'SEND_TEMPLATE', template: 'wish_birthday', channel: ['WHATSAPP', 'EMAIL'], category: 'MARKETING', gate: 'wishes.birthdayEnabled' }] },
  { key: 'retention.anniversary', name: 'Anniversary wishes', description: 'Daily: wishes customers on their anniversary (marketing consent required).', trigger: 'SCHEDULED_DAILY', conditions: { scan: 'anniversary' }, actions: [{ type: 'SEND_TEMPLATE', template: 'wish_anniversary', channel: ['WHATSAPP', 'EMAIL'], category: 'MARKETING', gate: 'wishes.anniversaryEnabled' }] },
  { key: 'retention.yatra_launch', name: 'Yatra season opening alert', description: '30 days before a shrine opens (Settings → Yatra seasons): past and interested Char Dham customers are told (marketing consent required).', trigger: 'SCHEDULED_DAILY', conditions: { scan: 'yatra_launch' }, actions: [{ type: 'SEND_TEMPLATE', template: 'yatra_launch', channel: ['WHATSAPP', 'EMAIL'], category: 'MARKETING', gate: 'wishes.yatraLaunchEnabled' }] },
];

export async function seedAutomationDefaults(client: PrismaClient = defaultClient) {
  let rules = 0;
  for (const r of SYSTEM_RULES) {
    const existing = await client.automationRule.findUnique({ where: { key: r.key } });
    if (existing) {
      await client.automationRule.update({ where: { id: existing.id }, data: { name: r.name, description: r.description, isSystem: true } });
      continue;
    }
    await client.automationRule.create({
      data: {
        key: r.key,
        name: r.name,
        description: r.description,
        trigger: r.trigger,
        isSystem: true,
        isActive: r.isActive ?? true,
        priority: r.priority ?? 100,
        conditions: (r.conditions ?? {}) as object,
        actions: r.actions as object[],
        delayMinutes: r.delayMinutes ?? 0,
        requireApproval: r.requireApproval ?? false,
      },
    });
    rules++;
  }
  let templates = 0;
  for (const t of AUTOMATION_TEMPLATES) {
    const exists = await client.messageTemplate.findUnique({ where: { key: t.key }, select: { id: true, body: true } });
    if (exists) {
      // Safe greeting migration: replace only a leading "Namaste" with "Hello" without touching other custom edits.
      if (/^Namaste(\s+)/i.test(exists.body)) {
        await client.messageTemplate.update({
          where: { id: exists.id },
          data: { body: exists.body.replace(/^Namaste(\s+)/i, 'Hello$1') },
        });
      }
      continue;
    }
    await client.messageTemplate.create({ data: { key: t.key, name: t.name, channel: t.channel, category: t.category, subject: t.subject, body: t.body } });
    templates++;
  }
  return { rules, templates };
}
