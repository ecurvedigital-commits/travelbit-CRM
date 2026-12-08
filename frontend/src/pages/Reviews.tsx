import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Flag } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Field, Kpi, Loading, Modal, PageHeader, Stars, Tabs, Textarea, useToast } from '../components/ui';
import { ago } from '../utils/format';
import { useChartTheme } from '../utils/chart';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = 'all' | 'flagged' | 'pending';

export default function Reviews() {
  const { can } = useAuth();
  const toast = useToast();
  const t = useChartTheme();
  const [tab, setTab] = useState<T>('all');
  const [resolve, setResolve] = useState<any>(null);
  const query = tab === 'flagged' ? '?flagged=true' : tab === 'pending' ? '?submitted=false' : '';
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['reviews', tab], queryFn: () => api.get(`/reviews${query}`) });
  const s = data?.stats;
  const maxDist = Math.max(1, ...(s?.distribution ?? []).map((d: any) => d.count));
  return (
    <div>
      <PageHeader eyebrow="Business" title="Reviews & feedback" subtitle="Feedback is requested automatically when a trip is marked completed. Ratings of 3 or below are flagged for follow-up." />
      <ErrorBox error={error} />
      {s && (
        <div className="mb-5 grid gap-3 md:grid-cols-4">
          <Kpi label="Average rating" value={s.average ? `${s.average} / 5` : '—'} tone="saffron" hint={`${s.count} reviews`} />
          <Kpi label="Response rate" value={`${s.responseRatePct}%`} hint={`${s.requested} requested`} />
          <Card className="md:col-span-2" title="Rating distribution">
            <ul className="space-y-1">
              {s.distribution.map((d: any) => (
                <li key={d.rating} className="flex items-center gap-2 text-xs">
                  <span className="w-8">{d.rating} ★</span>
                  <div className="h-2 flex-1 rounded-full bg-slate-100 dark:bg-navy-700">
                    <div className="h-2 rounded-full" style={{ width: `${(d.count / maxDist) * 100}%`, background: t.single }} />
                  </div>
                  <span className="w-8 text-right font-semibold">{d.count}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      {s && (s.byPackage.length > 0 || s.byConsultant.length > 0) && (
        <div className="mb-5 grid gap-5 lg:grid-cols-2">
          <Ranking title="By package" rows={s.byPackage} />
          <Ranking title="By consultant" rows={s.byConsultant} />
        </div>
      )}
      <Tabs<T>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'all', label: 'All' },
          { key: 'flagged', label: 'Flagged' },
          { key: 'pending', label: 'Awaiting response' },
        ]}
      />
      <Card bodyClass="p-0">
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty title="No reviews here" />
        ) : (
          <ul className="divide-y divide-ink-line dark:divide-navy-600">
            {data.items.map((r: any) => (
              <li key={r.id} className="flex flex-col gap-2 px-4 py-3 text-sm sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <b>{r.customer.name}</b>
                    {r.submittedAt ? <Stars value={r.rating} /> : <span className="chip bg-slate-100 text-slate-600">Awaiting</span>}
                    {r.flagged && !r.resolvedAt && (
                      <span className="chip bg-red-50 text-red-700">
                        <Flag className="h-3 w-3" /> Flagged
                      </span>
                    )}
                    {r.resolvedAt && <span className="chip bg-emerald-50 text-emerald-700">Resolved</span>}
                  </div>
                  <Link to={`/bookings/${r.booking.id}`} className="text-xs text-forest hover:underline dark:text-mint">
                    {r.booking.code} · {r.booking.title}
                  </Link>
                  {r.comment && <p className="mt-1 text-ink-body dark:text-slate-300">“{r.comment}”</p>}
                  {r.resolution && <p className="mt-1 text-xs text-success">Resolution: {r.resolution}</p>}
                  <div className="text-[11px] text-ink-faint">
                    {r.consultant?.name ?? '—'} · requested {ago(r.requestedAt)}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  {!r.submittedAt && (
                    <button className="btn-outline btn-sm" onClick={() => navigator.clipboard.writeText(r.link).then(() => toast.success('Feedback link copied'))}>
                      <Copy className="h-3.5 w-3.5" /> Copy link
                    </button>
                  )}
                  {r.flagged && !r.resolvedAt && can('review.manage') && (
                    <button className="btn-forest btn-sm" onClick={() => setResolve(r)}>
                      Resolve
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {resolve && <Resolve r={resolve} onClose={() => setResolve(null)} />}
    </div>
  );
}

function Ranking({ title, rows }: { title: string; rows: { name: string; count: number; avg: number | null }[] }) {
  return (
    <Card title={title} bodyClass="p-0">
      <table className="table-base">
        <tbody>
          {rows.slice(0, 8).map((r) => (
            <tr key={r.name}>
              <td>{r.name}</td>
              <td className="text-right">
                <Stars value={Math.round(r.avg ?? 0)} size="h-3.5 w-3.5" />
              </td>
              <td className="w-16 text-right font-semibold">{r.avg ?? '—'}</td>
              <td className="w-16 text-right text-xs text-ink-faint">{r.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Resolve({ r, onClose }: { r: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [resolution, setResolution] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/reviews/${r.id}/resolve`, { resolution }),
    onSuccess: () => {
      toast.success('Marked resolved');
      qc.invalidateQueries({ queryKey: ['reviews'] });
      onClose();
    },
    onError: toast.error,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Resolve feedback from ${r.customer.name}`}
      size="sm"
      footer={
        <button className="btn-primary" disabled={resolution.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <Field label="What was done?">
        <Textarea value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="Called the customer, apologised, partial refund for hotel…" />
      </Field>
    </Modal>
  );
}
