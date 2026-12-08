import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, AlertTriangle } from 'lucide-react';
import { api, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useLookups } from '../hooks/useLookups';
import { Card, Empty, ErrorBox, Loading, PageHeader, useToast } from '../components/ui';
import { inr } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function Packages() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: lookups } = useLookups();
  const [destinationId, setDest] = useState('');
  const [q, setQ] = useState('');
  const query = qs({ destinationId, q });
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['packages', 'list', query], queryFn: () => api.get(`/catalogue/packages${query}`) });
  const toggle = useMutation({
    mutationFn: (v: { id: string; isActive: boolean }) => api.patch(`/catalogue/packages/${v.id}/active`, { isActive: v.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['packages'] }),
    onError: toast.error,
  });
  const unconfirmed = (data ?? []).filter((p) => !p.priceConfirmed).length;
  return (
    <div>
      <PageHeader
        eyebrow="Catalogue"
        title="Packages"
        subtitle="Tour packages from travelbitholidays.co, with day-wise itineraries and price matrix."
        actions={
          can('package.manage') && (
            <Link to="/packages/new" className="btn-primary">
              <Plus className="h-4 w-4" /> New package
            </Link>
          )
        }
      />
      {unconfirmed > 0 && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {unconfirmed} package(s) have prices or durations still to be confirmed. They are marked below — open each and tick “Price confirmed” once verified.
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search packages…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input w-auto" value={destinationId} onChange={(e) => setDest(e.target.value)}>
          <option value="">All destinations</option>
          {(lookups?.destinations ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Empty title="No packages" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data.map((p) => (
            <Card key={p.id} className={p.isActive ? '' : 'opacity-60'}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="eyebrow">{p.destination?.name}</div>
                  <Link to={`/packages/${p.id}`} className="mt-0.5 block font-display text-[15px] font-bold leading-snug text-ink hover:text-forest dark:text-white">
                    {p.name}
                  </Link>
                </div>
                {!p.priceConfirmed && <span className="chip shrink-0 bg-amber-50 !text-[9px] text-amber-700">To confirm</span>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                <span className="tag">
                  {p.nights}N / {p.days}D
                </span>
                {p.category && <span className="tag">{p.category.name}</span>}
                {p.isInternational && <span className="tag">International</span>}
              </div>
              <div className="mt-3 flex items-end justify-between">
                <div>
                  <div className="text-[11px] text-ink-faint">Starts from</div>
                  <div className="font-display text-lg font-extrabold text-forest dark:text-saffron">{Number(p.startingPrice) ? inr(p.startingPrice) : 'On request'}</div>
                </div>
                <div className="text-right text-[11px] text-ink-muted">
                  {p._count.enquiries} enquiries
                  <br />
                  {p._count.bookings} bookings
                </div>
              </div>
              {can('package.manage') && (
                <label className="mt-3 flex items-center gap-2 border-t border-ink-line pt-3 text-xs dark:border-navy-600">
                  <input type="checkbox" className="accent-forest" checked={p.isActive} onChange={(e) => toggle.mutate({ id: p.id, isActive: e.target.checked })} /> Active (selectable in quotations)
                </label>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
