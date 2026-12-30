/**
 * Automated End-of-Month Full CRM Report (Option A).
 * Runs on the 1st of every month (default 09:00 IST) via registerDailyScan – covers the entire
 * previous calendar month (e.g. 1 Jan sends 1–31 Dec). It is internal mail, so it runs with
 * `always: true` even when automations are paused or in dry-run.
 *
 * Recipients: Settings → Automations → Configuration → Monthly report emails;
 * defaults to `info@travelbitholidays.co.in`.
 */
import fs from 'fs';
import path from 'path';
import type { EnquirySource, EnquiryStatus, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';
import { num, round2 } from '../../lib/money';
import { env } from '../../config/env';
import { sendEmail } from '../../integrations/email';
import { pct, responseStats } from '../reportMath';
import { SOURCE_LABEL } from './leadReport';
import { registerDailyScan } from './daily';
import { IST, zonedParts, zonedToUtc } from './time';

export const DEFAULT_MONTHLY_REPORT_EMAIL = 'info@travelbitholidays.co.in';

const EMAIL_LOGO_CID = 'travelbit-logo';
const EMAIL_LOGO_PATH = path.resolve(__dirname, '../../../assets/travelbit-logo.png');

let cachedLogo: Buffer | null | undefined;
function loadLogoBuffer(): Buffer | null {
  if (cachedLogo !== undefined) return cachedLogo;
  try {
    cachedLogo = fs.existsSync(EMAIL_LOGO_PATH) ? fs.readFileSync(EMAIL_LOGO_PATH) : null;
  } catch {
    cachedLogo = null;
  }
  return cachedLogo;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ACTIVE_BOOKING: Prisma.BookingWhereInput = { deletedAt: null, status: { notIn: ['CANCELLED', 'REFUNDED'] } };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const rs = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const prettyEnum = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const pad2 = (n: number) => String(n).padStart(2, '0');

export interface MonthWindow {
  key: string; // YYYY-MM
  label: string; // e.g. "December 2026"
  startKey: string; // YYYY-MM-01
  endKey: string; // YYYY-MM-lastDay
  from: Date; // inclusive UTC instant of 1st 00:00 in tz
  to: Date; // exclusive UTC instant of next month 1st 00:00 in tz
}

/** Previous calendar month window (or a specific `YYYY-MM`) in the business timezone. */
export function resolveMonthWindow(now = new Date(), tz = IST, month?: string): MonthWindow {
  let year: number;
  let mo: number; // 1-12
  if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    [year, mo] = month.split('-').map(Number);
  } else {
    const p = zonedParts(now, tz);
    year = p.month === 1 ? p.year - 1 : p.year;
    mo = p.month === 1 ? 12 : p.month - 1;
  }
  const nextYear = mo === 12 ? year + 1 : year;
  const nextMo = mo === 12 ? 1 : mo + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMo - 1, 0)).getUTCDate();
  const startKey = `${year}-${pad2(mo)}-01`;
  const endKey = `${year}-${pad2(mo)}-${pad2(lastDay)}`;
  const nextKey = `${nextYear}-${pad2(nextMo)}-01`;
  return {
    key: `${year}-${pad2(mo)}`,
    label: `${MONTH_NAMES[mo - 1]} ${year}`,
    startKey,
    endKey,
    from: zonedToUtc(startKey, '00:00', tz),
    to: zonedToUtc(nextKey, '00:00', tz),
  };
}

