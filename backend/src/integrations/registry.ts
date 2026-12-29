import { prisma } from '../lib/prisma';
import { decrypt, encrypt } from '../lib/crypto';
import { env } from '../config/env';

export type Provider = 'meta_app' | 'whatsapp' | 'whatsapp2' | 'meta_leads' | 'instagram' | 'smtp' | 'gmail' | 'automation' | 'claude';

type FieldDef = { key: string; label: string; secret?: boolean; optional?: boolean };

/**
 * One Meta app covers WhatsApp, Messenger, Instagram and Lead Ads: its App secret, webhook
 * verify token and System-user token live in `meta_app`, and the channel entries fall back
 * to them. The per-channel token/secret fields stay (optional) for setups that use separate apps.
 */
const waFields = (n: string): FieldDef[] => [
  { key: 'phoneNumberId', label: `Phone number ID (${n})` },
  { key: 'businessAccountId', label: 'WhatsApp Business Account ID' },
  { key: 'displayNumber', label: 'Display number (e.g. +91 98XXXXXXXX)', optional: true },
  { key: 'accessToken', label: 'Access token (blank = use the Meta app token)', secret: true, optional: true },
  { key: 'appSecret', label: 'App secret (blank = use the Meta app secret)', secret: true, optional: true },
  { key: 'verifyToken', label: 'Webhook verify token (blank = use the Meta app one)', secret: true, optional: true },
];

/** Fields each provider needs. `secret: true` fields are never returned to the browser. */
export const PROVIDER_FIELDS: Record<Provider, FieldDef[]> = {
  meta_app: [
    { key: 'appId', label: 'App ID' },
    { key: 'appSecret', label: 'App secret', secret: true },
    { key: 'verifyToken', label: 'Webhook verify token (any text you choose)', secret: true },
    { key: 'systemUserToken', label: 'System user access token (never expires)', secret: true },
    { key: 'embeddedSignupConfigId', label: "Embedded Signup configuration ID (for 'Connect WhatsApp Business app')", optional: true },
    // Meta refuses WhatsApp Business app signup for numbers owned by the same business as the app.
    // These three name a second app (another Tech Provider business) used only for that signup.
    { key: 'waSignupAppId', label: 'WhatsApp signup app ID (only if a second app connects the number)', optional: true },
    { key: 'waSignupAppSecret', label: 'WhatsApp signup app secret', secret: true, optional: true },
    { key: 'waSignupConfigId', label: 'WhatsApp signup configuration ID', optional: true },
  ],
  whatsapp: waFields('number 1'),
  whatsapp2: waFields('number 2'),
  meta_leads: [
    { key: 'pageId', label: 'Facebook Page ID' },
    { key: 'pageAccessToken', label: 'Page access token (blank = fetched with the System user token)', secret: true, optional: true },
    { key: 'appSecret', label: 'App secret (blank = use the Meta app secret)', secret: true, optional: true },
    { key: 'verifyToken', label: 'Webhook verify token (blank = use the Meta app one)', secret: true, optional: true },
  ],
  instagram: [
    { key: 'igAccountId', label: 'Instagram account ID (professional account linked to the Page)' },
    { key: 'username', label: 'Instagram username', optional: true },
  ],
  smtp: [
    { key: 'host', label: 'SMTP host' },
    { key: 'port', label: 'Port' },
    { key: 'secure', label: 'Use TLS (true/false)', optional: true },
    { key: 'user', label: 'Username' },
    { key: 'pass', label: 'Password / app password', secret: true },
    { key: 'from', label: 'From address (e.g. TravelBit Holidays <info@travelbitholidays.co>)' },
  ],
  gmail: [
    { key: 'host', label: 'SMTP host (smtp.gmail.com)' },
    { key: 'port', label: 'Port (587 or 465)' },
    { key: 'secure', label: 'Use TLS (true for 465, false for 587)', optional: true },
    { key: 'user', label: 'Email address (e.g. travelbitholidays@gmail.com)' },
    { key: 'pass', label: 'App password', secret: true },
    { key: 'from', label: 'From address (e.g. TravelBit Holidays <travelbitholidays@gmail.com>)' },
  ],
  automation: [
    { key: 'geminiApiKey', label: 'Gemini API Key (optional: AI lead filter, scoring, reply copilot, draft quotes, attachment reading)', secret: true, optional: true },
    { key: 'inboundSecret', label: 'Webhook secret (for FastAPI / n8n X-TB-Webhook-Secret)', secret: true, optional: true },
    { key: 'verifyUrl', label: 'Lead Verification URL (FastAPI / n8n POST endpoint, optional)', optional: true },
    { key: 'outboundUrl', label: 'Outbound n8n / FastAPI Webhook URL (optional)', optional: true },
  ],
  claude: [
    { key: 'apiKey', label: 'Claude API key (sk-ant-…, from platform.claude.com)', secret: true },
    { key: 'model', label: 'Model (blank = claude-opus-5-6)', optional: true },
  ],
};

