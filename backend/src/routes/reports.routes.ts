import { Router, type Request, type Response } from 'express';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ah, badRequest } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { num, round2 } from '../lib/money';
import { sendExport } from '../lib/export';
import { getSetting } from '../lib/settings';
import { audit } from '../lib/audit';
import { costPer, dateRange, pct, responseStats } from '../services/reportMath';
import { createDoc, footer, header, table, toBuffer, rs0 } from '../pdf/brand';

const r = Router();
r.use(requirePermission('report.read'));

type ColType = 'text' | 'number' | 'currency' | 'pct';
interface Col {
  key: string;
  label: string;
  type?: ColType;
}
interface Report {
  title: string;
  columns: Col[];
  rows: Record<string, string | number | null>[];
  summary?: Record<string, string | number | null>;
}

const fmt = (v: unknown, t?: ColType) => {
  if (v === null || v === undefined) return '—';
  if (t === 'currency') return rs0(Number(v));
  if (t === 'pct') return `${v}%`;
  return String(v);
};

async function respond(req: Request, res: Response, report: Report) {
  const format = req.query.format as string | undefined;
  if (!format) return res.json(report);
  await audit(req, 'EXPORT', 'Report', null, { report: report.title, format });
  if (format === 'csv' || format === 'xlsx') {
    return sendExport(
      res,
      format,
      report.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      report.rows,
      report.columns.map((c) => ({ header: c.label, value: (row: Record<string, unknown>) => row[c.key] as string | number })),
    );
  }
  if (format === 'pdf') {
    const company = await getSetting('company');
    const doc = createDoc();
    const { start, end } = dateRange(req.query.from as string, req.query.to as string);
    header(doc, company, report.title, `${start.toLocaleDateString('en-IN')} – ${end.toLocaleDateString('en-IN')}`);
    const width = (doc.page.width - 80) / report.columns.length;
    table(
      doc,
      report.columns.map((c) => ({ label: c.label, width, align: c.type && c.type !== 'text' ? 'right' : 'left' })),
      report.rows.map((row) => report.columns.map((c) => fmt(row[c.key], c.type))),
    );
    footer(doc, company);
    const buf = await toBuffer(doc);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${report.title.replace(/[^a-z0-9]+/gi, '-')}.pdf"`);
    return res.send(buf);
  }
  throw badRequest('format must be csv, xlsx or pdf');
}

const range = (req: Request) => dateRange(req.query.from as string, req.query.to as string, 90);
const activeBooking: Prisma.BookingWhereInput = { deletedAt: null, status: { notIn: ['CANCELLED', 'REFUNDED'] } };

/** Enquiries grouped by any field, with bookings & revenue from those enquiries. */
async function groupedEnquiries(req: Request, key: 'source' | 'formName' | 'sourcePageUrl' | 'utmCampaign' | 'departureCity') {
  const { start, end } = range(req);
  const rows = await prisma.enquiry.findMany({
    where: { deletedAt: null, isStub: false, createdAt: { gte: start, lte: end } },
    select: { [key]: true, status: true, bookings: { where: activeBooking, select: { totalAmount: true, costAmount: true } } } as never,
  });
  const map = new Map<string, { enquiries: number; booked: number; revenue: number }>();
  for (const e of rows as unknown as Record<string, unknown>[]) {
    const k = (e[key] as string) || 'Not specified';
    const m = map.get(k) ?? { enquiries: 0, booked: 0, revenue: 0 };
    m.enquiries++;
    const bookings = e.bookings as { totalAmount: unknown }[];
    if (bookings.length) m.booked++;
    m.revenue += bookings.reduce((s, b) => s + num(b.totalAmount as never), 0);
    map.set(k, m);
  }
  return [...map.entries()].map(([k, v]) => ({ key: k, ...v, conversion: pct(v.booked, v.enquiries), revenue: round2(v.revenue) })).sort((a, b) => b.enquiries - a.enquiries);
}

