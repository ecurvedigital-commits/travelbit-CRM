/**
 * Honest delivery of one automated customer message. Tries the channels in order and stops
 * at the first provider-confirmed send. Every skip carries its exact reason (and a wa.me /
 * mailto fallback link); nothing is reported SENT unless the provider accepted it.
 *
 * Throws DeferError when quiet hours or a rate cap say "later" – the queue retries then.
 */
import type { Channel, MessageTemplate } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';
import { waMeLink } from '../../lib/phone';
import { getConnected } from '../../integrations/registry';
import { officialEmailAccount } from '../../integrations/email';
import { resolveLine } from '../../integrations/whatsapp';
import { type ChatAttachment, renderTemplate, sendEmailToCustomer, sendSocialToCustomer, sendWhatsAppTemplateToCustomer, sendWhatsAppToCustomer } from '../messaging.service';
import {
  DeferError,
  consentDecision,
  customerAutomationSendsToday,
  globalWhatsAppAutomationLastHour,
  lastInboundAt,
  planChannelSend,
  quietDeferral,
  rateDeferral,
  windowState,
  type MessageCategory,
} from './guardrails';
import { templateVarOrder } from './context';
import { customerLanguage, translateTemplate } from './language';
import { formatIST } from './time';

export interface DeliverInput {
  customerId: string;
  templateKey?: string;
  text?: string;
  subject?: string;
  channels: Channel[];
  category: MessageCategory;
  urgent?: boolean;
  respectQuietHours?: boolean;
  /** Answers a message the customer just sent: the per-customer daily cap does not hold it back. */
  reply?: boolean;
  vars: Record<string, string>;
  pdf?: () => Promise<{ buffer: Buffer; filename: string }>;
  /** Files sent with the message. WhatsApp takes them only inside the 24-hour window. */
  files?: ChatAttachment[];
  dryRun: boolean;
  ruleKey?: string;
  language?: 'hinglish' | 'english';
  /** The inbound message that triggered this (may not be stored yet when the job runs). */
  inboundHint?: { channel: Channel; at: Date } | null;
}

export interface Attempt {
  channel: Channel;
  status: 'SENT' | 'NOT_SENT' | 'SKIPPED' | 'DRY_RUN';
  code?: string;
  reason?: string;
  fallbackUrl?: string;
  messageId?: string;
  mode?: 'FREEFORM' | 'TEMPLATE';
}

export interface DeliverResult {
  status: 'SENT' | 'NOT_SENT' | 'SKIPPED' | 'DRY_RUN';
  channel?: Channel;
  reason?: string;
  code?: string;
  messageId?: string;
  fallbackUrl?: string;
  preview?: string;
  wouldDeferUntil?: string;
  /** The message went out, but these files did not. */
  fileErrors?: string[];
  attempts: Attempt[];
}

/** English variant (`<key>_en`) when the language is English and that template exists. */
export async function pickTemplate(key: string, language?: 'hinglish' | 'english'): Promise<MessageTemplate | null> {
  if (language === 'english') {
    const en = await prisma.messageTemplate.findFirst({ where: { key: `${key}_en`, isActive: true } });
    if (en) return en;
  }
  return prisma.messageTemplate.findFirst({ where: { key, isActive: true } });
}

const emailConnected = async () => !!(await officialEmailAccount())?.connected;

