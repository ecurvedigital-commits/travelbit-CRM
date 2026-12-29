import { Router } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import type { RoleKey } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { SETTING_DEFAULTS, getAllSettings, setSetting, type SettingKey } from '../lib/settings';
import { audit } from '../lib/audit';
import { disconnectUser } from '../lib/socket';
import { hashPassword } from '../services/auth.service';
import { normalizePhone } from '../lib/phone';
import { sha256 } from '../lib/crypto';
import { serialize } from '../lib/money';
import { ROLE_LABELS, ROLE_PERMISSIONS, PERMISSIONS } from '../config/permissions';
import { BUILTIN_FORMS } from '../services/formMapping';
import { PROVIDERS, PROVIDER_FIELDS, getCredentials, publicView, saveCredentials, setStatus, type Provider } from '../integrations/registry';
import { verifyWhatsApp } from '../integrations/whatsapp';
import { verifySmtp } from '../integrations/email';
import { verifyInstagram, verifyMetaApp, verifyPage } from '../integrations/meta';
import { syncFacebook, syncInstagram, runSyncWithTimeout } from '../integrations/metaSync';
import { syncImapEmails } from '../integrations/emailSync';
import { retryWebhook } from './webhooks.routes';
import { connectCoexistence, embeddedSignupConfig, MetaApiError } from '../integrations/coexistence';
import { logger } from '../lib/logger';
import { automationSettingsSchema } from '../services/automation/settingsSchema';

const r = Router();

// ── Business settings ──
r.get(
  '/',
  requirePermission('settings.read', 'settings.manage'),
  ah(async (_req, res) => {
    res.json(await getAllSettings());
  }),
);

r.put(
  '/:key',
  requirePermission('settings.manage'),
  ah(async (req, res) => {
    const key = req.params.key as SettingKey;
    if (!(key in SETTING_DEFAULTS)) throw notFound('Setting');
    if (typeof req.body !== 'object' || Array.isArray(req.body)) throw badRequest('Body must be an object');
    // keep only keys that exist in the defaults (prevents arbitrary data)
    const allowed = Object.keys(SETTING_DEFAULTS[key]);
    const clean = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    if (key === 'tax') {
      const t = z.object({ gstPct: z.number().min(0).max(28).optional(), tcsPct: z.number().min(0).max(20).optional(), tcsAppliesToInternational: z.boolean().optional() }).parse(clean);
      Object.assign(clean, t);
    }
    if (key === 'sales') z.object({ discountApprovalLimitPct: z.number().min(0).max(100).optional(), enquiryMergeWindowDays: z.number().int().min(0).max(365).optional(), assignmentMode: z.enum(['ROUND_ROBIN', 'DESTINATION_SPECIALIST', 'MANUAL']).optional(), firstResponseSlaMinutes: z.number().int().min(1).max(1440).optional() }).passthrough().parse(clean);
    if (key === 'automation') Object.assign(clean, automationSettingsSchema.parse(clean));
    if (key === 'cancellation' && clean.slabs) z.array(z.object({ minDaysBefore: z.number().int().min(0), chargePct: z.number().min(0).max(100) })).min(1).parse(clean.slabs);
    const value = await setSetting(key, clean as never);
    await audit(req, 'SETTINGS_UPDATED', 'Setting', key, { keys: Object.keys(clean) });
    res.json(value);
  }),
);

// ── Users & roles ──
r.get(
  '/roles',
  requirePermission('user.manage'),
  ah(async (_req, res) => {
    res.json({
      roles: (Object.keys(ROLE_LABELS) as RoleKey[]).map((k) => ({ key: k, label: ROLE_LABELS[k], permissions: ROLE_PERMISSIONS[k] })),
      permissions: PERMISSIONS,
    });
  }),
);

r.get(
  '/users',
  requirePermission('user.manage'),
  ah(async (_req, res) => {
    const users = await prisma.user.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, email: true, phone: true, whatsapp: true, isActive: true, acceptsLeads: true, specialities: true, lastLoginAt: true, createdAt: true, role: { select: { key: true, name: true } }, partnerAgent: { select: { companyName: true } } },
      orderBy: { name: 'asc' },
    });
    res.json(users);
  }),
);