export const WHATSAPP_LINES = ['whatsapp', 'whatsapp2'] as const;
export type WhatsAppLine = (typeof WHATSAPP_LINES)[number];
export const EMAIL_ACCOUNTS = ['smtp', 'gmail'] as const;
export type EmailAccount = (typeof EMAIL_ACCOUNTS)[number];

export const PROVIDERS = Object.keys(PROVIDER_FIELDS) as Provider[];

export async function getCredentials<T = Record<string, string>>(provider: Provider): Promise<{ config: T; status: string } | null> {
  const row = await prisma.integrationCredential.findUnique({ where: { provider } });
  if (!row) return null;
  try {
    return { config: JSON.parse(decrypt(row.configEnc)) as T, status: row.status };
  } catch {
    return null;
  }
}

/** Returns credentials only when the integration has been verified as connected. */
export async function getConnected<T = Record<string, string>>(provider: Provider): Promise<T | null> {
  const c = await getCredentials<T>(provider);
  return c && c.status === 'CONNECTED' ? c.config : null;
}

export async function saveCredentials(provider: Provider, config: Record<string, string>, opts: { remove?: string[] } = {}) {
  const existing = await getCredentials(provider);
  // empty secret fields keep the previously stored value
  const merged: Record<string, string> = { ...(existing?.config || {}) };
  for (const k of opts.remove ?? []) delete merged[k];
  for (const [k, v] of Object.entries(config)) if (v !== undefined && v !== '') merged[k] = String(v);
  await prisma.integrationCredential.upsert({
    where: { provider },
    create: { provider, configEnc: encrypt(JSON.stringify(merged)), status: 'NOT_CONNECTED' },
    update: { configEnc: encrypt(JSON.stringify(merged)), status: 'NOT_CONNECTED', lastError: null },
  });
  return merged;
}

export async function setStatus(provider: Provider, ok: boolean, error?: string) {
  // updateMany: verifying before any credentials were saved is a no-op, not a 404
  await prisma.integrationCredential.updateMany({
    where: { provider },
    data: { status: ok ? 'CONNECTED' : 'ERROR', lastVerifiedAt: new Date(), lastError: ok ? null : (error || 'Verification failed').slice(0, 500) },
  });
}

/** Safe view for the Settings page: secrets are masked. */
export async function publicView() {
  const rows = await prisma.integrationCredential.findMany();
  return PROVIDERS.map((p) => {
    const row = rows.find((r) => r.provider === p);
    let cfg: Record<string, string> = {};
    if (row) {
      try {
        cfg = JSON.parse(decrypt(row.configEnc));
      } catch {
        cfg = {};
      }
    }
    const fields = PROVIDER_FIELDS[p].map((f) => ({
      ...f,
      value: f.secret ? (cfg[f.key] ? '••••••' + String(cfg[f.key]).slice(-4) : '') : cfg[f.key] || '',
      isSet: !!cfg[f.key],
    }));
    return { provider: p, status: row?.status || 'NOT_CONNECTED', lastVerifiedAt: row?.lastVerifiedAt, lastError: row?.lastError, fields };
  });
}

export interface MetaAppConfig {
  appId?: string;
  appSecret?: string;
  verifyToken?: string;
  systemUserToken?: string;
  embeddedSignupConfigId?: string;
  waSignupAppId?: string;
  waSignupAppSecret?: string;
  waSignupConfigId?: string;
}

/** Every App secret configured anywhere: a webhook is genuine if it is signed with any of them. */
export async function metaAppSecrets(): Promise<string[]> {
  const rows = await Promise.all((['meta_app', 'whatsapp', 'whatsapp2', 'meta_leads'] as Provider[]).map((p) => getCredentials<{ appSecret?: string }>(p)));
  const signupSecret = (rows[0]?.config as MetaAppConfig | undefined)?.waSignupAppSecret;
  return [...new Set([...rows.map((r) => r?.config.appSecret), signupSecret].filter((s): s is string => !!s))];
}

/** Every webhook verify token configured anywhere (plus the legacy env one). */
export async function metaVerifyTokens(): Promise<string[]> {
  const rows = await Promise.all((['meta_app', 'whatsapp', 'whatsapp2', 'meta_leads'] as Provider[]).map((p) => getCredentials<{ verifyToken?: string }>(p)));
  return [...new Set([...rows.map((r) => r?.config.verifyToken), env.WHATSAPP_VERIFY_TOKEN].filter((s): s is string => !!s))];
}