r.get(
  '/enquiries-by/:dimension',
  ah(async (req, res) => {
    const dims: Record<string, ['source' | 'formName' | 'sourcePageUrl' | 'utmCampaign' | 'departureCity', string]> = {
      source: ['source', 'Source'],
      form: ['formName', 'Website form'],
      page: ['sourcePageUrl', 'Page'],
      campaign: ['utmCampaign', 'UTM campaign'],
      'departure-city': ['departureCity', 'Departure city'],
    };
    const dim = dims[req.params.dimension];
    if (!dim) throw badRequest('Unknown dimension');
    const rows = await groupedEnquiries(req, dim[0]);
    await respond(req, res, {
      title: `Enquiries by ${dim[1].toLowerCase()}`,
      columns: [
        { key: 'key', label: dim[1] },
        { key: 'enquiries', label: 'Enquiries', type: 'number' },
        { key: 'booked', label: 'Booked', type: 'number' },
        { key: 'conversion', label: 'Conversion', type: 'pct' },
        { key: 'revenue', label: 'Revenue', type: 'currency' },
      ],
      rows,
    });
  }),
);

r.get(
  '/campaigns',
  ah(async (req, res) => {
    const { start, end } = range(req);
    const campaigns = await prisma.campaign.findMany({ orderBy: { name: 'asc' } });
    const rows = await Promise.all(
      campaigns.map(async (c) => {
        const where: Prisma.EnquiryWhereInput = { deletedAt: null, isStub: false, createdAt: { gte: start, lte: end }, OR: [{ campaignId: c.id }, ...(c.utmCampaign ? [{ utmCampaign: c.utmCampaign }] : [])] };
        const [leads, bookings] = await Promise.all([
          prisma.enquiry.count({ where }),
          prisma.booking.aggregate({ where: { ...activeBooking, enquiry: where }, _count: true, _sum: { totalAmount: true } }),
        ]);
        const spend = num(c.spend);
        const revenue = num(bookings._sum.totalAmount);
        return { campaign: c.name, platform: c.platform, spend, leads, cpl: costPer(spend, leads), bookings: bookings._count, cpb: costPer(spend, bookings._count), revenue, roas: spend > 0 ? round2(revenue / spend) : null };
      }),
    );
    await respond(req, res, {
      title: 'Campaign cost per lead and per booking',
      columns: [
        { key: 'campaign', label: 'Campaign' },
        { key: 'platform', label: 'Platform' },
        { key: 'spend', label: 'Spend', type: 'currency' },
        { key: 'leads', label: 'Leads', type: 'number' },
        { key: 'cpl', label: 'Cost / lead', type: 'currency' },
        { key: 'bookings', label: 'Bookings', type: 'number' },
        { key: 'cpb', label: 'Cost / booking', type: 'currency' },
        { key: 'revenue', label: 'Revenue', type: 'currency' },
        { key: 'roas', label: 'ROAS (x)', type: 'number' },
      ],
      rows,
    });
  }),
);