const ROLE = z.enum(['SUPER_ADMIN', 'ADMIN', 'SALES_MANAGER', 'CONSULTANT', 'OPERATIONS', 'ACCOUNTS']);
const userSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email().max(200),
  phone: z.string().max(30).optional().nullable(),
  whatsapp: z.string().max(30).optional().nullable(),
  role: ROLE,
  password: z.string().min(10).max(100).regex(/[A-Za-z]/).regex(/\d/).optional(),
  isActive: z.boolean().optional(),
  acceptsLeads: z.boolean().optional(),
  specialities: z.array(z.string()).optional(),
});

r.post(
  '/users',
  requirePermission('user.manage'),
  validate(userSchema.extend({ password: userSchema.shape.password.unwrap() })),
  ah(async (req, res) => {
    const b = req.body;
    if (b.role === 'SUPER_ADMIN' && req.user!.role !== 'SUPER_ADMIN') throw badRequest('Only a Super Admin can create another Super Admin');
    const role = await prisma.role.findUniqueOrThrow({ where: { key: b.role } });
    const u = await prisma.user.create({
      data: {
        name: b.name,
        email: b.email.toLowerCase(),
        phone: b.phone ? normalizePhone(b.phone) ?? b.phone : null,
        whatsapp: b.whatsapp ? normalizePhone(b.whatsapp) ?? b.whatsapp : null,
        roleId: role.id,
        passwordHash: await hashPassword(b.password),
        acceptsLeads: b.acceptsLeads ?? b.role === 'CONSULTANT',
        specialities: b.specialities ?? [],
      },
    });
    await audit(req, 'USER_CREATED', 'User', u.id, { email: u.email, role: b.role });
    res.status(201).json({ id: u.id });
  }),
);

r.patch(
  '/users/:id',
  requirePermission('user.manage'),
  validate(userSchema.partial()),
  ah(async (req, res) => {
    const b = req.body as Partial<z.infer<typeof userSchema>>;
    const target = await prisma.user.findUnique({ where: { id: req.params.id }, include: { role: true } });
    if (!target) throw notFound('User');
    if ((target.role.key === 'SUPER_ADMIN' || b.role === 'SUPER_ADMIN') && req.user!.role !== 'SUPER_ADMIN') throw badRequest('Only a Super Admin can change Super Admin accounts');
    if (target.id === req.user!.id && (b.isActive === false || (b.role && b.role !== target.role.key))) throw badRequest('You cannot deactivate yourself or change your own role');
    const data: Record<string, unknown> = {};
    for (const k of ['name', 'isActive', 'acceptsLeads', 'specialities'] as const) if (b[k] !== undefined) data[k] = b[k];
    if (b.email) data.email = b.email.toLowerCase();
    if (b.phone !== undefined) data.phone = b.phone ? normalizePhone(b.phone) ?? b.phone : null;
    if (b.whatsapp !== undefined) data.whatsapp = b.whatsapp ? normalizePhone(b.whatsapp) ?? b.whatsapp : null;
    if (b.role) data.roleId = (await prisma.role.findUniqueOrThrow({ where: { key: b.role } })).id;
    if (b.password) data.passwordHash = await hashPassword(b.password);
    await prisma.user.update({ where: { id: target.id }, data });
    if (b.password || b.isActive === false || b.role) {
      await prisma.refreshToken.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
      disconnectUser(target.id);
    }
    await audit(req, 'USER_UPDATED', 'User', target.id, { fields: Object.keys(data).filter((k) => k !== 'passwordHash'), passwordReset: !!b.password });
    res.json({ ok: true });
  }),
);

// ── Message templates ──
const templateSchema = z.object({
  key: z.string().min(2).max(60).regex(/^[a-z0-9_]+$/),
  name: z.string().min(2).max(120),
  channel: z.enum(['WHATSAPP', 'EMAIL', 'SMS']),
  category: z.string().max(60),
  subject: z.string().max(200).optional().nullable(),
  body: z.string().min(1).max(4000),
  waTemplateName: z.string().max(120).optional().nullable(),
  waLanguage: z.string().max(10).optional(),
  isActive: z.boolean().optional(),
});
r.get(
  '/templates',
  requirePermission('settings.read', 'inbox.use'),
  ah(async (_req, res) => res.json(await prisma.messageTemplate.findMany({ orderBy: { name: 'asc' } }))),
);
r.post(
  '/templates',
  requirePermission('settings.manage'),
  validate(templateSchema),
  ah(async (req, res) => res.status(201).json(await prisma.messageTemplate.create({ data: req.body }))),
);
r.patch(
  '/templates/:id',
  requirePermission('settings.manage'),
  validate(templateSchema.partial()),
  ah(async (req, res) => res.json(await prisma.messageTemplate.update({ where: { id: req.params.id }, data: req.body }))),
);

