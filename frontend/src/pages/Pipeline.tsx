import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Clock, Phone } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useLookups, salesUsers } from '../hooks/useLookups';
import { ErrorBox, Loading, PageHeader } from '../components/ui';
import { useStatusChange } from '../components/StatusChanger';
import { ENQUIRY_STATUSES, SOURCES } from '../utils/labels';
import { ago, inr, telLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Column {
  status: string;
  count: number;
  items: any[];
}

const BAR: Record<string, string> = {
  NEW: 'bg-saffron',
  CONTACTED: 'bg-sky-500',
  REQUIREMENT_GATHERED: 'bg-indigo-500',
  QUOTE_SENT: 'bg-violet-500',
  NEGOTIATION: 'bg-amber-500',
  ADVANCE_PENDING: 'bg-orange-500',
  BOOKED: 'bg-emerald-600',
  LOST: 'bg-red-500',
  NOT_INTERESTED: 'bg-slate-400',
  INVALID: 'bg-slate-300',
};

export default function Pipeline() {
  const { can } = useAuth();
  const { data: lookups } = useLookups();
  const qc = useQueryClient();
  const [owner, setOwner] = useState('');
  const [over, setOver] = useState<string | null>(null);
  const key = ['pipeline', owner];
  const { data, isLoading, error } = useQuery<{ columns: Column[] }>({ queryKey: key, queryFn: () => api.get(`/enquiries/pipeline${owner ? `?assignedToId=${owner}` : ''}`) });
  const { change, modal } = useStatusChange();
  const canMove = can('enquiry.update');

  const drop = (status: string, id: string) => {
    setOver(null);
    const cols = data?.columns;
    const from = cols?.find((c) => c.items.some((i) => i.id === id));
    if (!cols || !from || from.status === status) return;
    if (status !== 'LOST') {
      // optimistic move
      const item = from.items.find((i) => i.id === id)!;
      qc.setQueryData<{ columns: Column[] }>(key, {
        columns: cols.map((c) =>
          c.status === from.status ? { ...c, count: c.count - 1, items: c.items.filter((i) => i.id !== id) } : c.status === status ? { ...c, count: c.count + 1, items: [{ ...item, status }, ...c.items] } : c,
        ),
      });
    }
    change(id, status);
  };

  return (
    <div>
      <PageHeader
        eyebrow="Sales"
        title="Pipeline"
        subtitle={canMove ? 'Drag a card to move the enquiry to the next stage.' : 'Read-only view.'}
        actions={
          can('enquiry.read.all') && (
            <select className="input w-auto rounded-full" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">All consultants</option>
              {salesUsers(lookups).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )
        }
      />
      <ErrorBox error={error} />
      {isLoading || !data ? (
        <Loading />
      ) : (
        <div className="scroll-thin -mx-3 flex snap-x gap-3 overflow-x-auto px-3 pb-4 sm:-mx-5 sm:px-5">
          {data.columns.map((col) => {
            const meta = ENQUIRY_STATUSES.find((s) => s.key === col.status)!;
            const value = col.items.reduce((s, i) => s + (Number(i.budget) || 0), 0);
            return (
              <div
                key={col.status}
                className={clsx('flex w-[280px] shrink-0 snap-start flex-col rounded-2xl bg-slate-100/80 p-2 transition dark:bg-navy-800', over === col.status && 'ring-2 ring-saffron')}
                onDragOver={(e) => {
                  if (!canMove) return;
                  e.preventDefault();
                  setOver(col.status);
                }}
                onDragLeave={() => setOver((o) => (o === col.status ? null : o))}
                onDrop={(e) => {
                  e.preventDefault();
                  drop(col.status, e.dataTransfer.getData('text/plain'));
                }}
              >
                <div className="mb-2 px-1.5 pt-1">
                  <div className={clsx('mb-2 h-1 rounded-full', BAR[col.status])} />
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-bold text-ink dark:text-white">{meta.label}</span>
                    <span className="rounded-full bg-white px-2 text-xs font-bold text-ink-muted dark:bg-navy-700">{col.count}</span>
                  </div>
                  {value > 0 && <div className="text-[11px] text-ink-faint">Budget {inr(value)}</div>}
                  {['BOOKED', 'LOST', 'NOT_INTERESTED', 'INVALID'].includes(col.status) && <div className="text-[10px] text-ink-faint">Last 30 days</div>}
                </div>
                <div className="scroll-thin flex max-h-[calc(100vh-260px)] min-h-[120px] flex-col gap-2 overflow-y-auto">
                  {col.items.map((e) => (
                    <div
                      key={e.id}
                      draggable={canMove}
                      onDragStart={(ev) => ev.dataTransfer.setData('text/plain', e.id)}
                      className={clsx('rounded-xl border border-ink-line bg-white p-3 shadow-card dark:border-navy-600 dark:bg-navy-700', canMove && 'cursor-grab active:cursor-grabbing')}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <Link to={`/enquiries/${e.id}`} className="min-w-0 font-semibold text-ink hover:text-forest dark:text-white">
                          <span className="block truncate">{e.customer?.name ?? 'Unknown'}</span>
                        </Link>
                        {e.priority === 'HIGH' || e.priority === 'URGENT' ? <span className="chip bg-red-50 !text-[9px] text-red-700">{e.priority}</span> : null}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-ink-muted">{e.package?.name ?? e.packageInterest ?? e.destination?.name ?? '—'}</div>
                      <div className="mt-2 flex items-center justify-between text-[11px] text-ink-faint">
                        <span>
                          {e.code} · {SOURCES[e.source] ?? e.source}
                        </span>
                        <span>{ago(e.lastActivityAt ?? e.createdAt)}</span>
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <span className="text-[11px] font-medium text-ink-body dark:text-slate-300">{e.assignedTo?.name ?? <span className="text-danger">Unassigned</span>}</span>
                        <div className="flex items-center gap-1">
                          {e.nextFollowUpAt && (
                            <span className={clsx('inline-flex items-center gap-0.5 text-[10px]', new Date(e.nextFollowUpAt) < new Date() ? 'font-bold text-danger' : 'text-ink-faint')}>
                              <Clock className="h-3 w-3" /> {ago(e.nextFollowUpAt)}
                            </span>
                          )}
                          {e.customer?.phone && (
                            <a href={telLink(e.customer.phone)} className="rounded-full p-1 text-forest hover:bg-mint dark:text-mint" aria-label="Call">
                              <Phone className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                      {canMove && (
                        <select
                          className="mt-2 w-full rounded-lg border border-ink-line bg-transparent px-2 py-1 text-[11px] sm:hidden dark:border-navy-600"
                          value={col.status}
                          onChange={(ev) => drop(ev.target.value, e.id)}
                          aria-label="Move to stage"
                        >
                          {ENQUIRY_STATUSES.map((s) => (
                            <option key={s.key} value={s.key}>
                              Move to: {s.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  ))}
                  {col.count > col.items.length && (
                    <Link to={`/enquiries?status=${col.status}`} className="py-2 text-center text-xs font-semibold text-forest hover:underline dark:text-mint">
                      +{col.count - col.items.length} more
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {modal}
    </div>
  );
}