r.get(
  '/consultants',
  ah(async (req, res) => {
    const { start, end } = range(req);
    const { firstResponseSlaMinutes } = await getSetting('sales');
    const users = await prisma.user.findMany({ where: { deletedAt: null, role: { key: { in: ['CONSULTANT', 'SALES_MANAGER'] } } }, select: { id: true, name: true } });
    const rows = await Promise.all(
      users.map(async (u) => {
        const where: Prisma.EnquiryWhereInput = { deletedAt: null, isStub: false, assignedToId: u.id, createdAt: { gte: start, lte: end } };
        const [list, quotes, bookings] = await Promise.all([
          prisma.enquiry.findMany({ where, select: { createdAt: true, firstResponseAt: true, status: true } }),
          prisma.quotation.count({ where: { enquiry: where, sentAt: { not: null } } }),
          prisma.booking.aggregate({ where: { ...activeBooking, consultantId: u.id, createdAt: { gte: start, lte: end } }, _count: true, _sum: { totalAmount: true, costAmount: true } }),
        ]);
        const s = responseStats(list, firstResponseSlaMinutes);
        const booked = list.filter((e) => e.status === 'BOOKED').length;
        return {
          consultant: u.name,
          enquiries: list.length,
          quotesSent: quotes,
          booked,
          conversion: pct(booked, list.length),
          bookings: bookings._count,
          revenue: num(bookings._sum.totalAmount),
          margin: round2(num(bookings._sum.totalAmount) - num(bookings._sum.costAmount)),
          avgResponse: s.avgMinutes,
          slaPct: s.slaPct,
        };
      }),
    );
    await respond(req, res, {
      title: 'Conversion by consultant',
      columns: [
        { key: 'consultant', label: 'Consultant' },
        { key: 'enquiries', label: 'Enquiries', type: 'number' },
        { key: 'quotesSent', label: 'Quotes sent', type: 'number' },
        { key: 'booked', label: 'Booked', type: 'number' },
        { key: 'conversion', label: 'Conversion', type: 'pct' },
        { key: 'revenue', label: 'Revenue', type: 'currency' },
        { key: 'margin', label: 'Gross margin', type: 'currency' },
        { key: 'avgResponse', label: 'Avg 1st response (min)', type: 'number' },
        { key: 'slaPct', label: 'Within SLA', type: 'pct' },
      ],
      rows: rows.sort((a, b) => b.revenue - a.revenue),
    });
  }),
);

r.get(
  '/packages',
  ah(async (req, res) => {
    const { start, end } = range(req);
    const by = req.query.by === 'destination' ? 'destination' : 'package';
    const [enquiries, bookings] = await Promise.all([
      prisma.enquiry.findMany({ where: { deletedAt: null, isStub: false, createdAt: { gte: start, lte: end } }, select: { status: true, package: { select: { name: true } }, destination: { select: { name: true } } } }),
      prisma.booking.findMany({ where: { ...activeBooking, createdAt: { gte: start, lte: end } }, select: { totalAmount: true, costAmount: true, paxCount: true, title: true, package: { select: { name: true, destination: { select: { name: true } } } } } }),
    ]);
    const map = new Map<string, { enquiries: number; booked: number; bookings: number; pax: number; revenue: number; cost: number }>();
    const get = (k: string) => map.get(k) ?? { enquiries: 0, booked: 0, bookings: 0, pax: 0, revenue: 0, cost: 0 };
    for (const e of enquiries) {
      const k = (by === 'destination' ? e.destination?.name : e.package?.name) || 'Custom / not specified';
      const m = get(k);
      m.enquiries++;
      if (e.status === 'BOOKED') m.booked++;
      map.set(k, m);
    }
    for (const b of bookings) {
      const k = (by === 'destination' ? b.package?.destination.name : b.package?.name) || 'Custom / not specified';
      const m = get(k);
      m.bookings++;
      m.pax += b.paxCount;
      m.revenue += num(b.totalAmount);
      m.cost += num(b.costAmount);
      map.set(k, m);
    }
    const rows = [...map.entries()].map(([k, v]) => ({
      name: k,
      enquiries: v.enquiries,
      conversion: pct(v.booked, v.enquiries),
      bookings: v.bookings,
      pax: v.pax,
      revenue: round2(v.revenue),
      margin: round2(v.revenue - v.cost),
      marginPct: pct(v.revenue - v.cost, v.revenue),
    }));
    await respond(req, res, {
      title: by === 'destination' ? 'Revenue and margin by destination' : 'Revenue and margin by package',
      columns: [
        { key: 'name', label: by === 'destination' ? 'Destination' : 'Package' },
        { key: 'enquiries', label: 'Enquiries', type: 'number' },
        { key: 'conversion', label: 'Conversion', type: 'pct' },
        { key: 'bookings', label: 'Bookings', type: 'number' },
        { key: 'pax', label: 'Travellers', type: 'number' },
        { key: 'revenue', label: 'Revenue', type: 'currency' },
        { key: 'margin', label: 'Gross margin', type: 'currency' },
        { key: 'marginPct', label: 'Margin %', type: 'pct' },
      ],
      rows: rows.sort((a, b) => b.revenue - a.revenue || b.enquiries - a.enquiries),
    });
  }),
);

