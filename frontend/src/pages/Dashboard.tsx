import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Users, FileText, CalendarCheck, IndianRupee, Wallet, AlertCircle, Timer, TrendingUp, Plane, Mountain } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Kpi, Loading, PageHeader } from '../components/ui';
import { EnquiryStatus } from '../components/StatusChip';
import { ago, date, dateShort, dateTime, humanize, isoDate, lakh, telLink } from '../utils/format';
import { SOURCES } from '../utils/labels';
import { SOURCE_SLOTS, tooltipStyle, useChartTheme } from '../utils/chart';

/* eslint-disable @typescript-eslint/no-explicit-any */
type D = any;

const RANGES = [
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
  ['365', 'Last 12 months'],
] as const;

export default function Dashboard() {
  const { user, can } = useAuth();
  const [days, setDays] = useState('30');
  const from = isoDate(new Date(Date.now() - Number(days) * 86_400_000));
  const to = isoDate(new Date());
  const { data, isLoading, error } = useQuery<D>({ queryKey: ['dashboard', days], queryFn: () => api.get(`/dashboard?from=${from}&to=${to}`), refetchInterval: 60_000 });
  const t = useChartTheme();
  const tip = tooltipStyle(t.dark);

  const hello = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div>
      <PageHeader
        eyebrow={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
        title={`${hello}, ${user?.name.split(' ')[0]}`}
        subtitle="Live view of enquiries, quotes, bookings and collections."
        actions={
          <select className="input w-auto rounded-full" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Date range">
            {RANGES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        }
      />
      <ErrorBox error={error} />
      {isLoading || !data ? (
        <Loading />
      ) : (
        <Body data={data} t={t} tip={tip} can={can} />
      )}
    </div>
  );
}

function Body({ data, t, tip, can }: { data: D; t: ReturnType<typeof useChartTheme>; tip: ReturnType<typeof tooltipStyle>; can: (...p: string[]) => boolean }) {
  const k = data.kpis;
  // Stacked monthly chart: fixed source slots, everything else folds into "Other"
  const present = new Set<string>();
  for (const row of data.enquiriesByMonth) for (const key of Object.keys(row)) if (key !== 'month') present.add(key);
  const slots = SOURCE_SLOTS.filter((s) => present.has(s));
  const monthly = data.enquiriesByMonth.map((row: Record<string, number | string>) => {
    const out: Record<string, number | string> = { month: new Date(`${row.month}-01`).toLocaleDateString('en-IN', { month: 'short' }) };
    let other = 0;
    for (const [key, v] of Object.entries(row)) {
      if (key === 'month') continue;
      if (slots.includes(key)) out[key] = v as number;
      else other += v as number;
    }
    if (other) out.OTHER = other;
    return out;
  });
  const hasOther = monthly.some((m: Record<string, unknown>) => m.OTHER);
  const funnelMax = Math.max(1, ...data.funnel.map((f: D) => f.count));

  // Build 9-bar sparklines from recent monthly enquiry totals & funnel/source data
  const recentMonths = monthly.slice(-9);
  const monthTotals = recentMonths.map((m: Record<string, number | string>) => {
    let sum = 0;
    for (const [key, v] of Object.entries(m)) if (key !== 'month' && typeof v === 'number') sum += v;
    return { label: String(m.month), value: sum };
  });
  const padBars = (arr: { label: string; value: number }[]) => {
    if (arr.length >= 9) return arr.slice(-9);
    const pad = Array.from({ length: 9 - arr.length }, (_, i) => ({ label: `P${i + 1}`, value: 0 }));
    return [...pad, ...arr];
  };
  const leadBars = padBars(monthTotals);
  const quoteBars = padBars(data.funnel.slice(0, 9).map((f: D) => ({ label: f.stage, value: f.count })));
  const sourceBars = padBars(data.enquiriesBySource.slice(0, 9).map((s: D) => ({ label: SOURCES[s.source] ?? s.source, value: s.count })));
  const destBars = padBars(data.enquiriesByDestination.slice(0, 9).map((d: D) => ({ label: d.destination, value: d.count })));
  const revBars = padBars(data.revenueByCategory.slice(0, 9).map((r: D) => ({ label: r.category, value: Math.round(r.amount / 1000) })));

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-4">
        <Kpi label="New enquiries" value={k.newEnquiries} icon={<Users className="h-5 w-5" />} hint={`${k.conversionPct}% converted to booking`} bars={leadBars} />
        <Kpi label="Quotations sent" value={k.quotationsSent} icon={<FileText className="h-5 w-5" />} tone="navy" bars={quoteBars} />
        <Kpi label="Bookings" value={k.bookingsConfirmed} icon={<CalendarCheck className="h-5 w-5" />} tone="success" hint={`Booked value ${k.revenueBookedLabel}`} bars={destBars} />
        <Kpi label="Collections" value={k.collectionsLabel} icon={<IndianRupee className="h-5 w-5" />} tone="saffron" hint="Net of refunds" bars={revBars} />
        <Kpi label="Outstanding" value={k.outstandingLabel} icon={<Wallet className="h-5 w-5" />} tone="danger" hint={`${k.outstandingBookings} bookings with balance`} bars={revBars} />
        <Kpi
          label="Avg first response"
          value={k.avgFirstResponseMinutes === null ? '—' : `${k.avgFirstResponseMinutes} min`}
          icon={<Timer className="h-5 w-5" />}
          tone={k.avgFirstResponseMinutes !== null && k.avgFirstResponseMinutes > k.slaMinutes ? 'danger' : 'forest'}
          hint={`${k.slaPct ?? 0}% within ${k.slaMinutes}-min SLA`}
          bars={sourceBars}
        />
        <Kpi label="Waiting for first reply" value={k.overdueFirstResponse} icon={<AlertCircle className="h-5 w-5" />} tone={k.overdueFirstResponse ? 'danger' : 'forest'} hint={`New leads older than ${k.slaMinutes} min`} bars={sourceBars} />
        <Kpi label="Follow-ups overdue" value={data.followUpsOverdue} icon={<TrendingUp className="h-5 w-5" />} tone={data.followUpsOverdue ? 'danger' : 'forest'} hint={`${data.followUpsToday.length} due today`} bars={leadBars} />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <Card title="Enquiries by month" className="xl:col-span-2" actions={<span className="text-xs text-ink-muted">last 12 months, by source</span>}>
          {monthly.every((m: Record<string, unknown>) => Object.keys(m).length === 1) ? (
            <Empty title="No enquiries yet" hint="Website, WhatsApp and call enquiries appear here as they arrive." />
          ) : (
            <div className="h-72">
              <ResponsiveContainer>
                <BarChart data={monthly} barCategoryGap="28%">
                  <CartesianGrid vertical={false} stroke={t.grid} />
                  <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: t.axis, fontSize: 12 }} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: t.axis, fontSize: 12 }} width={32} />
                  <Tooltip {...tip} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} formatter={(v) => <span style={{ color: t.axis }}>{v}</span>} />
                  {slots.map((s, i) => (
                    <Bar key={s} dataKey={s} name={SOURCES[s] ?? humanize(s)} stackId="a" fill={t.sourceColor(s)} stroke={t.surface} strokeWidth={1} isAnimationActive animationDuration={750} radius={i === slots.length - 1 && !hasOther ? [4, 4, 0, 0] : 0} />
                  ))}
                  {hasOther && <Bar dataKey="OTHER" name="Other" stackId="a" fill={t.other} stroke={t.surface} strokeWidth={1} isAnimationActive animationDuration={750} radius={[4, 4, 0, 0]} />}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card title="Conversion funnel">
          <div className="space-y-3">
            {data.funnel.map((f: D, i: number) => {
              const pct = i > 0 && data.funnel[0].count ? Math.round((f.count / data.funnel[0].count) * 100) : 100;
              return (
                <div key={f.stage} className="group/fbar relative">
                  <div className="pointer-events-none absolute -top-7 right-0 z-20 hidden rounded-lg bg-navy px-2 py-0.5 text-[11px] font-bold text-white shadow-lift group-hover/fbar:block animate-pop-in">
                    {f.stage}: {f.count} ({pct}%)
                    <span className="absolute -bottom-1 right-4 h-2 w-2 rotate-45 bg-navy" />
                  </div>
                  <div className="mb-1 flex justify-between text-sm">
                    <span className="font-medium transition-colors group-hover/fbar:text-forest">{f.stage}</span>
                    <span className="font-bold text-ink">
                      {f.count}
                      {i > 0 && data.funnel[0].count ? <span className="ml-1 text-xs font-normal text-ink-muted">({pct}%)</span> : null}
                    </span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="animate-bar-slide h-2.5 rounded-full transition-all duration-300 group-hover/fbar:scale-y-125 group-hover/fbar:brightness-110"
                      style={{ width: `${(f.count / funnelMax) * 100}%`, background: t.single, opacity: 1 - i * 0.12, animationDelay: `${i * 70}ms` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <HBar title="By source" rows={data.enquiriesBySource.map((s: D) => ({ name: SOURCES[s.source] ?? s.source, value: s.count }))} t={t} />
        <HBar title="By destination" rows={data.enquiriesByDestination.map((d: D) => ({ name: d.destination, value: d.count }))} t={t} />
        <HBar title="Booked value by category" rows={data.revenueByCategory.map((r: D) => ({ name: r.category, value: r.amount }))} t={t} money />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <Card title="Live website & ad leads" className="xl:col-span-2" bodyClass="p-0" actions={<Link to="/enquiries" className="text-xs font-semibold text-forest hover:underline dark:text-mint">View all</Link>}>
          {!data.liveFeed.length ? (
            <Empty title="No website leads yet" hint="Connect the website forms (see docs/WEBSITE_INTEGRATION.md) to see leads here in real time." />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Enquiry</th>
                    <th>Customer</th>
                    <th>Form / package</th>
                    <th>Owner</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.liveFeed.map((e: D) => (
                    <tr key={e.id}>
                      <td>
                        <Link to={`/enquiries/${e.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                          {e.code}
                        </Link>
                        <div className="text-xs text-ink-faint">{ago(e.createdAt)}</div>
                      </td>
                      <td>{e.customer?.name ?? '—'}</td>
                      <td className="max-w-[240px]">
                        <div className="truncate">{e.packageInterest || e.destination?.name || '—'}</div>
                        <div className="truncate text-xs text-ink-faint">{e.formName || SOURCES[e.source]}</div>
                      </td>
                      <td>{e.assignedTo?.name ?? <span className="text-danger">Unassigned</span>}</td>
                      <td>
                        <EnquiryStatus status={e.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Today's follow-ups" bodyClass="p-0" actions={<Link to="/follow-ups" className="text-xs font-semibold text-forest hover:underline dark:text-mint">Open</Link>}>
          {!data.followUpsToday.length ? (
            <Empty title="No follow-ups due today" />
          ) : (
            <ul className="divide-y divide-ink-line dark:divide-navy-600">
              {data.followUpsToday.map((f: D) => (
                <li key={f.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                  <div className="min-w-0">
                    <Link to={f.enquiry ? `/enquiries/${f.enquiry.id}` : '/follow-ups'} className="font-semibold hover:underline">
                      {f.enquiry?.customer?.name ?? f.title ?? 'Follow-up'}
                    </Link>
                    <div className="text-xs text-ink-muted">
                      {humanize(f.type)} · {dateTime(f.dueAt)} {f.assignedTo ? `· ${f.assignedTo.name}` : ''}
                    </div>
                  </div>
                  {f.enquiry?.customer?.phone && (
                    <a href={telLink(f.enquiry.customer.phone)} className="btn-outline btn-sm">
                      Call
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {can('booking.read') && (
        <Card title={<span className="flex items-center gap-2"><Mountain className="h-4 w-4 text-saffron" /> Char Dham season & departures</span>}>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <MiniStat label="Travellers on trip" value={data.season.travellersOnTripNow} />
                <MiniStat label="Bookings on trip" value={data.season.bookingsOnTripNow} />
                <MiniStat label="Helicopter pending" value={data.season.pendingHelicopter} warn />
                <MiniStat label="Darshan passes pending" value={data.season.pendingDarshanPasses} warn />
              </div>
              <div className="rounded-xl bg-mint/50 p-3 text-sm dark:bg-navy-700">
                <div className="mb-1 text-xs font-bold uppercase tracking-wider text-forest dark:text-mint">Shrine opening / closing ({new Date().getFullYear()})</div>
                {!data.season.shrines.length ? (
                  <div className="text-xs text-ink-muted">
                    Season dates not entered yet. Add the officially announced dates in <Link to="/settings?tab=seasons" className="underline">Settings → Yatra seasons</Link>.
                  </div>
                ) : (
                  data.season.shrines.map((s: D) => (
                    <div key={s.id} className="flex justify-between py-0.5">
                      <span>{humanize(s.shrine)}</span>
                      <span className="text-ink-muted">
                        {dateShort(s.openingDate)} – {dateShort(s.closingDate)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="lg:col-span-2">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <Plane className="h-4 w-4 text-forest dark:text-mint" /> Departures in the next 7 days
              </div>
              {!data.season.upcomingDepartures.length ? (
                <Empty title="No departures this week" />
              ) : (
                <div className="overflow-x-auto">
                  <table className="table-base">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Booking</th>
                        <th>Customer</th>
                        <th>Tour</th>
                        <th className="text-right">Pax</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.season.upcomingDepartures.map((b: D) => (
                        <tr key={b.id}>
                          <td className="whitespace-nowrap">{date(b.startDate)}</td>
                          <td>
                            <Link to={`/bookings/${b.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                              {b.code}
                            </Link>
                          </td>
                          <td>{b.customer.name}</td>
                          <td className="max-w-[260px] truncate">{b.title}</td>
                          <td className="text-right">{b.paxCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

function MiniStat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-xl border border-ink-line p-3 dark:border-navy-600">
      <div className={`font-display text-xl font-extrabold ${warn && value ? 'text-saffron-700' : 'text-ink dark:text-white'}`}>{value}</div>
      <div className="text-[11px] text-ink-muted">{label}</div>
    </div>
  );
}

/** Single-series horizontal bars (one hue; the title names the series). */
function HBar({ title, rows, t, money }: { title: string; rows: { name: string; value: number }[]; t: ReturnType<typeof useChartTheme>; money?: boolean }) {
  const top = rows.slice(0, 7);
  const rest = rows.slice(7).reduce((s, r) => s + r.value, 0);
  if (rest) top.push({ name: 'Other', value: rest });
  const max = Math.max(1, ...top.map((r) => r.value));
  return (
    <Card title={title}>
      {!top.length ? (
        <Empty title="No data in this range" />
      ) : (
        <ul className="space-y-2.5">
          {top.map((r, i) => (
            <li key={r.name} className="group/hbar relative">
              <div className="pointer-events-none absolute -top-7 right-0 z-20 hidden rounded-lg bg-navy px-2 py-0.5 text-[11px] font-bold text-white shadow-lift group-hover/hbar:block animate-pop-in">
                {r.name}: {money ? lakh(r.value) : r.value}
                <span className="absolute -bottom-1 right-4 h-2 w-2 rotate-45 bg-navy" />
              </div>
              <div className="mb-1 flex justify-between gap-2 text-[13px]">
                <span className="truncate transition-colors group-hover/hbar:text-forest">{r.name}</span>
                <span className="font-semibold text-ink">{money ? lakh(r.value) : r.value}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="animate-bar-slide h-2 rounded-full transition-all duration-300 group-hover/hbar:scale-y-125 group-hover/hbar:brightness-110"
                  style={{ width: `${(r.value / max) * 100}%`, background: r.name === 'Other' ? t.other : t.single, animationDelay: `${i * 60}ms` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