export async function buildMonthlyReport(opts: { now?: Date; month?: string } = {}) {
  const a = await getSetting('automation');
  const company = await getSetting('company');
  const { firstResponseSlaMinutes } = await getSetting('sales');
  const tz = a.officeHours.timezone || IST;
  const win = resolveMonthWindow(opts.now ?? new Date(), tz, opts.month);
  const { from, to } = win;

  const [enquiries, quotesSentCount, bookings, payments, refunds, lostGroups, outstandingAgg, outstandingList, allBookingsByCust, staffUsers] = await Promise.all([
    prisma.enquiry.findMany({
      where: { deletedAt: null, isStub: false, createdAt: { gte: from, lt: to } },
      select: {
        source: true,
        status: true,
        assignedToId: true,
        createdAt: true,
        firstResponseAt: true,
        destination: { select: { name: true } },
        package: { select: { name: true } },
        assignedTo: { select: { id: true, name: true } },
      },
    }),
    prisma.quotation.count({ where: { deletedAt: null, sentAt: { gte: from, lt: to } } }),
    prisma.booking.findMany({
      where: { ...ACTIVE_BOOKING, createdAt: { gte: from, lt: to } },
      select: {
        totalAmount: true,
        costAmount: true,
        paxCount: true,
        consultantId: true,
        consultant: { select: { id: true, name: true } },
        package: { select: { name: true, destination: { select: { name: true } } } },
      },
    }),
    prisma.payment.findMany({ where: { isVoid: false, paidAt: { gte: from, lt: to } }, select: { amount: true, mode: true } }),
    prisma.refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: from, lt: to } }, select: { amount: true } }),
    prisma.enquiry.groupBy({
      by: ['lostReason'],
      where: { deletedAt: null, isStub: false, status: { in: ['LOST', 'NOT_INTERESTED'] }, updatedAt: { gte: from, lt: to } },
      _count: true,
    }),
    prisma.booking.aggregate({
      where: { ...ACTIVE_BOOKING, balanceAmount: { gt: 0 } },
      _sum: { balanceAmount: true },
      _count: true,
    }),
    prisma.booking.findMany({
      where: { ...ACTIVE_BOOKING, balanceAmount: { gt: 0 } },
      orderBy: { startDate: 'asc' },
      take: 10,
      select: {
        code: true,
        startDate: true,
        balanceAmount: true,
        customer: { select: { name: true, phone: true } },
        consultant: { select: { name: true } },
      },
    }),
    prisma.booking.groupBy({ by: ['customerId'], where: ACTIVE_BOOKING, _count: true }),
    prisma.user.findMany({
      where: { deletedAt: null, isActive: true, role: { key: { in: ['CONSULTANT', 'SALES_MANAGER'] } } },
      select: { id: true, name: true },
    }),
  ]);

  // ── Leads summary ──
  const totalLeads = enquiries.length;
  const bookedEnquiries = enquiries.filter((e) => e.status === 'BOOKED').length;
  const conversionPct = pct(bookedEnquiries, totalLeads);
  const unassignedLeads = enquiries.filter((e) => !e.assignedToId).length;
  const overallSla = responseStats(enquiries, firstResponseSlaMinutes);

  const bySourceMap = new Map<string, number>();
  const byStatusMap = new Map<string, number>();
  for (const e of enquiries) {
    const sk = SOURCE_LABEL[e.source as EnquirySource] ?? prettyEnum(e.source);
    bySourceMap.set(sk, (bySourceMap.get(sk) ?? 0) + 1);
    const stk = prettyEnum(e.status as EnquiryStatus);
    byStatusMap.set(stk, (byStatusMap.get(stk) ?? 0) + 1);
  }
  const bySource = [...bySourceMap.entries()].sort((x, y) => y[1] - x[1]);
  const byStatus = [...byStatusMap.entries()].sort((x, y) => y[1] - x[1]);

  // ── Bookings & revenue ──
  const totalBookings = bookings.length;
  const totalPax = bookings.reduce((s, b) => s + b.paxCount, 0);
  const revenue = round2(bookings.reduce((s, b) => s + num(b.totalAmount), 0));
  const cost = round2(bookings.reduce((s, b) => s + num(b.costAmount), 0));
  const grossMargin = round2(revenue - cost);
  const marginPct = pct(grossMargin, revenue);

  // ── Collections by mode ──
  const modes = { upi: 0, bank: 0, card: 0, cash: 0, gateway: 0 };
  for (const p of payments) {
    const amt = num(p.amount);
    if (p.mode === 'UPI') modes.upi += amt;
    else if (p.mode === 'BANK_TRANSFER' || p.mode === 'CHEQUE') modes.bank += amt;
    else if (p.mode === 'CARD') modes.card += amt;
    else if (p.mode === 'CASH') modes.cash += amt;
    else modes.gateway += amt;
  }
  const collected = round2(payments.reduce((s, p) => s + num(p.amount), 0));
  const refunded = round2(refunds.reduce((s, r) => s + num(r.amount), 0));
  const netCollected = round2(collected - refunded);
  const outstandingAmount = round2(num(outstandingAgg._sum.balanceAmount));
  const outstandingCount = outstandingAgg._count;

  // ── Consultants / Staff performance ──
  const consultantNames = new Map<string, string>();
  for (const u of staffUsers) consultantNames.set(u.id, u.name);
  for (const e of enquiries) if (e.assignedTo) consultantNames.set(e.assignedTo.id, e.assignedTo.name);
  for (const b of bookings) if (b.consultant) consultantNames.set(b.consultant.id, b.consultant.name);

  const quotesByUser = await prisma.quotation.groupBy({
    by: ['createdById'],
    where: { deletedAt: null, sentAt: { gte: from, lt: to } },
    _count: true,
  });
  const quoteMap = new Map(quotesByUser.map((q) => [q.createdById, q._count]));

  const consultants = [...consultantNames.entries()]
    .map(([id, name]) => {
      const myEnq = enquiries.filter((e) => e.assignedToId === id);
      const myBk = bookings.filter((b) => b.consultantId === id);
      const myBooked = myEnq.filter((e) => e.status === 'BOOKED').length;
      const myRev = round2(myBk.reduce((s, b) => s + num(b.totalAmount), 0));
      const myCost = round2(myBk.reduce((s, b) => s + num(b.costAmount), 0));
      const st = responseStats(myEnq, firstResponseSlaMinutes);
      return {
        name,
        enquiries: myEnq.length,
        quotesSent: quoteMap.get(id) ?? 0,
        booked: myBooked,
        conversion: pct(myBooked, myEnq.length),
        bookings: myBk.length,
        revenue: myRev,
        margin: round2(myRev - myCost),
        avgResponse: st.avgMinutes,
        slaPct: st.slaPct,
      };
    })
    .sort((x, y) => y.revenue - x.revenue || y.enquiries - x.enquiries);

  // ── Top destinations ──
  const destMap = new Map<string, { enquiries: number; bookings: number; pax: number; revenue: number; margin: number }>();
  const getDest = (k: string) => destMap.get(k) ?? { enquiries: 0, bookings: 0, pax: 0, revenue: 0, margin: 0 };
  for (const e of enquiries) {
    const k = e.destination?.name || 'Custom / not specified';
    const m = getDest(k);
    m.enquiries++;
    destMap.set(k, m);
  }
  for (const b of bookings) {
    const k = b.package?.destination.name || 'Custom / not specified';
    const m = getDest(k);
    m.bookings++;
    m.pax += b.paxCount;
    m.revenue += num(b.totalAmount);
    m.margin += num(b.totalAmount) - num(b.costAmount);
    destMap.set(k, m);
  }
  const topDestinations = [...destMap.entries()]
    .map(([name, v]) => ({ name, ...v, revenue: round2(v.revenue), margin: round2(v.margin) }))
    .sort((x, y) => y.revenue - x.revenue || y.enquiries - x.enquiries)
    .slice(0, 10);

  // ── Lost reasons ──
  const lostTotal = lostGroups.reduce((s, g) => s + g._count, 0);
  const lostReasons = lostGroups
    .map((g) => ({ reason: prettyEnum(g.lostReason ?? 'NOT_SPECIFIED'), count: g._count, share: pct(g._count, lostTotal) }))
    .sort((x, y) => y.count - x.count);

  // ── Repeat customers (all-time active bookings) ──
  const totalCustomersWithBookings = allBookingsByCust.length;
  const repeatCustomers = allBookingsByCust.filter((c) => c._count > 1).length;
  const repeatRatePct = pct(repeatCustomers, totalCustomersWithBookings);

  // ── Links & Email Content ──
  const reportsLink = `${env.APP_URL}/reports`;
  const logoBuf = loadLogoBuffer();
  const logoImg = logoBuf
    ? `<img src="cid:${EMAIL_LOGO_CID}" alt="${esc(company.shortName)}" width="44" height="44" style="display:block;width:44px;height:44px;border-radius:10px;background:#ffffff;object-fit:contain;padding:3px" />`
    : '';

  const text = [
    `${company.shortName} – Monthly Full CRM Report (${win.label})`,
    `Period: ${win.startKey} to ${win.endKey}`,
    '',
    'SUMMARY',
    `• Total Enquiries: ${totalLeads}${unassignedLeads ? ` (${unassignedLeads} unassigned)` : ''}`,
    `• Quotes Sent: ${quotesSentCount}`,
    `• Booked Enquiries: ${bookedEnquiries} (${conversionPct}% conversion)`,
    `• Active Bookings Created: ${totalBookings} (${totalPax} travellers)`,
    `• Revenue: ${rs(revenue)} | Gross Margin: ${rs(grossMargin)} (${marginPct}%)`,
    `• Collections: ${rs(collected)} | Refunds: ${rs(refunded)} | Net: ${rs(netCollected)}`,
    `• Current Outstanding Balance: ${rs(outstandingAmount)} (${outstandingCount} bookings)`,
    `• First-response SLA (${firstResponseSlaMinutes} min): ${overallSla.avgMinutes ?? '—'} min avg (${overallSla.slaPct}% within SLA)`,
    `• Repeat Customers (all-time): ${repeatCustomers}/${totalCustomersWithBookings} (${repeatRatePct}%)`,
    '',
    'LEADS BY SOURCE',
    ...(bySource.length ? bySource.map(([k, n]) => `• ${k}: ${n} (${pct(n, totalLeads)}%)`) : ['• None']),
    '',
    'CONSULTANT PERFORMANCE',
    ...(consultants.length
      ? consultants.map((c) => `• ${c.name}: ${c.enquiries} leads · ${c.quotesSent} quotes · ${c.booked} booked (${c.conversion}%) · ${rs(c.revenue)} rev · ${rs(c.margin)} margin · SLA ${c.slaPct}%`)
      : ['• No consultant data']),
    '',
    'COLLECTIONS BY MODE',
    `• UPI: ${rs(modes.upi)} | Bank/Cheque: ${rs(modes.bank)} | Card: ${rs(modes.card)} | Cash: ${rs(modes.cash)} | Gateway: ${rs(modes.gateway)}`,
    '',
    'TOP DESTINATIONS',
    ...(topDestinations.length ? topDestinations.map((d) => `• ${d.name}: ${d.enquiries} leads · ${d.bookings} bookings (${d.pax} pax) · ${rs(d.revenue)} rev`) : ['• None']),
    '',
    ...(lostReasons.length ? ['LOST REASONS', ...lostReasons.map((l) => `• ${l.reason}: ${l.count} (${l.share}%)`), ''] : []),
    `Open full reports in CRM: ${reportsLink}`,
  ].join('\n');

  const th = 'style="text-align:left;padding:7px 8px;background:#f1f5f3;border-bottom:1px solid #d5e0db;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#334155"';
  const thr = 'style="text-align:right;padding:7px 8px;background:#f1f5f3;border-bottom:1px solid #d5e0db;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#334155"';
  const td = 'style="padding:7px 8px;border-bottom:1px solid #edf1ef;font-size:12px;color:#1e293b"';
  const tdr = 'style="padding:7px 8px;border-bottom:1px solid #edf1ef;font-size:12px;color:#1e293b;text-align:right;white-space:nowrap"';
  const kpi = (label: string, val: string, sub?: string) =>
    `<td width="33%" valign="top" style="padding:10px;background:#f7faf8;border:1px solid #e2ebe6;border-radius:8px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#64748b">${esc(label)}</div><div style="margin-top:3px;font-size:17px;font-weight:700;color:#08342c">${esc(val)}</div>${sub ? `<div style="margin-top:2px;font-size:11px;color:#64748b">${esc(sub)}</div>` : ''}</td>`;
  const sectionTitle = (title: string) => `<h3 style="margin:22px 0 8px 0;font-size:14px;font-weight:700;color:#08342c;border-bottom:2px solid #fea116;display:inline-block;padding-bottom:3px">${esc(title)}</h3>`;

  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#eef2f0;font-family:Arial,Helvetica,sans-serif;color:#1e293b">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#eef2f0;padding:20px 10px">
