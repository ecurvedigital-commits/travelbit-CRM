import { prisma } from '../lib/prisma';
import { decrypt, encrypt } from '../lib/crypto';

export type Provider = 'whatsapp' | 'smtp' | 'razorpay' | 'ivr' | 'recaptcha' | 'google_ads' | 'meta_leads';

/** Fields each provider needs. `secret: true` fields are never returned to the browser. */
export const PROVIDER_FIELDS: Record<Provider, { key: string; label: string; secret?: boolean; optional?: boolean }[]> = {
  whatsapp: [
    { key: 'phoneNumberId', label: 'Phone number ID' },
    { key: 'businessAccountId', label: 'WhatsApp Business Account ID' },
    { key: 'accessToken', label: 'Permanent access token', secret: true },
    { key: 'appSecret', label: 'App secret (webhook signature)', secret: true },
    { key: 'verifyToken', label: 'Webhook verify token', secret: true },
    { key: 'displayNumber', label: 'Display number', optional: true },
  ],
  smtp: [
    { key: 'host', label: 'SMTP host' },
    { key: 'port', label: 'Port' },
    { key: 'secure', label: 'Use TLS (true/false)', optional: true },
    { key: 'user', label: 'Username' },
    { key: 'pass', label: 'Password / app password', secret: true },
    { key: 'from', label: 'From address (e.g. TravelBit Holidays <info@travelbitholidays.co.in>)' },
  ],
  razorpay: [
    { key: 'keyId', label: 'Key ID' },
    { key: 'keySecret', label: 'Key secret', secret: true },
    { key: 'webhookSecret', label: 'Webhook secret', secret: true },
  ],
  ivr: [
    { key: 'providerName', label: 'IVR provider (Exotel, Knowlarity, MyOperator…)' },
    { key: 'sharedSecret', label: 'Webhook shared secret', secret: true },
  ],
  recaptcha: [
    { key: 'siteKey', label: 'Site key' },
    { key: 'secretKey', label: 'Secret key', secret: true },
    { key: 'minScore', label: 'Minimum score (v3, e.g. 0.5)', optional: true },
  ],
  google_ads: [
    { key: 'customerId', label: 'Google Ads customer ID' },
    { key: 'conversionActionName', label: 'Offline conversion action name' },
  ],
  meta_leads: [
    { key: 'pageId', label: 'Facebook Page ID' },
    { key: 'pageAccessToken', label: 'Page access token', secret: true },
    { key: 'appSecret', label: 'App secret', secret: true },
    { key: 'verifyToken', label: 'Webhook verify token', secret: true },
  ],
};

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

export async function saveCredentials(provider: Provider, config: Record<string, string>) {
  const existing = await getCredentials(provider);
  // empty secret fields keep the previously stored value
  const merged: Record<string, string> = { ...(existing?.config || {}) };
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
