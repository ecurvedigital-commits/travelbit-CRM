/**
 * Daily lead report for the owner: "today N leads came, from these sources, with this status".
 * Sent straight to the owner's email (no approval). It is internal mail, so it goes out even when
 * automations are switched off or in dry-run – only `automation.leadReport.enabled` controls it.
 * Recipients: Settings → Automations → Configuration → Owner lead report emails; when empty, every
 * active admin's email.
 */
import type { EnquirySource, EnquiryStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';
import { env } from '../../config/env';
import { sendEmail } from '../../integrations/email';
import { registerDailyScan } from './daily';
import { usersWithRoles } from './staff';
import { IST, addDaysToKey, dateKey, zonedToUtc } from './time';

export const SOURCE_LABEL: Record<EnquirySource, string> = {
  WEBSITE_FORM: 'Website form',
  WHATSAPP: 'WhatsApp',
  WHATSAPP_CLICK: 'WhatsApp click',
  CALL: 'Phone call',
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
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const countBy = <T extends string>(xs: T[]) => {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

export interface LeadRow {
  code: string;
  name: string;
  source: string;
  status: string;
  tier: string | null;
  destination: string | null;
  assignedTo: string | null;
  time: string;
}

export async function buildLeadReport(now = new Date()) {
  const a = await getSetting('automation');
  const company = await getSetting('company');
  const tz = a.officeHours.timezone || IST;
  const today = dateKey(now, tz);
  const from = zonedToUtc(today, '00:00', tz);
  const to = zonedToUtc(addDaysToKey(today, 1), '00:00', tz);
  const leads = await prisma.enquiry.findMany({
    where: { deletedAt: null, isStub: false, createdAt: { gte: from, lt: to } },
    orderBy: { createdAt: 'asc' },
    select: {
      code: true,
      source: true,
      status: true,
      leadTier: true,
      createdAt: true,
      customer: { select: { name: true } },
      destination: { select: { name: true } },
      assignedTo: { select: { name: true } },
    },
  });
  const time = new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true });
  const rows: LeadRow[] = leads.map((l) => ({
    code: l.code,
    name: l.customer?.name ?? '(no name)',
    source: SOURCE_LABEL[l.source as EnquirySource] ?? label(l.source),
    status: label(l.status as EnquiryStatus),
    tier: l.leadTier ?? null,
    destination: l.destination?.name ?? null,
    assignedTo: l.assignedTo?.name ?? null,
    time: time.format(l.createdAt),
  }));
  const bySource = countBy(rows.map((r) => r.source));
  const byStatus = countBy(rows.map((r) => r.status));
  const unassigned = rows.filter((r) => !r.assignedTo).length;
  const link = `${env.APP_URL}/enquiries`;

  const text = [
    `${company.shortName} – leads report for ${today}`,
    '',
    `Total leads today: ${rows.length}`,
    ...(rows.length
      ? [
          '',
          'By source:',
          ...bySource.map(([k, n]) => `• ${k}: ${n}`),
          '',
          'By status:',
          ...byStatus.map(([k, n]) => `• ${k}: ${n}`),
          ...(unassigned ? ['', `Not assigned yet: ${unassigned}`] : []),
          '',
          'All leads:',
          ...rows.map((r) => `• ${r.time} · ${r.code} · ${r.name} · ${r.source} · ${r.status}${r.destination ? ` · ${r.destination}` : ''} · ${r.assignedTo ?? 'unassigned'}`),
        ]
      : ['No new leads came in today.']),
    '',
    `Open the CRM: ${link}`,
  ].join('\n');

  const th = 'style="text-align:left;padding:6px 8px;border-bottom:1px solid #ddd;background:#f4f6f5"';
  const td = 'style="padding:6px 8px;border-bottom:1px solid #eee"';
  const small = (title: string, xs: [string, number][]) =>
    `<h3 style="margin:18px 0 6px">${title}</h3><table style="border-collapse:collapse">${xs.map(([k, n]) => `<tr><td ${td}>${esc(k)}</td><td ${td}><b>${n}</b></td></tr>`).join('')}</table>`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<h2 style="margin:0 0 4px">${esc(company.shortName)} – leads report</h2>
<div style="color:#666">${today}</div>
<p style="font-size:18px">Total leads today: <b>${rows.length}</b>${unassigned ? ` <span style="color:#b45309">(${unassigned} not assigned)</span>` : ''}</p>
${
  rows.length
    ? `${small('By source', bySource)}${small('By status', byStatus)}
<h3 style="margin:18px 0 6px">All leads</h3>
<table style="border-collapse:collapse;width:100%"><tr><th ${th}>Time</th><th ${th}>Lead</th><th ${th}>Customer</th><th ${th}>Source</th><th ${th}>Status</th><th ${th}>Destination</th><th ${th}>Assigned to</th></tr>
${rows.map((r) => `<tr><td ${td}>${esc(r.time)}</td><td ${td}>${esc(r.code)}${r.tier ? ` <small>${esc(r.tier)}</small>` : ''}</td><td ${td}>${esc(r.name)}</td><td ${td}>${esc(r.source)}</td><td ${td}>${esc(r.status)}</td><td ${td}>${esc(r.destination ?? '–')}</td><td ${td}>${esc(r.assignedTo ?? 'Unassigned')}</td></tr>`).join('\n')}
</table>`
    : '<p>No new leads came in today.</p>'
}
<p style="margin-top:18px"><a href="${esc(link)}">Open the CRM</a></p></div>`;

  return {
    date: today,
    subject: `${company.shortName}: ${rows.length} lead${rows.length === 1 ? '' : 's'} today (${today})`,
    text,
    html,
    total: rows.length,
    bySource: Object.fromEntries(bySource),
    byStatus: Object.fromEntries(byStatus),
    leads: rows,
  };
}

export async function leadReportRecipients(): Promise<string[]> {
  const a = await getSetting('automation');
  const own = (a.leadReport?.emails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (own.length) return [...new Set(own)];
  const admins = await usersWithRoles(['ADMIN', 'SUPER_ADMIN']);
  const users = await prisma.user.findMany({ where: { id: { in: admins.map((u) => u.id) } }, select: { email: true } });
  return [...new Set(users.map((u) => u.email.toLowerCase()).filter(Boolean))];
}

export async function sendLeadReport(opts: { now?: Date } = {}) {
  const r = await buildLeadReport(opts.now);
  const to = await leadReportRecipients();
  const results: { to: string; sent: boolean; reason?: string }[] = [];
  for (const email of to) {
    const out = await sendEmail({ to: email, subject: r.subject, text: r.text, html: r.html });
    results.push({ to: email, sent: out.sent, reason: out.sent ? undefined : out.reason });
  }
  return { ...r, recipients: to.length, results, sent: results.filter((x) => x.sent).length };
}

registerDailyScan({
  name: 'owner_lead_report',
  always: true,
  time: async () => {
    const a = await getSetting('automation');
    return a.leadReport?.enabled ? a.leadReport.time : null;
  },
  graceMinutes: 180,
  run: async () => {
    const r = await sendLeadReport();
    if (r.recipients && !r.sent) throw new Error(`Lead report not delivered: ${r.results.map((x) => x.reason).filter(Boolean).join('; ') || 'email failed'}`);
    return `${r.total} leads, emailed ${r.sent}/${r.recipients}`;
  },
});
