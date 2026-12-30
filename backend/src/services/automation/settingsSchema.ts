/** Validation for the `automation` setting (Settings → Automations → Config). Partial: only sent groups change. */
import { z } from 'zod';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24h)');
const day = z.number().int().min(0).max(6);
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const url = z.union([z.literal(''), z.string().url().max(500)]);

export const automationSettingsSchema = z
  .object({
    enabled: z.boolean(),
    dryRun: z.boolean(),
    officeHours: z.object({ timezone: z.string().min(1).max(64), days: z.array(day).max(7), start: hhmm, end: hhmm, holidays: z.array(dateKey).max(366) }).partial(),
    quietHours: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm }).partial(),
    rateLimits: z.object({ maxOutboundPerCustomerPerDay: z.number().int().min(1).max(50), maxGlobalWhatsAppPerHour: z.number().int().min(1).max(10_000) }).partial(),
    welcome: z.object({ enabled: z.boolean(), channels: z.array(z.enum(['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER'])).max(4), language: z.enum(['hinglish', 'english']) }).partial(),
    offHours: z.object({ enabled: z.boolean() }).partial(),
    drip: z.object({ quoteFollowUpDays: z.array(z.number().int().min(1).max(60)).max(6), lostFollowUpDays: z.number().int().min(0).max(365), coldLeadArchiveDays: z.number().int().min(3).max(365), untouchedEscalateHours: z.number().int().min(1).max(720) }).partial(),
    quoteExpiryReminderHours: z.number().int().min(1).max(240),
    preTrip: z.object({ enabled: z.boolean(), t7: z.boolean(), t3: z.boolean(), t1: z.boolean(), midTripDay: z.number().int().min(1).max(30) }).partial(),
    payments: z
      .object({
        reminderDaysBefore: z.array(z.number().int().min(0).max(90)).max(6),
        autoReceipt: z.boolean(),
        autoInvoiceOnFullPayment: z.boolean(),
        payableAlertDaysBefore: z.number().int().min(0).max(60),
        autoRefundNotification: z.boolean(),
      })
      .partial(),
    reviews: z
      .object({
        googleReviewUrl: url,
        tripAdvisorUrl: url,
        referralEnabled: z.boolean(),
        referralDelayDays: z.number().int().min(0).max(90),
        referralCodePrefix: z.string().regex(/^[A-Z0-9]{2,10}$/, '2–10 capital letters / digits'),
        referralOfferText: z.string().max(500),
      })
      .partial(),
    wishes: z
      .object({
        birthdayEnabled: z.boolean(),
        anniversaryEnabled: z.boolean(),
        yatraLaunchEnabled: z.boolean(),
        yatraNoticeDays: z.number().int().min(1).max(120),
        yatraOpenings: z.array(z.object({ shrine: z.string().trim().min(2).max(60), openingDate: dateKey })).max(20),
      })
      .partial(),
    digest: z
      .object({
        morningEnabled: z.boolean(),
        morningTime: hhmm,
        eveningEnabled: z.boolean(),
        eveningTime: hhmm,
        recipients: z.array(z.string().min(1).max(64)).max(50),
        channels: z.array(z.enum(['EMAIL', 'WHATSAPP'])).min(1).max(2),
      })
      .partial(),
    messenger: z.object({ autoSend: z.boolean() }).partial(),
    autoReply: z
      .object({
        enabled: z.boolean(),
        useAi: z.boolean(),
        maxPerConversationPerDay: z.number().int().min(1).max(50),
        fallbackText: z.string().trim().max(600),
      })
      .partial(),
    leadReport: z
      .object({
        enabled: z.boolean(),
        time: hhmm,
        emails: z.array(z.string().trim().toLowerCase().email()).max(10),
      })
      .partial(),
    monthlyReport: z
      .object({
        enabled: z.boolean(),
        time: hhmm,
        emails: z.array(z.string().trim().toLowerCase().email()).max(10),
      })
      .partial(),
    ai: z
      .object({
        autoExtract: z.boolean(),
        autoScore: z.boolean(),
        copilotEnabled: z.boolean(),
        attachmentParseEnabled: z.boolean(),
        defaultLanguage: z.enum(['hinglish', 'english']),
        model: z.string().regex(/^[a-z0-9.\-]{3,60}$/i),
      })
      .partial(),
  })
  .partial()
  .strict();