// ── Website forms (field mapping) ──
r.get(
  '/website-forms',
  requirePermission('settings.read', 'settings.manage'),
  ah(async (_req, res) => {
    const rows = await prisma.websiteForm.findMany({ orderBy: { name: 'asc' } });
    const counts = await prisma.enquiry.groupBy({ by: ['formId'], where: { deletedAt: null }, _count: true, _max: { createdAt: true } });
    res.json(rows.map((f) => ({ ...f, enquiries: counts.find((c) => c.formId === f.formKey)?._count ?? 0, lastSubmission: counts.find((c) => c.formId === f.formKey)?._max.createdAt ?? null })));
  }),
);
const formSchema = z.object({
  formKey: z.string().min(2).max(80).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().min(2).max(160),
  pageUrl: z.string().max(300).optional().nullable(),
  kind: z.enum(['ENQUIRY', 'SEARCH_INTENT', 'NEWSLETTER', 'WHATSAPP_CLICK']),
  defaultDestination: z.string().max(80).optional().nullable(),
  fieldMap: z.record(z.enum(['name', 'phone', 'email', 'package', 'destination', 'travelDate', 'travellers', 'departureCity', 'message', 'duration', 'season', 'packageType', 'children'])).default({}),
  isActive: z.boolean().optional(),
});
r.post(
  '/website-forms',
  requirePermission('settings.manage'),
  validate(formSchema),
  ah(async (req, res) => res.status(201).json(await prisma.websiteForm.create({ data: req.body }))),
);
r.patch(
  '/website-forms/:id',
  requirePermission('settings.manage'),
  validate(formSchema.partial()),
  ah(async (req, res) => res.json(await prisma.websiteForm.update({ where: { id: req.params.id }, data: req.body }))),
);
r.get(
  '/website-forms/builtin',
  requirePermission('settings.read', 'settings.manage'),
  ah(async (_req, res) => res.json(BUILTIN_FORMS)),
);

// ── Website API keys (system) ──
r.get(
  '/websites',
  requirePermission('settings.system'),
  ah(async (_req, res) => res.json(await prisma.website.findMany({ select: { id: true, name: true, domain: true, keyPrefix: true, isActive: true, createdAt: true }, orderBy: { createdAt: 'desc' } }))),
);
r.post(
  '/websites',
  requirePermission('settings.system'),
  validate(z.object({ name: z.string().min(2).max(120), domain: z.string().min(3).max(200) })),
  ah(async (req, res) => {
    const key = `tbk_${crypto.randomBytes(24).toString('base64url')}`;
    const w = await prisma.website.create({ data: { ...req.body, keyPrefix: key.slice(0, 10), apiKeyHash: sha256(key) } });
    await audit(req, 'API_KEY_CREATED', 'Website', w.id, { domain: w.domain });
    res.status(201).json({ id: w.id, apiKey: key, note: 'Copy this key now – it is not shown again.' });
  }),
);
r.post(
  '/websites/:id/revoke',
  requirePermission('settings.system'),
  ah(async (req, res) => {
    await prisma.website.update({ where: { id: req.params.id }, data: { isActive: false } });
    await audit(req, 'API_KEY_REVOKED', 'Website', req.params.id);
    res.json({ ok: true });
  }),
);