r.get(
  '/collections',
  ah(async (req, res) => {
    const { start, end } = range(req);
    const payments = await prisma.payment.findMany({ where: { isVoid: false, paidAt: { gte: start, lte: end } }, select: { amount: true, paidAt: true, mode: true } });
    const refunds = await prisma.refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: start, lte: end } }, select: { amount: true, processedAt: true } });
    const outstanding = await prisma.booking.aggregate({ where: { ...activeBooking, balanceAmount: { gt: 0 } }, _sum: { balanceAmount: true }, _count: true });
    const days = new Map<string, { collected: number; refunded: number; upi: number; bank: number; card: number; cash: number; gateway: number }>();
    const key = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const get = (k: string) => days.get(k) ?? { collected: 0, refunded: 0, upi: 0, bank: 0, card: 0, cash: 0, gateway: 0 };
    for (const p of payments) {
      const k = key(p.paidAt);
      const m = get(k);
      const a = num(p.amount);
      m.collected += a;
      if (p.mode === 'UPI') m.upi += a;
      else if (p.mode === 'BANK_TRANSFER' || p.mode === 'CHEQUE') m.bank += a;
      else if (p.mode === 'CARD') m.card += a;
      else if (p.mode === 'CASH') m.cash += a;
      else m.gateway += a;
      days.set(k, m);
    }
    for (const rf of refunds) {
      const k = key(rf.processedAt!);
      const m = get(k);
      m.refunded += num(rf.amount);
      days.set(k, m);
    }
    const rows = [...days.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([date, v]) => ({ date, ...v, net: round2(v.collected - v.refunded) }));
    const collected = rows.reduce((s, x) => s + x.collected, 0);
    await respond(req, res, {
      title: 'Daily collections',
      columns: [
        { key: 'date', label: 'Date' },
        { key: 'upi', label: 'UPI', type: 'currency' },
        { key: 'bank', label: 'Bank / cheque', type: 'currency' },
        { key: 'card', label: 'Card', type: 'currency' },
        { key: 'cash', label: 'Cash', type: 'currency' },
        { key: 'gateway', label: 'Gateway', type: 'currency' },
        { key: 'collected', label: 'Collected', type: 'currency' },
        { key: 'refunded', label: 'Refunded', type: 'currency' },
        { key: 'net', label: 'Net', type: 'currency' },
      ],
      rows,
      summary: { collected: round2(collected), refunded: round2(rows.reduce((s, x) => s + x.refunded, 0)), outstanding: num(outstanding._sum.balanceAmount), outstandingBookings: outstanding._count },
    });
  }),
);

r.get(
  '/outstanding',
  ah(async (req, res) => {
    const items = await prisma.booking.findMany({
      where: { ...activeBooking, balanceAmount: { gt: 0 } },
      select: { code: true, title: true, startDate: true, totalAmount: true, paidAmount: true, balanceAmount: true, customer: { select: { name: true, phone: true } }, consultant: { select: { name: true } } },
      orderBy: { startDate: 'asc' },
    });
    const today = Date.now();
    await respond(req, res, {
      title: 'Outstanding balances',
      columns: [
        { key: 'code', label: 'Booking' },
        { key: 'customer', label: 'Customer' },
        { key: 'phone', label: 'Phone' },
        { key: 'startDate', label: 'Departure' },
        { key: 'daysToDeparture', label: 'Days to go', type: 'number' },
        { key: 'total', label: 'Total', type: 'currency' },
        { key: 'paid', label: 'Paid', type: 'currency' },
        { key: 'balance', label: 'Balance', type: 'currency' },
        { key: 'consultant', label: 'Consultant' },
      ],
      rows: items.map((b) => ({
        code: b.code,
        customer: b.customer.name,
        phone: b.customer.phone,
        startDate: b.startDate.toISOString().slice(0, 10),
        daysToDeparture: Math.ceil((b.startDate.getTime() - today) / 86_400_000),
        total: num(b.totalAmount),
        paid: num(b.paidAmount),
        balance: num(b.balanceAmount),
        consultant: b.consultant?.name ?? null,
      })),
    });
  }),
);