<tr><td align="center">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:740px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #dce5e0">
  <tr><td style="background:#08342c;padding:20px 24px;color:#ffffff">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      ${logoImg ? `<td width="56" valign="middle">${logoImg}</td>` : ''}
      <td valign="middle">
        <div style="font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#fea116;font-weight:700">Monthly Business Report</div>
        <div style="font-size:20px;font-weight:700;margin-top:2px">${esc(company.shortName)} — ${esc(win.label)}</div>
        <div style="font-size:12px;color:#cce3dc;margin-top:2px">${esc(win.startKey)} to ${esc(win.endKey)}</div>
      </td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:20px 24px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="6" border="0" style="margin:0 -6px">
      <tr>
        ${kpi('Enquiries', String(totalLeads), `${bookedEnquiries} booked · ${conversionPct}% conv.${unassignedLeads ? ` · ${unassignedLeads} unassigned` : ''}`)}
        ${kpi('Booking Revenue', rs(revenue), `${totalBookings} bookings · ${totalPax} pax`)}
        ${kpi('Gross Margin', rs(grossMargin), `${marginPct}% margin`)}
      </tr>
      <tr>
        ${kpi('Net Collections', rs(netCollected), `Collected ${rs(collected)} · Refund ${rs(refunded)}`)}
        ${kpi('Outstanding', rs(outstandingAmount), `${outstandingCount} active booking(s)`)}
        ${kpi('1st Response SLA', `${overallSla.slaPct}%`, overallSla.avgMinutes != null ? `Avg ${overallSla.avgMinutes} min (target ${firstResponseSlaMinutes}m)` : 'No response data')}
      </tr>
    </table>

    ${sectionTitle('Consultant / Staff Performance')}
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
      <tr><th ${th}>Consultant</th><th ${thr}>Leads</th><th ${thr}>Quotes</th><th ${thr}>Booked</th><th ${thr}>Conv %</th><th ${thr}>Revenue</th><th ${thr}>Margin</th><th ${thr}>SLA %</th></tr>
      ${
        consultants.length
          ? consultants
              .map(
                (c) =>
                  `<tr><td ${td}><b>${esc(c.name)}</b></td><td ${tdr}>${c.enquiries}</td><td ${tdr}>${c.quotesSent}</td><td ${tdr}>${c.booked}</td><td ${tdr}>${c.conversion}%</td><td ${tdr}>${esc(rs(c.revenue))}</td><td ${tdr}>${esc(rs(c.margin))}</td><td ${tdr}>${c.slaPct}%</td></tr>`,
              )
              .join('')
          : `<tr><td ${td} colspan="8" style="color:#64748b">No consultant activity for this period.</td></tr>`
      }
    </table>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px">
      <tr>
        <td width="49%" valign="top">
          ${sectionTitle('Leads by Source')}
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
            <tr><th ${th}>Source</th><th ${thr}>Leads</th><th ${thr}>Share</th></tr>
            ${bySource.length ? bySource.map(([k, n]) => `<tr><td ${td}>${esc(k)}</td><td ${tdr}>${n}</td><td ${tdr}>${pct(n, totalLeads)}%</td></tr>`).join('') : `<tr><td ${td} colspan="3">None</td></tr>`}
          </table>
        </td>
        <td width="2%"></td>
        <td width="49%" valign="top">
          ${sectionTitle('Leads by Status')}
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
            <tr><th ${th}>Status</th><th ${thr}>Leads</th><th ${thr}>Share</th></tr>
            ${byStatus.length ? byStatus.map(([k, n]) => `<tr><td ${td}>${esc(k)}</td><td ${tdr}>${n}</td><td ${tdr}>${pct(n, totalLeads)}%</td></tr>`).join('') : `<tr><td ${td} colspan="3">None</td></tr>`}
          </table>
        </td>
      </tr>
    </table>

    ${sectionTitle('Collections by Payment Mode')}
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
      <tr><th ${thr}>UPI</th><th ${thr}>Bank / Cheque</th><th ${thr}>Card</th><th ${thr}>Cash</th><th ${thr}>Gateway</th><th ${thr}>Refunds</th><th ${thr}>Net</th></tr>
      <tr>
        <td ${tdr}>${esc(rs(modes.upi))}</td>
        <td ${tdr}>${esc(rs(modes.bank))}</td>
        <td ${tdr}>${esc(rs(modes.card))}</td>
        <td ${tdr}>${esc(rs(modes.cash))}</td>
        <td ${tdr}>${esc(rs(modes.gateway))}</td>
        <td ${tdr}>${esc(rs(refunded))}</td>
        <td ${tdr}><b>${esc(rs(netCollected))}</b></td>
      </tr>
    </table>

    ${sectionTitle('Top Destinations')}
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
      <tr><th ${th}>Destination</th><th ${thr}>Leads</th><th ${thr}>Bookings</th><th ${thr}>Pax</th><th ${thr}>Revenue</th><th ${thr}>Margin</th></tr>
      ${
        topDestinations.length
          ? topDestinations
              .map(
                (d) =>
                  `<tr><td ${td}>${esc(d.name)}</td><td ${tdr}>${d.enquiries}</td><td ${tdr}>${d.bookings}</td><td ${tdr}>${d.pax}</td><td ${tdr}>${esc(rs(d.revenue))}</td><td ${tdr}>${esc(rs(d.margin))}</td></tr>`,
              )
              .join('')
          : `<tr><td ${td} colspan="6">None</td></tr>`
      }
    </table>

    ${
      lostReasons.length
        ? `${sectionTitle('Lost Reasons')}
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
      <tr><th ${th}>Reason</th><th ${thr}>Count</th><th ${thr}>Share</th></tr>
      ${lostReasons.map((l) => `<tr><td ${td}>${esc(l.reason)}</td><td ${tdr}>${l.count}</td><td ${tdr}>${l.share}%</td></tr>`).join('')}
    </table>`
        : ''
    }

    ${
      outstandingList.length
        ? `${sectionTitle('Upcoming Outstanding Balances (Top 10)')}
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
      <tr><th ${th}>Booking</th><th ${th}>Customer</th><th ${th}>Departure</th><th ${th}>Consultant</th><th ${thr}>Balance</th></tr>
      ${outstandingList
        .map(
          (b) =>
            `<tr><td ${td}>${esc(b.code)}</td><td ${td}>${esc(b.customer.name)}</td><td ${td}>${esc(b.startDate.toISOString().slice(0, 10))}</td><td ${td}>${esc(b.consultant?.name ?? '—')}</td><td ${tdr}><b>${esc(rs(num(b.balanceAmount)))}</b></td></tr>`,
        )
        .join('')}
    </table>`
        : ''
    }

    <p style="margin:18px 0 0 0;font-size:12px;color:#475569">
      <b>Repeat customers (all-time):</b> ${repeatCustomers} of ${totalCustomersWithBookings} booked customers (${repeatRatePct}%). &nbsp;|&nbsp; <b>Quotations sent this month:</b> ${quotesSentCount}.
    </p>
    <p style="margin:20px 0 0 0">
      <a href="${esc(reportsLink)}" style="display:inline-block;background:#08342c;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 18px;border-radius:8px">Open Full Reports in CRM</a>
    </p>
  </td></tr>
  <tr><td style="padding:12px 24px;background:#f7faf8;border-top:1px solid #e2ebe6;font-size:11px;color:#64748b">
    Automated monthly report from ${esc(company.shortName)} CRM · Sent on the 1st of each month for the completed previous month.
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

  return {
    month: win.key,
    label: win.label,
    subject: `${company.shortName}: Monthly Full CRM Report — ${win.label}`,
    text,
    html,
    hasLogo: !!logoBuf,
    summary: {
      totalLeads,
      quotesSentCount,
      bookedEnquiries,
      conversionPct,
      totalBookings,
      totalPax,
      revenue,
      grossMargin,
      marginPct,
      collected,
      refunded,
      netCollected,
      outstandingAmount,
      outstandingCount,
      repeatCustomers,
      repeatRatePct,
    },
  };
}

