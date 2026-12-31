import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Filter, MessageCircle, MessagesSquare, Phone, Save, Trash2, X } from 'lucide-react';
import { api, downloadFile, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useLookups, salesUsers } from '../hooks/useLookups';
import { Card, Empty, ErrorBox, Loading, PageHeader, Pagination, Select, useToast } from '../components/ui';
import { EnquiryStatus } from '../components/StatusChip';
import { LeadTierBadge } from '../components/AutomationBits';
import { ago, customerDisplayName, dateTime, telLink, waLink } from '../utils/format';
import { ENQUIRY_STATUSES, SOURCES, GROUP_SIZES, groupLabel } from '../utils/labels';
import { chatLink, sourceToTab } from '../utils/channels';

/* eslint-disable @typescript-eslint/no-explicit-any */
const FILTER_KEYS = ['q', 'status', 'source', 'destinationId', 'assignedToId', 'followUp', 'groupSize', 'from', 'to', 'utmCampaign', 'travelMonth'] as const;

export default function Enquiries() {
  const [sp, setSp] = useSearchParams();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: lookups } = useLookups();
  const [selected, setSelected] = useState<string[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [assignTo, setAssignTo] = useState('');
  const page = Number(sp.get('page') || 1);

  const { data: inboxStatus } = useQuery<{ whatsapp?: { status: string }; email?: { status: string } }>({
    queryKey: ['inbox', 'status'],
    queryFn: () => api.get('/inbox/status'),
    enabled: can('inbox.use'),
    staleTime: 60_000,
  });
  // "Online" = messages go out automatically. Offline chat still works: messages are saved
  // and the consultant gets a button to send them from WhatsApp / their email app.
  const chatOnline = inboxStatus?.whatsapp?.status === 'CONNECTED' || inboxStatus?.email?.status === 'CONNECTED';
  const canChat = can('inbox.use');

  const filters = useMemo(() => Object.fromEntries(FILTER_KEYS.map((k) => [k, sp.get(k) || undefined])), [sp]);
  const [searchText, setSearchText] = useState(filters.q ?? '');
  const [suggestText, setSuggestText] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSearchText(filters.q ?? '');
  }, [filters.q]);

  // 1-second debounce: auto-filters the Enquiries table when the user pauses typing.
  useEffect(() => {
    const trimmed = searchText.trim();
    if (trimmed === (filters.q ?? '')) return;
    const t = setTimeout(() => set('q', trimmed || undefined), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText]);

  // Fast 250ms debounce for live search suggestions dropdown (no Enter needed).
  useEffect(() => {
    const trimmed = searchText.trim();
    if (trimmed.length < 2) {
      setSuggestText('');
      return;
    }
    const t = setTimeout(() => setSuggestText(trimmed), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) setShowSuggestions(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const suggestions = useQuery<{ items: any[] }>({
    queryKey: ['enquiries', 'suggest', suggestText],
    queryFn: () => api.get(`/enquiries${qs({ q: suggestText, pageSize: 6 })}`),
    enabled: showSuggestions && suggestText.length >= 2,
    staleTime: 10_000,
  });

  const set = (k: string, v?: string) => {
    const next = new URLSearchParams(sp);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setSp(next, { replace: true });
    setSelected([]);
  };
  const query = qs({ ...filters, page, pageSize: 25 });
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['enquiries', query], queryFn: () => api.get(`/enquiries${query}`), refetchInterval: 10_000, placeholderData: (p: any) => p });
  const saved = useQuery<any[]>({ queryKey: ['saved-filters'], queryFn: () => api.get('/enquiries/saved-filters') });

  const bulk = useMutation({
    mutationFn: () => api.post<{ updated: number }>('/enquiries/bulk-assign', { ids: selected, assignedToId: assignTo }),
    onSuccess: (r) => {
      toast.success(`${r.updated} enquiries reassigned`);
      setSelected([]);
      qc.invalidateQueries({ queryKey: ['enquiries'] });
    },
    onError: toast.error,
  });
  const bulkDelete = useMutation({
    mutationFn: (ids: string[]) => api.post<{ deleted: number }>('/enquiries/bulk-delete', { ids }),
    onSuccess: (r) => {
      toast.success(`${r.deleted} ${r.deleted === 1 ? 'enquiry' : 'enquiries'} deleted`);
      setSelected([]);
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['sidebar', 'channels'] });
    },
    onError: toast.error,
  });
  const delOne = useMutation({
    mutationFn: (id: string) => api.del(`/enquiries/${id}`),
    onSuccess: (_r, id) => {
      toast.success('Enquiry deleted');
      setSelected((s) => s.filter((x) => x !== id));
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['sidebar', 'channels'] });
    },
    onError: toast.error,
  });
  const canSelect = can('enquiry.assign') || can('enquiry.delete');
  const saveFilter = useMutation({
    mutationFn: (name: string) => api.post('/enquiries/saved-filters', { name, filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) }),
    onSuccess: () => {
      toast.success('Filter saved');
      qc.invalidateQueries({ queryKey: ['saved-filters'] });
    },
    onError: toast.error,
  });

  const items: any[] = data?.items ?? [];
  const allChecked = items.length > 0 && items.every((i) => selected.includes(i.id));
  const activeFilters = FILTER_KEYS.filter((k) => k !== 'q' && k !== 'status' && filters[k]);
  const totalOpen = data ? Object.entries<number>(data.statusCounts).reduce((s, [k, n]) => (k === 'INVALID' ? s : s + n), 0) : undefined;

  const exportAs = (format: 'csv' | 'xlsx') => downloadFile(`/enquiries${qs({ ...filters, format })}`).catch(toast.error);

  return (
    <div>
      <PageHeader
        eyebrow="Sales"
        title="Enquiries"
        subtitle="Every lead from the website, WhatsApp, calls and ads — with source attribution."
        actions={
          <>
            {can('enquiry.export') && (
              <>
                <button className="btn-outline btn-sm" onClick={() => exportAs('csv')}>
                  <Download className="h-4 w-4" /> CSV
                </button>
                <button className="btn-outline btn-sm" onClick={() => exportAs('xlsx')}>
                  <Download className="h-4 w-4" /> Excel
                </button>
              </>
            )}
          </>
        }
      />

      {/* status tabs */}
      <div className="scroll-thin -mx-1 mb-3 flex gap-1 overflow-x-auto px-1">
        <button className={`chip shrink-0 !py-1.5 !text-xs ${!filters.status ? 'bg-forest text-white' : 'bg-white text-ink-body dark:bg-navy-800'}`} onClick={() => set('status')}>
          All {totalOpen !== undefined && <span className="opacity-70">{totalOpen}</span>}
        </button>
        {ENQUIRY_STATUSES.map((s) => (
          <button key={s.key} className={`chip shrink-0 !py-1.5 !text-xs ${filters.status === s.key ? 'bg-forest text-white' : 'bg-white text-ink-body dark:bg-navy-800'}`} onClick={() => set('status', s.key)}>
            {s.label} <span className="opacity-70">{data?.statusCounts?.[s.key] ?? 0}</span>
          </button>
        ))}
      </div>

      <Card bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-line p-3 dark:border-navy-600">
          <div ref={searchBoxRef} className="relative w-full max-w-xs">
            <input
              className="input pr-8"
              placeholder="Search name, phone, email, ID, package…"
              value={searchText}
              onFocus={() => setShowSuggestions(true)}
              onChange={(e) => {
                setSearchText(e.target.value);
                setShowSuggestions(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setShowSuggestions(false);
                  set('q', searchText.trim() || undefined);
                } else if (e.key === 'Escape') {
                  setShowSuggestions(false);
                }
              }}
            />
            {searchText && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearchText('');
                  setSuggestText('');
                  setShowSuggestions(false);
                  set('q', undefined);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-faint hover:bg-slate-100 hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {showSuggestions && searchText.trim().length >= 2 && (
              <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-xl border border-ink-line bg-white shadow-lift dark:border-navy-600 dark:bg-navy-800">
                {suggestions.isFetching && !suggestions.data ? (
                  <div className="px-3 py-2.5 text-xs text-ink-muted">Searching…</div>
                ) : !suggestions.data?.items?.length ? (
                  <div className="px-3 py-2.5 text-xs text-ink-muted">No matching enquiries</div>
                ) : (
                  suggestions.data.items.map((s) => (
                    <Link
                      key={s.id}
                      to={`/enquiries/${s.id}`}
                      onClick={() => setShowSuggestions(false)}
                      className="flex items-center justify-between gap-2 border-b border-ink-line/50 px-3 py-2 text-left text-xs last:border-0 hover:bg-mint-soft dark:hover:bg-navy-700"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-ink dark:text-white">{customerDisplayName(s.customer)}</div>
                        <div className="truncate text-[11px] text-ink-faint">
                          {s.code} · {s.customer?.phone ?? s.customer?.email ?? '—'}
                          {s.package?.name || s.packageInterest ? ` · ${s.package?.name ?? s.packageInterest}` : ''}
                        </div>
                      </div>
                      <EnquiryStatus status={s.status} />
                    </Link>
                  ))
                )}
              </div>
            )}
          </div>
          <select className="input w-auto" value={filters.followUp ?? ''} onChange={(e) => set('followUp', e.target.value)}>
            <option value="">Any follow-up</option>
            <option value="today">Follow-up today</option>
            <option value="overdue">Follow-up overdue</option>
            <option value="none">No follow-up set</option>
          </select>
          <button className={`btn-outline btn-sm ${activeFilters.length ? '!border-saffron' : ''}`} onClick={() => setShowFilters((s) => !s)}>
            <Filter className="h-4 w-4" /> Filters {activeFilters.length ? `(${activeFilters.length})` : ''}
          </button>
          {!!saved.data?.length && (
            <select
              className="input w-auto"
              value=""
              onChange={(e) => {
                const f = saved.data!.find((x) => x.id === e.target.value);
                if (f) setSp(new URLSearchParams(f.filters as Record<string, string>), { replace: true });
              }}
            >
              <option value="">Saved filters…</option>
              {saved.data.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
          {(activeFilters.length > 0 || filters.status || filters.q) && (
            <>
              <button
                className="btn-ghost btn-sm"
                onClick={() => {
                  const name = prompt('Name this filter');
                  if (name) saveFilter.mutate(name);
                }}
              >
                <Save className="h-4 w-4" /> Save
              </button>
              <button className="btn-ghost btn-sm" onClick={() => setSp(new URLSearchParams(), { replace: true })}>
                <X className="h-4 w-4" /> Clear
              </button>
            </>
          )}
        </div>

        {showFilters && (
          <div className="grid gap-3 border-b border-ink-line bg-slate-50/60 p-3 sm:grid-cols-2 lg:grid-cols-4 dark:border-navy-600 dark:bg-navy-700/40">
            <Select value={filters.source ?? ''} onChange={(e) => set('source', e.target.value)} placeholder="Any source" options={Object.entries(SOURCES)} />
            <Select value={filters.destinationId ?? ''} onChange={(e) => set('destinationId', e.target.value)} placeholder="Any destination" options={(lookups?.destinations ?? []).map((d) => [d.id, d.name] as const)} />
            {can('enquiry.read.all') && (
              <Select value={filters.assignedToId ?? ''} onChange={(e) => set('assignedToId', e.target.value)} placeholder="Any consultant" options={[['unassigned', '— Unassigned —'] as const, ...salesUsers(lookups).map((u) => [u.id, u.name] as const)]} />
            )}
            <Select value={filters.groupSize ?? ''} onChange={(e) => set('groupSize', e.target.value)} placeholder="Any group size" options={GROUP_SIZES} />
            <label className="text-xs">
              <span className="label">Created from</span>
              <input type="date" className="input" value={filters.from ?? ''} onChange={(e) => set('from', e.target.value)} />
            </label>
            <label className="text-xs">
              <span className="label">Created to</span>
              <input type="date" className="input" value={filters.to ?? ''} onChange={(e) => set('to', e.target.value)} />
            </label>
            <label className="text-xs">
              <span className="label">Travel month</span>
              <input type="month" className="input" value={filters.travelMonth ?? ''} onChange={(e) => set('travelMonth', e.target.value)} />
            </label>
            <label className="text-xs">
              <span className="label">UTM campaign</span>
              <input className="input" defaultValue={filters.utmCampaign} onBlur={(e) => set('utmCampaign', e.target.value.trim())} />
            </label>
          </div>
        )}

        {selected.length > 0 && canSelect && (
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-line bg-saffron-50 px-3 py-2 text-sm dark:border-navy-600 dark:bg-navy-700">
            <b>{selected.length} selected</b>
            {can('enquiry.assign') && (
              <>
                <select className="input w-auto" value={assignTo} onChange={(e) => setAssignTo(e.target.value)}>
                  <option value="">Assign to…</option>
                  {salesUsers(lookups).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
                <button className="btn-forest btn-sm" disabled={!assignTo || bulk.isPending} onClick={() => bulk.mutate()}>
                  Reassign
                </button>
              </>
            )}
            {can('enquiry.delete') && (
              <button
                type="button"
                className="btn-sm inline-flex items-center gap-1 rounded-lg bg-danger px-2.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                disabled={bulkDelete.isPending}
                onClick={() => {
                  if (window.confirm(`Delete ${selected.length} selected ${selected.length === 1 ? 'enquiry' : 'enquiries'}?`)) {
                    bulkDelete.mutate(selected);
                  }
                }}
              >
                <Trash2 className="h-3.5 w-3.5" /> {bulkDelete.isPending ? 'Deleting…' : 'Delete selected'}
              </button>
            )}
            <button className="btn-ghost btn-sm" onClick={() => setSelected([])}>
              Cancel
            </button>
          </div>
        )}

        <ErrorBox error={error} />
        {isLoading ? (
          <Loading />
        ) : !items.length ? (
          <Empty title="No enquiries match" hint="Try clearing filters, or add one with “New Enquiry”." />
        ) : (
          <>
            {/* desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="table-base">
                <thead>
                  <tr>
                    {canSelect && (
                      <th className="w-8">
                        <input type="checkbox" className="accent-forest" checked={allChecked} onChange={(e) => setSelected(e.target.checked ? items.map((i) => i.id) : [])} aria-label="Select all" />
                      </th>
                    )}
                    <th>Enquiry</th>
                    <th>Customer</th>
                    <th>Requirement</th>
                    <th>Source</th>
                    <th>Owner</th>
                    <th>Status</th>
                    <th>Next follow-up</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((e) => {
                    const overdue = e.nextFollowUpAt && new Date(e.nextFollowUpAt) < new Date();
                    return (
                      <tr key={e.id}>
                        {canSelect && (
                          <td>
                            <input type="checkbox" className="accent-forest" checked={selected.includes(e.id)} onChange={(ev) => setSelected((s) => (ev.target.checked ? [...s, e.id] : s.filter((x) => x !== e.id)))} aria-label={`Select ${e.code}`} />
                          </td>
                        )}
                        <td className="whitespace-nowrap">
                          <Link to={`/enquiries/${e.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                            {e.code}
                          </Link>
                          <div className="text-xs text-ink-faint">{ago(e.createdAt)}</div>
                        </td>
                        <td>
                          <div className="font-medium text-ink dark:text-white">{customerDisplayName(e.customer, '—')}</div>
                          <div className="text-xs text-ink-faint">{e.customer?.phone ?? e.customer?.email}</div>
                        </td>
                        <td className="max-w-[260px]">
                          <div className="truncate">{e.package?.name ?? e.packageInterest ?? e.destination?.name ?? '—'}</div>
                          <div className="truncate text-xs text-ink-faint">
                            {[e.travelDateText, e.paxCount ? `${e.paxCount} pax` : e.groupSize ? groupLabel(e.groupSize) : null, e.departureCity].filter(Boolean).join(' · ') || '—'}
                          </div>
                        </td>
                        <td>
                          <div className="text-xs font-semibold">{SOURCES[e.source] ?? e.source}</div>
                          <div className="max-w-[160px] truncate text-[11px] text-ink-faint">{e.formName ?? e.utmCampaign ?? ''}</div>
                        </td>
                        <td className="whitespace-nowrap">{e.assignedTo?.name ?? <span className="text-danger">Unassigned</span>}</td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1">
                            <EnquiryStatus status={e.status} />
                            <LeadTierBadge tier={e.leadTier} score={e.leadScore} reason={e.leadScoreReason} />
                          </div>
                        </td>
                        <td className={`whitespace-nowrap text-xs ${overdue ? 'font-semibold text-danger' : ''}`}>{e.nextFollowUpAt ? dateTime(e.nextFollowUpAt) : '—'}</td>
                        <td>
                          <div className="flex items-center gap-1">
                            {canChat && e.customer?.id ? (
                              <>
                                <Link
                                  to={chatLink(e.customer.id, sourceToTab(e.source))}
                                  className="btn-ghost btn-sm relative !px-2 text-forest hover:bg-mint-soft"
                                  title={`Chat with ${e.customer.name} in the CRM${chatOnline ? '' : ' (channels offline – messages are saved and sent manually)'}`}
                                  aria-label="Chat"
                                >
                                  <MessagesSquare className="h-4 w-4" />
                                  <span className={`absolute right-1 top-1 h-2 w-2 rounded-full ring-1 ring-white ${chatOnline ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                                </Link>
                                {e.customer.phone && (
                                  <Link to={chatLink(e.customer.id, 'phone')} className="btn-ghost btn-sm !px-2" title="Call and log the outcome" aria-label="Call">
                                    <Phone className="h-4 w-4" />
                                  </Link>
                                )}
                                {(e.customer.whatsapp || e.customer.phone) && (
                                  <Link to={chatLink(e.customer.id, 'whatsapp')} className="btn-ghost btn-sm !px-2 text-wa-from" title="WhatsApp chat" aria-label="WhatsApp">
                                    <MessageCircle className="h-4 w-4" />
                                  </Link>
                                )}
                              </>
                            ) : (
                              <>
                                {e.customer?.phone && (
                                  <a href={telLink(e.customer.phone)} className="btn-ghost btn-sm !px-2" aria-label="Call">
                                    <Phone className="h-4 w-4" />
                                  </a>
                                )}
                                {(e.customer?.whatsapp || e.customer?.phone) && (
                                  <a href={waLink(e.customer.whatsapp || e.customer.phone)} target="_blank" rel="noreferrer" className="btn-ghost btn-sm !px-2 text-wa-from" aria-label="WhatsApp">
                                    <MessageCircle className="h-4 w-4" />
                                  </a>
                                )}
                              </>
                            )}
                            {can('enquiry.delete') && (
                              <button
                                type="button"
                                className="btn-ghost btn-sm !px-2 text-danger hover:bg-red-50"
                                title={`Delete ${e.code}`}
                                aria-label={`Delete ${e.code}`}
                                disabled={delOne.isPending}
                                onClick={() => {
                                  if (window.confirm(`Delete ${e.code} (${e.customer?.name ?? 'this lead'})?`)) {
                                    delOne.mutate(e.id);
                                  }
                                }}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {/* mobile cards */}
            <ul className="divide-y divide-ink-line md:hidden dark:divide-navy-600">
              {items.map((e) => (
                <li key={e.id} className="p-3">
                  <Link to={`/enquiries/${e.id}`} className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold">{e.customer?.name ?? '—'}</div>
                      <div className="truncate text-xs text-ink-muted">{e.package?.name ?? e.packageInterest ?? '—'}</div>
                      <div className="text-[11px] text-ink-faint">
                        {e.code} · {SOURCES[e.source]} · {ago(e.createdAt)}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <EnquiryStatus status={e.status} />
                      <LeadTierBadge tier={e.leadTier} score={e.leadScore} />
                    </div>
                  </Link>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {canChat && e.customer?.id && (
                      <Link
                        to={chatLink(e.customer.id, sourceToTab(e.source))}
                        className="btn-sm inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-forest"
                      >
                        <span className={`h-2 w-2 rounded-full ${chatOnline ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                        <MessagesSquare className="h-3.5 w-3.5" /> Chat
                      </Link>
                    )}
                    {/* on a phone, Call dials straight away; log the outcome from the chat afterwards */}
                    {e.customer?.phone && (
                      <a href={telLink(e.customer.phone)} className="btn-outline btn-sm">
                        <Phone className="h-3.5 w-3.5" /> Call
                      </a>
                    )}
                    {(e.customer?.whatsapp || e.customer?.phone) &&
                      (canChat && e.customer?.id ? (
                        <Link to={chatLink(e.customer.id, 'whatsapp')} className="btn-wa btn-sm">
                          <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                        </Link>
                      ) : (
                        <a href={waLink(e.customer.whatsapp || e.customer.phone)} target="_blank" rel="noreferrer" className="btn-wa btn-sm">
                          <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                        </a>
                      ))}
                    {can('enquiry.delete') && (
                      <button
                        type="button"
                        className="btn-outline btn-sm border-red-200 text-danger hover:bg-red-50"
                        disabled={delOne.isPending}
                        onClick={() => {
                          if (window.confirm(`Delete ${e.code} (${e.customer?.name ?? 'this lead'})?`)) {
                            delOne.mutate(e.id);
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={(p) => set('page', String(p))} />
          </>
        )}
      </Card>
    </div>
  );
}