r.get(
  '/response-sla',
  ah(async (req, res) => {
    const { start, end } = range(req);
    const { firstResponseSlaMinutes } = await getSetting('sales');
    const list = await prisma.enquiry.findMany({ where: { deletedAt: null, isStub: false, createdAt: { gte: start, lte: end } }, select: { createdAt: true, firstResponseAt: true, source: true } });
    const all = responseStats(list, firstResponseSlaMinutes);
    const sources = [...new Set(list.map((l) => l.source))];
    const rows = sources.map((s) => {
      const st = responseStats(
        list.filter((l) => l.source === s),
        firstResponseSlaMinutes,
      );
      return { source: s, enquiries: st.responded + st.pending, responded: st.responded, avgMinutes: st.avgMinutes, medianMinutes: st.medianMinutes, slaPct: st.slaPct };
    });
    await respond(req, res, {
      title: `First-response SLA (target ${firstResponseSlaMinutes} min)`,
      columns: [
        { key: 'source', label: 'Source' },
        { key: 'enquiries', label: 'Enquiries', type: 'number' },
        { key: 'responded', label: 'Responded', type: 'number' },
        { key: 'avgMinutes', label: 'Avg (min)', type: 'number' },
        { key: 'medianMinutes', label: 'Median (min)', type: 'number' },
        { key: 'slaPct', label: 'Within SLA', type: 'pct' },
      ],
      rows,
      summary: { avgMinutes: all.avgMinutes, medianMinutes: all.medianMinutes, slaPct: all.slaPct, ...Object.fromEntries(Object.entries(all.buckets)) },
    });
  }),
);

r.get(
  '/lost-reasons',
  ah(async (req, res) => {
    const { start, end } = range(req);
    const g = await prisma.enquiry.groupBy({ by: ['lostReason'], where: { deletedAt: null, status: { in: ['LOST', 'NOT_INTERESTED'] }, updatedAt: { gte: start, lte: end } }, _count: true });
    const total = g.reduce((s, x) => s + x._count, 0);
    await respond(req, res, {
      title: 'Lost-reason analysis',
      columns: [
        { key: 'reason', label: 'Reason' },
        { key: 'count', label: 'Enquiries', type: 'number' },
        { key: 'share', label: 'Share', type: 'pct' },
      ],
      rows: g.map((x) => ({ reason: (x.lostReason ?? 'NOT_SPECIFIED').replace(/_/g, ' '), count: x._count, share: pct(x._count, total) })).sort((a, b) => b.count - a.count),
    });
  }),
);