// ── Integrations (system) ──
// WhatsApp Business app + CRM on the same number (coexistence) via Meta's Embedded Signup popup.
r.get(
  '/integrations/whatsapp-coexistence/config',
  requirePermission('settings.system'),
  ah(async (_req, res) => res.json(await embeddedSignupConfig())),
);
r.post(
  '/integrations/whatsapp-coexistence/connect',
  requirePermission('settings.system'),
  ah(async (req, res) => {
    const body = z
      .object({
        line: z.enum(['whatsapp', 'whatsapp2']),
        code: z.string().min(10).max(2000),
        redirectUri: z.string().url().startsWith('https://').max(300).optional(),
        wabaId: z.string().regex(/^\d{5,30}$/).optional(),
        phoneNumberId: z.string().regex(/^\d{5,30}$/).optional(),
      })
      .parse(req.body);
    try {
      const result = await connectCoexistence(body.line, body);
      await audit(req, 'INTEGRATION_SAVED', 'Integration', body.line, { coexistence: true, ok: result.ok, sync: result.sync });
      res.json(result);
    } catch (e) {
      const reason = (e as Error).message;
      logger.error({ line: body.line, reason, meta: e instanceof MetaApiError ? e.meta : undefined }, 'WhatsApp Business app connect failed');
      throw badRequest(reason);
    }
  }),
);
r.get(
  '/integrations',
  requirePermission('settings.system'),
  ah(async (_req, res) => res.json(await publicView())),
);
r.put(
  '/integrations/:provider',
  requirePermission('settings.system'),
  ah(async (req, res) => {
    const provider = req.params.provider as Provider;
    if (!PROVIDERS.includes(provider)) throw notFound('Integration');
    const allowed = PROVIDER_FIELDS[provider].map((f) => f.key);
    const body = z.record(z.string().max(4000)).parse(req.body);
    const clean = Object.fromEntries(Object.entries(body).filter(([k, v]) => allowed.includes(k) && !String(v).startsWith('••••')));
    await saveCredentials(provider, clean);
    await audit(req, 'INTEGRATION_SAVED', 'Integration', provider, { fields: Object.keys(clean) });
    res.json((await publicView()).find((p) => p.provider === provider));
  }),
);
r.post(
  '/integrations/:provider/verify',
  requirePermission('settings.system'),
  ah(async (req, res) => {
    const provider = req.params.provider as Provider;
    if (!PROVIDERS.includes(provider)) throw notFound('Integration');
    const verifiers: Record<Provider, () => Promise<{ ok: boolean; detail: string }>> = {
      meta_app: verifyMetaApp,
      whatsapp: () => verifyWhatsApp('whatsapp'),
      whatsapp2: () => verifyWhatsApp('whatsapp2'),
      meta_leads: verifyPage,
      instagram: verifyInstagram,
      smtp: () => verifySmtp('smtp'),
      gmail: () => verifySmtp('gmail'),
      automation: async () => {
        const c = await getCredentials<{ geminiApiKey?: string; inboundSecret?: string; outboundUrl?: string }>('automation');
        const hasGemini = !!c?.config.geminiApiKey?.trim();
        const hasSecret = !!c?.config.inboundSecret?.trim();
        if (!hasGemini && !hasSecret) return { ok: false, detail: 'Enter a Gemini API Key or a Webhook secret first' };
        if (c?.config.outboundUrl) {
          try {
            new URL(c.config.outboundUrl);
          } catch {
            return { ok: false, detail: 'Outbound URL must be a valid http(s):// URL' };
          }
        }
        if (hasGemini) {
          try {
            const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(c!.config.geminiApiKey!.trim())}`, {
              signal: AbortSignal.timeout(8_000),
            });
            if (!r.ok) return { ok: false, detail: `Gemini API key invalid (HTTP ${r.status})` };
          } catch {
            return { ok: false, detail: 'Could not reach Gemini API to verify key' };
          }
        }
        const parts = [hasGemini ? 'Gemini AI lead filter ready' : null, hasSecret ? 'FastAPI / n8n webhook ready' : null].filter(Boolean);
        return { ok: true, detail: parts.join(' · ') };
      },
      claude: async () => {
        const c = await getCredentials<{ apiKey?: string; model?: string }>('claude');
        const key = c?.config.apiKey?.trim();
        if (!key) return { ok: false, detail: 'Enter the Claude API key first' };
        const model = c?.config.model?.trim() || 'claude-opus-5-6';
        try {
          const { default: Anthropic } = await import('@anthropic-ai/sdk');
          const m = await new Anthropic({ apiKey: key, maxRetries: 0, timeout: 10_000 }).models.retrieve(model);
          return { ok: true, detail: `Claude ready – ${m.display_name ?? m.id}` };
        } catch (e) {
          const status = (e as { status?: number }).status;
          return { ok: false, detail: status === 401 ? 'Claude API key invalid' : status === 404 ? `Model "${model}" not available for this key` : `Could not reach the Claude API${status ? ` (HTTP ${status})` : ''}` };
        }
      },
    };
    const result = await verifiers[provider]();
    await setStatus(provider, result.ok, result.ok ? undefined : result.detail);
    await audit(req, 'INTEGRATION_VERIFIED', 'Integration', provider, { ok: result.ok });
    res.json(result);
  }),
);
r.post(
  '/integrations/:provider/disconnect',
  requirePermission('settings.system'),
  ah(async (req, res) => {
    const provider = req.params.provider as Provider;
    if (!PROVIDERS.includes(provider)) throw notFound('Integration');
    await prisma.integrationCredential.updateMany({
      where: { provider },
      data: { status: 'NOT_CONNECTED', lastError: null },
    });
    await audit(req, 'INTEGRATION_DISCONNECTED', 'Integration', provider);
    res.json((await publicView()).find((p) => p.provider === provider));
  }),
);
r.post(
  '/integrations/:provider/sync',
  requirePermission('settings.system'),
  ah(async (req, res) => {
    const provider = req.params.provider as Provider;
    if (provider === 'meta_leads' || provider === 'instagram') {
      const result = await runSyncWithTimeout(provider === 'meta_leads' ? syncFacebook : syncInstagram);
      await audit(req, 'INTEGRATION_SYNCED', 'Integration', provider, result);
      return res.json(result);
    }
    if (provider === 'smtp' || provider === 'gmail') {
      const resSync = await syncImapEmails(provider);
      const detail = resSync.fetched
        ? `Checked ${resSync.fetched} new emails: ${resSync.imported} added to the Inbox, ${resSync.newLeads} new leads, ${resSync.skipped} skipped (newsletters, alerts, no-reply, staff or already in CRM).`
        : 'No new emails since the last sync.';
      await audit(req, 'INTEGRATION_SYNCED', 'Integration', provider, { ...resSync });
      return res.json({ ok: true, detail, ...resSync });
    }
    throw notFound('Sync not supported for this integration');
  }),
);

// ── Campaigns (marketing spend for cost per lead) ──
const campaignSchema = z.object({
  name: z.string().min(2).max(160),
  platform: z.enum(['GOOGLE_ADS', 'META', 'INSTAGRAM', 'FACEBOOK', 'OTHER']),
  utmCampaign: z.string().max(200).optional().nullable(),
  startDate: z.coerce.date().optional().nullable(),
  endDate: z.coerce.date().optional().nullable(),
  spend: z.coerce.number().min(0).default(0),
  isActive: z.boolean().optional(),
});
r.get(
  '/campaigns',
  requirePermission('campaign.manage', 'report.read'),
  ah(async (_req, res) => res.json(serialize(await prisma.campaign.findMany({ include: { _count: { select: { enquiries: true } } }, orderBy: { createdAt: 'desc' } })))),
);
r.post(
  '/campaigns',
  requirePermission('campaign.manage'),
  validate(campaignSchema),
  ah(async (req, res) => {
    const c = await prisma.campaign.create({ data: { ...req.body, utmCampaign: req.body.utmCampaign || null } });
    if (c.utmCampaign) await prisma.enquiry.updateMany({ where: { utmCampaign: c.utmCampaign, campaignId: null }, data: { campaignId: c.id } });
    res.status(201).json(serialize(c));
  }),
);
r.patch(
  '/campaigns/:id',
  requirePermission('campaign.manage'),
  validate(campaignSchema.partial()),
  ah(async (req, res) => {
    const c = await prisma.campaign.update({ where: { id: req.params.id }, data: req.body });
    await audit(req, 'CAMPAIGN_UPDATED', 'Campaign', c.id, { spend: req.body.spend });
    res.json(serialize(c));
  }),
);

// ── Audit log & webhook log (system) ──
r.get(
  '/audit-log',
  requirePermission('audit.read'),
  ah(async (req, res) => {
    const items = await prisma.auditLog.findMany({
      where: { ...(req.query.entity ? { entity: String(req.query.entity) } : {}), ...(req.query.action ? { action: String(req.query.action) } : {}) },
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(1000, Number(req.query.limit) || 300),
    });
    res.json(items);
  }),
);
r.get(
  '/webhooks',
  requirePermission('settings.system'),
  ah(async (_req, res) => res.json(await prisma.webhookEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 300, select: { id: true, provider: true, eventId: true, type: true, status: true, signatureValid: true, attempts: true, error: true, createdAt: true, processedAt: true } }))),
);
r.post(
  '/webhooks/:id/retry',
  requirePermission('settings.system'),
  ah(async (req, res) => res.json(await retryWebhook(req.params.id))),
);

export default r;