export async function monthlyReportRecipients(): Promise<string[]> {
  const a = await getSetting('automation');
  const own = (a.monthlyReport?.emails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return [...new Set(own.length ? own : [DEFAULT_MONTHLY_REPORT_EMAIL])];
}

export async function sendMonthlyReport(opts: { now?: Date; month?: string } = {}) {
  const r = await buildMonthlyReport(opts);
  const to = await monthlyReportRecipients();
  const logoBuf = loadLogoBuffer();
  const attachments = logoBuf ? [{ filename: 'travelbit-logo.png', content: logoBuf, cid: EMAIL_LOGO_CID, contentDisposition: 'inline' as const }] : undefined;
  const results: { to: string; sent: boolean; reason?: string }[] = [];
  for (const email of to) {
    const out = await sendEmail({ to: email, subject: r.subject, text: r.text, html: r.html, attachments, automated: true });
    results.push({ to: email, sent: out.sent, reason: out.sent ? undefined : out.reason });
  }
  return { ...r, recipients: to.length, results, sent: results.filter((x) => x.sent).length };
}

registerDailyScan({
  name: 'owner_monthly_report',
  always: true,
  time: async () => {
    const a = await getSetting('automation');
    if (!a.monthlyReport?.enabled) return null;
    const tz = a.officeHours.timezone || IST;
    // Runs on the 1st of every month for the complete previous calendar month.
    if (zonedParts(new Date(), tz).day !== 1) return null;
    return a.monthlyReport.time || '09:00';
  },
  graceMinutes: 12 * 60,
  run: async () => {
    const r = await sendMonthlyReport();
    if (r.recipients && !r.sent) throw new Error(`Monthly report not delivered: ${r.results.map((x) => x.reason).filter(Boolean).join('; ') || 'email failed'}`);
    return `${r.label}, emailed ${r.sent}/${r.recipients}`;
  },
});
