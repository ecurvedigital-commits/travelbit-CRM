import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { api, openFile, qs } from '../services/api';
import { Card, Empty, ErrorBox, Loading, PageHeader, useToast } from '../components/ui';
import { inr, isoDate } from '../utils/format';
import { useChartTheme } from '../utils/chart';

/* eslint-disable @typescript-eslint/no-explicit-any */
const REPORTS: { key: string; label: string; group: string; hint: string }[] = [
  { key: 'enquiries-by/source', label: 'Enquiries by source', group: 'Marketing', hint: 'Website, WhatsApp, calls, ads – with conversion and revenue.' },
  { key: 'enquiries-by/form', label: 'Enquiries by website form', group: 'Marketing', hint: 'Which form on travelbitholidays.co produces leads that book.' },
  { key: 'enquiries-by/page', label: 'Enquiries by landing page', group: 'Marketing', hint: 'Page URL where the enquiry was submitted.' },
  { key: 'enquiries-by/campaign', label: 'Enquiries by UTM campaign', group: 'Marketing', hint: 'Grouped by utm_campaign.' },
  { key: 'campaigns', label: 'Campaign ROI (cost per lead / booking)', group: 'Marketing', hint: 'Uses the spend you enter under Settings → Campaigns.' },
  { key: 'enquiries-by/departure-city', label: 'Enquiries by departure city', group: 'Sales', hint: '' },
  { key: 'consultants', label: 'Consultant performance', group: 'Sales', hint: 'Leads, response time, conversion, revenue per consultant.' },
  { key: 'response-sla', label: 'First-response SLA', group: 'Sales', hint: 'How quickly new enquiries got a first reply.' },
  { key: 'lost-reasons', label: 'Lost reasons', group: 'Sales', hint: '' },
  { key: 'packages', label: 'Package performance', group: 'Sales', hint: 'Enquiries, bookings and margin per package.' },
  { key: 'repeat-customers', label: 'Repeat customers', group: 'Sales', hint: '' },
  { key: 'collections', label: 'Collections', group: 'Accounts', hint: 'Payments received by mode and day.' },
  { key: 'outstanding', label: 'Outstanding balances', group: 'Accounts', hint: '' },
  { key: 'char-dham-season', label: 'Char Dham season', group: 'Operations', hint: 'Bookings and travellers by shrine package and month.' },
];

export default function Reports() {
  const toast = useToast();
  const [key, setKey] = useState(REPORTS[0].key);
  const [from, setFrom] = useState(isoDate(new Date(Date.now() - 90 * 86_400_000)));
  const [to, setTo] = useState(isoDate(new Date()));
  const query = qs({ from, to });
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['report', key, query], queryFn: () => api.get(`/reports/${key}${query}`) });
  const meta = REPORTS.find((r) => r.key === key)!;
  const dl = (format: string) => openFile(`/reports/${key}${qs({ from, to, format })}`, true).catch(toast.error);
  const groups = [...new Set(REPORTS.map((r) => r.group))];

  return (
    <div>
      <PageHeader eyebrow="Business" title="Reports" subtitle="Every report exports to CSV, Excel and PDF. Exports are recorded in the audit log." />
      <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
        <nav className="card h-max p-2">
          {groups.map((g) => (
            <div key={g} className="mb-2">
              <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-ink-faint">{g}</div>
              {REPORTS.filter((r) => r.group === g).map((r) => (
                <button key={r.key} onClick={() => setKey(r.key)} className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm ${key === r.key ? 'bg-forest text-white' : 'hover:bg-mint-soft'}`}>
                  {r.label}
                </button>
              ))}
            </div>
          ))}
          <div className="mt-2 border-t border-ink-line px-2 pt-2 dark:border-navy-600">
            <div className="text-[10px] font-bold uppercase tracking-wider text-ink-faint">Google Ads</div>
            <button className="mt-1 text-left text-sm text-forest hover:underline dark:text-mint" onClick={() => openFile(`/reports/google-ads-conversions.csv${qs({ from, to })}`, true).catch(toast.error)}>
              Offline conversions CSV (GCLID)
            </button>
          </div>
        </nav>
        <div className="min-w-0">
          <Card
            title={data?.title ?? meta.label}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <input type="date" className="input w-auto !py-1" value={from} onChange={(e) => setFrom(e.target.value)} />
                <input type="date" className="input w-auto !py-1" value={to} onChange={(e) => setTo(e.target.value)} />
                <button className="btn-outline btn-sm" onClick={() => dl('csv')}>
                  <Download className="h-4 w-4" /> CSV
                </button>
                <button className="btn-outline btn-sm" onClick={() => dl('xlsx')}>
                  <FileSpreadsheet className="h-4 w-4" /> Excel
                </button>
                <button className="btn-outline btn-sm" onClick={() => dl('pdf')}>
                  <FileText className="h-4 w-4" /> PDF
                </button>
              </div>
            }
            bodyClass="p-0"
          >
            {meta.hint && <div className="border-b border-ink-line px-4 py-2 text-xs text-ink-muted dark:border-navy-600">{meta.hint}</div>}
            <ErrorBox error={error} />
            {isLoading ? <Loading /> : !data?.rows?.length ? <Empty title="No data in this period" /> : <ReportTable report={data} />}
          </Card>
        </div>
      </div>
    </div>
  );
}

function fmt(v: unknown, type?: string) {
  if (v === null || v === undefined || v === '') return '—';
  if (type === 'currency') return inr(Number(v));
  if (type === 'pct') return `${v}%`;
  if (type === 'number') return Number(v).toLocaleString('en-IN');
  return String(v);
}

/** Table with an in-cell bar on the first numeric column (single hue). */
function ReportTable({ report }: { report: { columns: { key: string; label: string; type?: string }[]; rows: Record<string, unknown>[]; summary?: Record<string, unknown> } }) {
  const t = useChartTheme();
  const barCol = report.columns.find((c) => c.type === 'number' || c.type === 'currency');
  const max = barCol ? Math.max(1, ...report.rows.map((r) => Number(r[barCol.key]) || 0)) : 1;
  return (
    <div className="overflow-x-auto">
      <table className="table-base">
        <thead>
          <tr>
            {report.columns.map((c) => (
              <th key={c.key} className={c.type && c.type !== 'text' ? 'text-right' : ''}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.rows.map((r, i) => (
            <tr key={i}>
              {report.columns.map((c) => (
                <td key={c.key} className={c.type && c.type !== 'text' ? 'whitespace-nowrap text-right' : 'max-w-[320px] truncate'} title={String(r[c.key] ?? '')}>
                  {c === barCol ? (
                    <div className="flex items-center justify-end gap-2">
                      <div className="hidden h-1.5 w-24 rounded-full bg-slate-100 sm:block dark:bg-navy-700">
                        <div className="ml-auto h-1.5 rounded-full" style={{ width: `${((Number(r[c.key]) || 0) / max) * 100}%`, background: t.single }} />
                      </div>
                      {fmt(r[c.key], c.type)}
                    </div>
                  ) : (
                    fmt(r[c.key], c.type)
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {report.summary && (
          <tfoot>
            <tr className="font-bold">
              {report.columns.map((c) => (
                <td key={c.key} className={c.type && c.type !== 'text' ? 'text-right' : ''}>
                  {report.summary![c.key] !== undefined ? fmt(report.summary![c.key], c.type) : ''}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
