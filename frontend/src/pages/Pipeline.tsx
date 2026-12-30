import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CheckSquare, Clock, Phone, Trash2 } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useLookups, salesUsers } from '../hooks/useLookups';
import { ErrorBox, Loading, PageHeader, useToast } from '../components/ui';
import { useStatusChange } from '../components/StatusChanger';
import { ENQUIRY_STATUSES, SOURCES } from '../utils/labels';
import { ago, customerDisplayName, inr, telLink } from '../utils/format';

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
  const toast = useToast();
  const [owner, setOwner] = useState('');
  const [over, setOver] = useState<string | null>(null);
  const [selectInvalid, setSelectInvalid] = useState(false);
  const [selectedInvalid, setSelectedInvalid] = useState<Set<string>>(new Set());
  const key = ['pipeline', owner];
  const { data, isLoading, error } = useQuery<{ columns: Column[] }>({ queryKey: key, queryFn: () => api.get(`/enquiries/pipeline${owner ? `?assignedToId=${owner}` : ''}`) });
  const { change, modal } = useStatusChange();
  const canMove = can('enquiry.update');
  const canDelete = can('enquiry.delete');

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['pipeline'] });
    qc.invalidateQueries({ queryKey: ['enquiries'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const deleteOne = useMutation({
    mutationFn: (id: string) => api.del(`/enquiries/${id}`),
    onSuccess: (_r, id) => {
      setSelectedInvalid((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      refresh();
      toast.success('Invalid lead deleted');
    },
    onError: toast.error,
  });

  const bulkDelete = useMutation({
    mutationFn: (payload: { ids?: string[]; allInvalid?: boolean }) => api.post<{ deleted: number }>('/enquiries/bulk-delete', payload),
    onSuccess: (r) => {
      setSelectedInvalid(new Set());
      setSelectInvalid(false);
      refresh();
      toast.success(`Deleted ${r.deleted} invalid lead${r.deleted === 1 ? '' : 's'}`);
    },
    onError: toast.error,
  });

  const toggleInvalid = (id: string) => {
    setSelectedInvalid((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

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
            const isInvalid = col.status === 'INVALID';
            const showInvalidDelete = isInvalid && canDelete && col.count > 0;
            const allVisibleSelected = isInvalid && col.items.length > 0 && col.items.every((i) => selectedInvalid.has(i.id));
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
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-bold text-ink dark:text-white">{meta.label}</span>
                    <div className="flex items-center gap-1.5">
                      {showInvalidDelete && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectInvalid((v) => !v);
                            setSelectedInvalid(new Set());
                          }}
                          className={clsx('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition', selectInvalid ? 'bg-forest text-white' : 'bg-white text-ink-muted hover:text-ink dark:bg-navy-700')}
                          title="Select invalid leads to delete"
                        >
                          <CheckSquare className="h-3 w-3" /> {selectInvalid ? 'Done' : 'Select'}
                        </button>
                      )}
                      <span className="rounded-full bg-white px-2 text-xs font-bold text-ink-muted dark:bg-navy-700">{col.count}</span>
                    </div>
                  </div>
                  {value > 0 && <div className="text-[11px] text-ink-faint">Budget {inr(value)}</div>}
                  {['BOOKED', 'LOST', 'NOT_INTERESTED', 'INVALID'].includes(col.status) && <div className="text-[10px] text-ink-faint">Last 30 days</div>}
                  {showInvalidDelete && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-red-200/70 bg-red-50/70 px-2 py-1.5 text-[11px] dark:border-red-900/40 dark:bg-red-950/30">
                      {selectInvalid ? (
                        <>
                          <label className="flex cursor-pointer items-center gap-1.5 font-medium text-ink dark:text-slate-200">
                            <input
                              type="checkbox"
                              className="h-3.5 w-3.5 rounded border-ink-line accent-forest"
                              checked={allVisibleSelected}
                              onChange={(e) => {
                                if (e.target.checked) setSelectedInvalid(new Set(col.items.map((i) => i.id)));
                                else setSelectedInvalid(new Set());
                              }}
                            />
                            Select all ({col.items.length})
                          </label>
                          <button
                            type="button"
                            disabled={!selectedInvalid.size || bulkDelete.isPending}
                            onClick={() => {
                              if (!selectedInvalid.size) return;
                              if (confirm(`Delete ${selectedInvalid.size} selected invalid lead${selectedInvalid.size === 1 ? '' : 's'}?`)) {
                                bulkDelete.mutate({ ids: [...selectedInvalid] });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2 py-0.5 font-semibold text-white hover:bg-red-700 disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" /> Delete ({selectedInvalid.size})
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="text-[10px] text-red-800/80 dark:text-red-200/80">Admin cleanup</span>
                          <button
                            type="button"
                            disabled={bulkDelete.isPending}
                            onClick={() => {
                              if (confirm(`Delete ALL invalid leads (${col.count} shown in last 30 days, plus any older invalid leads)?`)) {
                                bulkDelete.mutate({ allInvalid: true });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2 py-0.5 font-semibold text-white hover:bg-red-700 disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" /> Delete all
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="scroll-thin flex max-h-[calc(100vh-260px)] min-h-[120px] flex-col gap-2 overflow-y-auto">
                  {col.items.map((e) => (
                    <div
                      key={e.id}
                      draggable={canMove && !(isInvalid && selectInvalid)}
                      onDragStart={(ev) => ev.dataTransfer.setData('text/plain', e.id)}
                      className={clsx(
                        'rounded-xl border bg-white p-3 shadow-card dark:bg-navy-700',
                        isInvalid && selectedInvalid.has(e.id) ? 'border-red-400 ring-1 ring-red-300' : 'border-ink-line dark:border-navy-600',
                        canMove && !(isInvalid && selectInvalid) && 'cursor-grab active:cursor-grabbing',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          {isInvalid && canDelete && selectInvalid && (
                            <input
                              type="checkbox"
                              className="mt-0.5 h-4 w-4 shrink-0 rounded border-ink-line accent-forest"
                              checked={selectedInvalid.has(e.id)}
                              onChange={() => toggleInvalid(e.id)}
                              aria-label={`Select ${e.customer?.name ?? e.code}`}
                            />
                          )}
                          <Link to={`/enquiries/${e.id}`} className="min-w-0 font-semibold text-ink hover:text-forest dark:text-white">
                            <span className="block truncate">{customerDisplayName(e.customer)}</span>
                          </Link>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {e.priority === 'HIGH' || e.priority === 'URGENT' ? <span className="chip bg-red-50 !text-[9px] text-red-700">{e.priority}</span> : null}
                          {isInvalid && canDelete && !selectInvalid && (
                            <button
                              type="button"
                              disabled={deleteOne.isPending}
                              onClick={() => {
                                if (confirm(`Delete invalid lead ${e.code} (${customerDisplayName(e.customer)})?`)) {
                                  deleteOne.mutate(e.id);
                                }
                              }}
                              className="rounded-md p-1 text-ink-faint hover:bg-red-50 hover:text-red-600 disabled:opacity-40 dark:hover:bg-red-950/40"
                              title="Delete invalid lead"
                              aria-label={`Delete ${e.code}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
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