export async function deliverToCustomer(input: DeliverInput): Promise<DeliverResult> {
  const customer = await prisma.customer.findFirst({ where: { id: input.customerId, deletedAt: null } });
  if (!customer) return { status: 'SKIPPED', code: 'NO_CUSTOMER', reason: 'Customer not found or deleted', attempts: [] };

  const consent = consentDecision(input.category, customer, input.urgent);
  if (!consent.ok) return { status: 'SKIPPED', code: consent.code, reason: consent.reason, attempts: [] };

  // templates go out in the language the customer writes in (preferring the active channel); the setting decides only when unknown
  const lang = input.templateKey ? await customerLanguage(customer.id, input.inboundHint?.channel ?? input.channels[0] ?? null) : null;
  const usual = input.templateKey ? await pickTemplate(input.templateKey, input.language) : null;
  const tpl = usual && (lang?.code === 'english' || lang?.code === 'hinglish') ? await pickTemplate(input.templateKey!, lang.code) : usual;
  if (input.templateKey && !tpl && !input.text) return { status: 'SKIPPED', code: 'NO_TEMPLATE', reason: `Template "${input.templateKey}" is missing or inactive`, attempts: [] };
  const own = tpl && !input.text && !input.dryRun ? await translateTemplate({ body: tpl.body, subject: tpl.subject ?? '' }, lang, { allowEnglish: lang?.code === 'english' && !tpl.key.endsWith('_en') }) : null;
  const text = renderTemplate(input.text ?? own?.body ?? tpl!.body, input.vars).trim();
  // an approved WhatsApp template always delivers its own wording, so that is what the inbox must show
  const waTpl = tpl?.waTemplateName ? tpl : usual;
  const templateText = waTpl ? renderTemplate(waTpl.body, input.vars).trim() : text;
  const subject = renderTemplate(input.subject ?? (own?.subject || tpl?.subject) ?? `${input.vars.companyName ?? 'TravelBit Holidays'} – update`, input.vars);
  if (!text) return { status: 'SKIPPED', code: 'EMPTY', reason: 'Message text is empty', attempts: [] };

  const a = await getSetting('automation');
  const now = new Date();
  let wouldDeferUntil: Date | null = null;
  const defer = (until: Date, code: string) => {
    if (input.dryRun) wouldDeferUntil ??= until; // a dry run reports it instead of waiting
    else throw new DeferError(until, code);
  };

  const quiet = quietDeferral(now, a.quietHours, !!input.urgent, input.respectQuietHours !== false, a.officeHours.timezone);
  if (quiet) defer(quiet, 'QUIET_HOURS');

  const sentToday = await customerAutomationSendsToday(customer.id, now, a.officeHours.timezone);
  const lastIn = async (channel: Channel) => {
    const stored = await lastInboundAt(customer.id, channel);
    const hint = input.inboundHint?.channel === channel ? input.inboundHint.at : null;
    return [stored, hint].filter((d): d is Date => !!d).sort((x, y) => y.getTime() - x.getTime())[0] ?? null;
  };
  const attempts: Attempt[] = [];
  const meta = { automation: true, ...(input.ruleKey ? { rule: input.ruleKey } : {}) };
  const templateName = input.templateKey ?? 'automation';
  /** Files go one by one after the text; a failed file never re-sends the text. */
  const sendFiles = async (send: (f: ChatAttachment) => Promise<{ sent: boolean; reason?: string }>) => {
    const errors: string[] = [];
    for (const f of input.files ?? []) {
      const r = await send(f).catch((e: Error) => ({ sent: false, reason: e.message }));
      if (!r.sent) errors.push(`${f.filename}: ${r.reason ?? 'not sent'}`);
    }
    return errors.length ? { fileErrors: errors } : {};
  };

  for (const channel of [...new Set(input.channels)]) {
    const skip = (code: string, reason: string, fallbackUrl?: string) => attempts.push({ channel, status: 'SKIPPED', code, reason, fallbackUrl });

    if (channel === 'MESSENGER' && !a.messenger.autoSend) {
      skip('PAUSED', 'Automatic Facebook messages are switched off (Automations → Settings)');
      continue;
    }

    // Rate caps (global WhatsApp cap only applies to WhatsApp)
    const capped = rateDeferral({
      category: input.category,
      urgent: !!input.urgent,
      channel,
      customerSentToday: sentToday,
      maxPerCustomerPerDay: input.reply ? 0 : a.rateLimits.maxOutboundPerCustomerPerDay,
      globalWhatsAppLastHour: channel === 'WHATSAPP' ? await globalWhatsAppAutomationLastHour(now) : 0,
      maxGlobalWhatsAppPerHour: a.rateLimits.maxGlobalWhatsAppPerHour,
      now,
      tz: a.officeHours.timezone,
    });
    if (capped) defer(capped.until, capped.code);

    if (channel === 'WHATSAPP') {
      const to = customer.whatsapp || customer.phone;
      if (!to) {
        skip('NO_PHONE', 'Customer has no phone / WhatsApp number');
        continue;
      }
      if (!(await resolveLine())) {
        skip('NOT_CONNECTED', 'WhatsApp Cloud API not connected', waMeLink(to, text));
        continue;
      }
      const win = windowState(await lastIn('WHATSAPP'), now);
      const plan = planChannelSend('WHATSAPP', win.open, waTpl?.waTemplateName);
      if (plan.mode === 'SKIP') {
        skip(plan.code, plan.reason, waMeLink(to, text));
        continue;
      }
      if (input.dryRun) {
        attempts.push({ channel, status: 'DRY_RUN', mode: plan.mode });
        return { status: 'DRY_RUN', channel, preview: text, wouldDeferUntil: wouldDeferUntil ? formatIST(wouldDeferUntil) : undefined, attempts };
      }
      const r =
        plan.mode === 'TEMPLATE'
          ? await sendWhatsAppTemplateToCustomer(customer, plan.templateName, waTpl!.waLanguage, templateVarOrder(waTpl!.body).map((k) => input.vars[k] || '-'), templateText, { templateName, meta })
          : await sendWhatsAppToCustomer(customer, text, { templateName, meta, ...(input.pdf ? { pdf: await input.pdf() } : {}) });
      attempts.push({ channel, status: r.sent ? 'SENT' : 'NOT_SENT', reason: r.reason, fallbackUrl: r.fallbackUrl, messageId: r.messageId, mode: plan.mode });
      if (r.sent) {
        const files = plan.mode === 'FREEFORM' ? await sendFiles((f) => sendWhatsAppToCustomer(customer, '', { attachment: f, templateName, meta })) : {};
        return { status: 'SENT', channel, messageId: r.messageId, preview: plan.mode === 'TEMPLATE' ? templateText : text, attempts, ...files };
      }
      continue;
    }

    if (channel === 'EMAIL') {
      if (!customer.email) {
        skip('NO_EMAIL', 'Customer has no email address');
        continue;
      }
      if (!(await emailConnected())) {
        skip('NOT_CONNECTED', 'The official email account is not connected', `mailto:${customer.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`);
        continue;
      }
      if (input.dryRun) {
        attempts.push({ channel, status: 'DRY_RUN', mode: 'FREEFORM' });
        return { status: 'DRY_RUN', channel, preview: text, wouldDeferUntil: wouldDeferUntil ? formatIST(wouldDeferUntil) : undefined, attempts };
      }
      const pdf = input.pdf ? await input.pdf() : null;
      const mailFiles = [...(pdf ? [{ filename: pdf.filename, content: pdf.buffer }] : []), ...(input.files ?? []).map((f) => ({ filename: f.filename, content: f.buffer }))];
      const r = await sendEmailToCustomer(customer, subject, text, { templateName, meta, ...(mailFiles.length ? { attachments: mailFiles } : {}) });
      attempts.push({ channel, status: r.sent ? 'SENT' : 'NOT_SENT', reason: r.reason, fallbackUrl: r.fallbackUrl, messageId: r.messageId, mode: 'FREEFORM' });
      if (r.sent) return { status: 'SENT', channel, messageId: r.messageId, preview: text, attempts };
      continue;
    }

    if (channel === 'INSTAGRAM' || channel === 'MESSENGER') {
      const conv = await prisma.conversation.findUnique({ where: { customerId_channel: { customerId: customer.id, channel } } });
      if (!conv?.externalId) {
        skip('NO_CHAT', `Customer has no ${channel === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} chat`);
        continue;
      }
      const connected = !!(await getConnected('meta_leads')) && (channel === 'MESSENGER' || !!(await getConnected('instagram')));
      if (!connected) {
        skip('NOT_CONNECTED', `${channel === 'INSTAGRAM' ? 'Instagram' : 'Facebook Page'} not connected`);
        continue;
      }
      const win = windowState(await lastIn(channel), now);
      const plan = planChannelSend(channel, win.open);
      if (plan.mode === 'SKIP') {
        skip(plan.code, plan.reason);
        continue;
      }
      if (input.dryRun) {
        attempts.push({ channel, status: 'DRY_RUN', mode: 'FREEFORM' });
        return { status: 'DRY_RUN', channel, preview: text, wouldDeferUntil: wouldDeferUntil ? formatIST(wouldDeferUntil) : undefined, attempts };
      }
      const r = await sendSocialToCustomer(customer.id, channel, text, { templateName, meta });
      attempts.push({ channel, status: r.sent ? 'SENT' : 'NOT_SENT', reason: r.reason, messageId: r.messageId, mode: 'FREEFORM' });
      if (r.sent) return { status: 'SENT', channel, messageId: r.messageId, preview: text, attempts, ...(await sendFiles((f) => sendSocialToCustomer(customer.id, channel, '', { attachment: f, templateName, meta }))) };
      continue;
    }

    skip('UNSUPPORTED', `Channel ${channel} is not supported for automated messages`);
  }

  const failed = attempts.find((x) => x.status === 'NOT_SENT');
  const last = failed ?? attempts[attempts.length - 1];
  if (input.dryRun) {
    // Nothing would have gone out: still a dry run, with the reason it would be skipped.
    return { status: 'SKIPPED', code: last?.code ?? 'NO_CHANNEL', reason: last?.reason ?? 'No channel configured', fallbackUrl: last?.fallbackUrl, preview: text, attempts };
  }
  return {
    status: failed ? 'NOT_SENT' : 'SKIPPED',
    channel: last?.channel,
    code: last?.code ?? (failed ? 'PROVIDER_REJECTED' : 'NO_CHANNEL'),
    reason: last?.reason ?? 'No channel available',
    fallbackUrl: attempts.find((x) => x.fallbackUrl)?.fallbackUrl,
    preview: text,
    attempts,
  };
}