r.get(
  '/char-dham-season',
  ah(async (req, res) => {
    const year = Number(req.query.year) || new Date().getFullYear();
    const seasons = await prisma.yatraSeason.findMany({ where: { year } });
    const from = seasons.length ? new Date(Math.min(...seasons.map((s) => s.openingDate.getTime()))) : new Date(Date.UTC(year, 3, 1));
    const to = seasons.length ? new Date(Math.max(...seasons.map((s) => s.closingDate.getTime()))) : new Date(Date.UTC(year, 10, 30));
    const charDham = await prisma.destination.findUnique({ where: { slug: 'char-dham' } });
    const bookings = await prisma.booking.findMany({
      where: { ...activeBooking, startDate: { gte: from, lte: to }, OR: [{ package: { destinationId: charDham?.id ?? '__none__' } }, { enquiry: { destinationId: charDham?.id ?? '__none__' } }] },
      select: { startDate: true, paxCount: true, totalAmount: true, costAmount: true, services: { select: { type: true, status: true } } },
    });
    const months = new Map<string, { bookings: number; pax: number; revenue: number; margin: number; helicopter: number; darshan: number }>();
    for (const b of bookings) {
      const k = b.startDate.toISOString().slice(0, 7);
      const m = months.get(k) ?? { bookings: 0, pax: 0, revenue: 0, margin: 0, helicopter: 0, darshan: 0 };
      m.bookings++;
      m.pax += b.paxCount;
      m.revenue += num(b.totalAmount);
      m.margin += num(b.totalAmount) - num(b.costAmount);
      m.helicopter += b.services.filter((s) => s.type === 'HELICOPTER' && s.status !== 'CANCELLED').length;
      m.darshan += b.services.filter((s) => s.type === 'DARSHAN_PASS' && s.status !== 'CANCELLED').length;
      months.set(k, m);
    }
    await respond(req, res, {
      title: `Char Dham season ${year}`,
      columns: [
        { key: 'month', label: 'Month' },
        { key: 'bookings', label: 'Departures', type: 'number' },
        { key: 'pax', label: 'Pilgrims', type: 'number' },
        { key: 'helicopter', label: 'Helicopter tickets', type: 'number' },
        { key: 'darshan', label: 'Darshan passes', type: 'number' },
        { key: 'revenue', label: 'Revenue', type: 'currency' },
        { key: 'margin', label: 'Gross margin', type: 'currency' },
      ],
      rows: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, ...v, revenue: round2(v.revenue), margin: round2(v.margin) })),
      summary: { seasonOpens: from.toISOString().slice(0, 10), seasonCloses: to.toISOString().slice(0, 10), shrinesConfigured: seasons.length },
    });
  }),
);

r.get(
  '/repeat-customers',
  ah(async (req, res) => {
    const g = await prisma.booking.groupBy({ by: ['customerId'], where: activeBooking, _count: true, _sum: { totalAmount: true } });
    const customers = g.length;
    const repeat = g.filter((x) => x._count > 1);
    const top = await prisma.customer.findMany({ where: { id: { in: repeat.map((x) => x.customerId) } }, select: { id: true, name: true, phone: true, city: true } });
    await respond(req, res, {
      title: 'Repeat customers',
      columns: [
        { key: 'name', label: 'Customer' },
        { key: 'phone', label: 'Phone' },
        { key: 'city', label: 'City' },
        { key: 'bookings', label: 'Bookings', type: 'number' },
        { key: 'value', label: 'Total value', type: 'currency' },
      ],
      rows: repeat
        .map((x) => {
          const c = top.find((t) => t.id === x.customerId);
          return { name: c?.name ?? '', phone: c?.phone ?? '', city: c?.city ?? '', bookings: x._count, value: num(x._sum.totalAmount) };
        })
        .sort((a, b) => b.bookings - a.bookings || b.value - a.value),
      summary: { customersWithBookings: customers, repeatCustomers: repeat.length, repeatRatePct: pct(repeat.length, customers) },
    });
  }),
);

/**
 * Google Ads offline conversions: CSV in Google's upload template
 * (Parameters:TimeZone header row) for every booking that came from a gclid.
 */
r.get(
  '/google-ads-conversions.csv',
  ah(async (req, res) => {
    const { start, end } = range(req);
    const name = String(req.query.conversionName || 'TravelBit Booking');
    const bookings = await prisma.booking.findMany({
      where: { ...activeBooking, createdAt: { gte: start, lte: end }, enquiry: { gclid: { not: null } } },
      select: { totalAmount: true, createdAt: true, enquiry: { select: { gclid: true } } },
    });
    const lines = ['Parameters:TimeZone=Asia/Calcutta', 'Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency'];
    for (const b of bookings) {
      const t = b.createdAt.toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' });
      lines.push(`${b.enquiry!.gclid},${name},${t},${num(b.totalAmount)},INR`);
    }
    await audit(req, 'EXPORT', 'GoogleAdsConversions', null, { count: bookings.length });
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="google-ads-offline-conversions.csv"');
    res.send(lines.join('\n'));
  }),
);

export default r;
