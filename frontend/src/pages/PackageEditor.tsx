import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, Trash2, X } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useLookups } from '../hooks/useLookups';
import { Card, ErrorBox, Field, Input, Loading, PageHeader, Select, Textarea, useToast } from '../components/ui';
import { isoDate } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Day {
  dayNumber: number;
  title: string;
  description: string;
  overnightAt: string;
  meals: string;
}
interface Price {
  packageTypeId: string;
  departureCityId: string;
  seasonLabel: string;
  validFrom: string;
  validTo: string;
  pricePerPerson: number;
}
interface Pkg {
  name: string;
  destinationId: string;
  categoryId: string;
  nights: number;
  days: number;
  startingPrice: number;
  priceConfirmed: boolean;
  description: string;
  tags: string[];
  highlights: string[];
  inclusions: string[];
  exclusions: string[];
  season: string;
  coverImage: string;
  isInternational: boolean;
  isActive: boolean;
  departureCityIds: string[];
  packageTypeIds: string[];
  itineraryDays: Day[];
  prices: Price[];
}

const blank: Pkg = {
  name: '', destinationId: '', categoryId: '', nights: 1, days: 2, startingPrice: 0, priceConfirmed: false, description: '', tags: [], highlights: [], inclusions: [], exclusions: [],
  season: '', coverImage: '', isInternational: false, isActive: true, departureCityIds: [], packageTypeIds: [], itineraryDays: [], prices: [],
};

const fromServer = (p: any): Pkg => ({
  name: p.name,
  destinationId: p.destinationId,
  categoryId: p.categoryId ?? '',
  nights: p.nights,
  days: p.days,
  startingPrice: Number(p.startingPrice),
  priceConfirmed: p.priceConfirmed,
  description: p.description ?? '',
  tags: p.tags ?? [],
  highlights: p.highlights ?? [],
  inclusions: p.inclusions ?? [],
  exclusions: p.exclusions ?? [],
  season: p.season ?? '',
  coverImage: p.coverImage ?? '',
  isInternational: p.isInternational,
  isActive: p.isActive,
  departureCityIds: p.departureCities.map((c: any) => c.id),
  packageTypeIds: p.packageTypes.map((t: any) => t.id),
  itineraryDays: p.itineraryDays.map((d: any) => ({ dayNumber: d.dayNumber, title: d.title, description: d.description ?? '', overnightAt: d.overnightAt ?? '', meals: d.meals ?? '' })),
  prices: p.prices.map((x: any) => ({ packageTypeId: x.packageTypeId, departureCityId: x.departureCityId ?? '', seasonLabel: x.seasonLabel ?? '', validFrom: isoDate(x.validFrom), validTo: isoDate(x.validTo), pricePerPerson: Number(x.pricePerPerson) })),
});

export default function PackageEditor() {
  const { id } = useParams();
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['package', id], queryFn: () => api.get(`/catalogue/packages/${id}`), enabled: !!id });
  if (id && isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  return <Editor key={id ?? 'new'} id={id} initial={id ? fromServer(data) : blank} />;
}

function Editor({ id, initial }: { id?: string; initial: Pkg }) {
  const { can } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: l } = useLookups();
  const [p, setP] = useState<Pkg>(initial);
  const editable = can('package.manage');
  const set = <K extends keyof Pkg>(k: K, v: Pkg[K]) => setP((s) => ({ ...s, [k]: v }));

  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...p,
        categoryId: p.categoryId || null,
        description: p.description || null,
        season: p.season || null,
        coverImage: p.coverImage || null,
        itineraryDays: p.itineraryDays.map((d) => ({ ...d, description: d.description || null, overnightAt: d.overnightAt || null, meals: d.meals || null })),
        prices: p.prices.filter((x) => x.packageTypeId).map((x) => ({ ...x, departureCityId: x.departureCityId || null, seasonLabel: x.seasonLabel || null, validFrom: x.validFrom || null, validTo: x.validTo || null })),
      };
      return id ? api.put<any>(`/catalogue/packages/${id}`, body) : api.post<any>('/catalogue/packages', body);
    },
    onSuccess: (r) => {
      toast.success('Package saved');
      qc.invalidateQueries({ queryKey: ['packages'] });
      qc.invalidateQueries({ queryKey: ['package', r.id] });
      if (!id) nav(`/packages/${r.id}`, { replace: true });
    },
    onError: toast.error,
  });
  const del = useMutation({ mutationFn: () => api.del(`/catalogue/packages/${id}`), onSuccess: () => (toast.success('Package removed'), nav('/packages')), onError: toast.error });

  const toggleId = (k: 'departureCityIds' | 'packageTypeIds', v: string) => set(k, p[k].includes(v) ? p[k].filter((x) => x !== v) : [...p[k], v]);

  return (
    <div>
      <Link to="/packages" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-forest">
        <ArrowLeft className="h-4 w-4" /> Packages
      </Link>
      <PageHeader
        eyebrow={id ? 'Edit package' : 'New package'}
        title={p.name || 'Untitled package'}
        actions={
          editable && (
            <>
              {id && (
                <button className="btn-ghost btn-sm text-danger" onClick={() => confirm('Remove this package from the catalogue?') && del.mutate()}>
                  <Trash2 className="h-4 w-4" /> Remove
                </button>
              )}
              <button className="btn-primary" disabled={save.isPending || !p.name || !p.destinationId} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : 'Save package'}
              </button>
            </>
          )
        }
      />
      <fieldset disabled={!editable} className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-5">
          <Card title="Basics">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Package name *" className="sm:col-span-2 lg:col-span-4">
                <Input value={p.name} onChange={(e) => set('name', e.target.value)} />
              </Field>
              <Field label="Destination *">
                <Select value={p.destinationId} onChange={(e) => set('destinationId', e.target.value)} placeholder="Select…" options={(l?.destinations ?? []).map((d) => [d.id, d.name] as const)} />
              </Field>
              <Field label="Category">
                <Select value={p.categoryId} onChange={(e) => set('categoryId', e.target.value)} placeholder="—" options={(l?.categories ?? []).map((d) => [d.id, d.name] as const)} />
              </Field>
              <Field label="Nights">
                <Input type="number" min={0} value={p.nights} onChange={(e) => set('nights', Number(e.target.value))} />
              </Field>
              <Field label="Days">
                <Input type="number" min={1} value={p.days} onChange={(e) => set('days', Number(e.target.value))} />
              </Field>
              <Field label="Starting price (₹ per person)" hint="As shown on the website (“starts from”)">
                <Input type="number" min={0} value={p.startingPrice} onChange={(e) => set('startingPrice', Number(e.target.value))} />
              </Field>
              <Field label="Season">
                <Input value={p.season} onChange={(e) => set('season', e.target.value)} placeholder="e.g. May – Oct" />
              </Field>
              <Field label="Cover image URL" className="sm:col-span-2">
                <Input value={p.coverImage} onChange={(e) => set('coverImage', e.target.value)} placeholder="https://travelbitholidays.co/img/…" />
              </Field>
              <Field label="Description" className="sm:col-span-2 lg:col-span-4">
                <Textarea rows={3} value={p.description} onChange={(e) => set('description', e.target.value)} />
              </Field>
              <div className="flex flex-wrap gap-4 text-sm sm:col-span-2 lg:col-span-4">
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="accent-forest" checked={p.priceConfirmed} onChange={(e) => set('priceConfirmed', e.target.checked)} /> Price & duration confirmed
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="accent-forest" checked={p.isInternational} onChange={(e) => set('isInternational', e.target.checked)} /> International (TCS)
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="accent-forest" checked={p.isActive} onChange={(e) => set('isActive', e.target.checked)} /> Active
                </label>
              </div>
            </div>
          </Card>

          <Card
            title="Day-wise itinerary"
            actions={editable && <button type="button" className="btn-outline btn-sm" onClick={() => set('itineraryDays', [...p.itineraryDays, { dayNumber: p.itineraryDays.length + 1, title: '', description: '', overnightAt: '', meals: '' }])}><Plus className="h-4 w-4" /> Add day</button>}
          >
            {!p.itineraryDays.length && <div className="text-sm text-ink-muted">No days yet.</div>}
            <div className="space-y-3">
              {p.itineraryDays.map((d, i) => {
                const upd = (patch: Partial<Day>) => set('itineraryDays', p.itineraryDays.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div key={i} className="rounded-xl border border-ink-line p-3 dark:border-navy-600">
                    <div className="flex items-center gap-2">
                      <span className="grid h-8 w-14 shrink-0 place-items-center rounded-lg bg-forest text-xs font-bold text-white">Day {d.dayNumber}</span>
                      <input className="input" placeholder="Title" value={d.title} onChange={(e) => upd({ title: e.target.value })} />
                      {editable && (
                        <button type="button" className="btn-ghost btn-sm !px-2 text-danger" onClick={() => set('itineraryDays', p.itineraryDays.filter((_, j) => j !== i).map((x, j) => ({ ...x, dayNumber: j + 1 })))} aria-label="Remove day">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                    <textarea className="input mt-2" rows={3} placeholder="What happens on this day" value={d.description} onChange={(e) => upd({ description: e.target.value })} />
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <input className="input" placeholder="Overnight at" value={d.overnightAt} onChange={(e) => upd({ overnightAt: e.target.value })} />
                      <input className="input" placeholder="Meals (B/D)" value={d.meals} onChange={(e) => upd({ meals: e.target.value })} />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card title="Price matrix" actions={editable && <button type="button" className="btn-outline btn-sm" onClick={() => set('prices', [...p.prices, { packageTypeId: '', departureCityId: '', seasonLabel: '', validFrom: '', validTo: '', pricePerPerson: 0 }])}><Plus className="h-4 w-4" /> Add price</button>}>
            {!p.prices.length && <div className="text-sm text-ink-muted">Optional: per-person price by package type (Standard / Deluxe / Luxury), departure city and season.</div>}
            <div className="space-y-2">
              {p.prices.map((x, i) => {
                const upd = (patch: Partial<Price>) => set('prices', p.prices.map((y, j) => (j === i ? { ...y, ...patch } : y)));
                return (
                  <div key={i} className="grid grid-cols-2 gap-2 rounded-xl border border-ink-line p-2 sm:grid-cols-6 dark:border-navy-600">
                    <select className="input" value={x.packageTypeId} onChange={(e) => upd({ packageTypeId: e.target.value })} aria-label="Package type">
                      <option value="">Type…</option>
                      {(l?.packageTypes ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <select className="input" value={x.departureCityId} onChange={(e) => upd({ departureCityId: e.target.value })} aria-label="Departure city">
                      <option value="">Any city</option>
                      {(l?.departureCities ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <input className="input" placeholder="Season label" value={x.seasonLabel} onChange={(e) => upd({ seasonLabel: e.target.value })} />
                    <input className="input" type="date" value={x.validFrom} onChange={(e) => upd({ validFrom: e.target.value })} aria-label="Valid from" />
                    <input className="input" type="date" value={x.validTo} onChange={(e) => upd({ validTo: e.target.value })} aria-label="Valid to" />
                    <div className="flex gap-1">
                      <input className="input" type="number" min={0} value={x.pricePerPerson} onChange={(e) => upd({ pricePerPerson: Number(e.target.value) })} aria-label="Price per person" />
                      {editable && (
                        <button type="button" className="btn-ghost btn-sm !px-2 text-danger" onClick={() => set('prices', p.prices.filter((_, j) => j !== i))} aria-label="Remove">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Departure cities">
            <div className="flex flex-wrap gap-1.5">
              {(l?.departureCities ?? []).map((c) => (
                <button type="button" key={c.id} onClick={() => toggleId('departureCityIds', c.id)} className={`chip !py-1 ${p.departureCityIds.includes(c.id) ? 'bg-forest text-white' : 'bg-slate-100 text-ink-body dark:bg-navy-700'}`}>
                  {c.name}
                </button>
              ))}
            </div>
          </Card>
          <Card title="Package types">
            <div className="flex flex-wrap gap-1.5">
              {(l?.packageTypes ?? []).map((c) => (
                <button type="button" key={c.id} onClick={() => toggleId('packageTypeIds', c.id)} className={`chip !py-1 ${p.packageTypeIds.includes(c.id) ? 'bg-forest text-white' : 'bg-slate-100 text-ink-body dark:bg-navy-700'}`}>
                  {c.name}
                </button>
              ))}
            </div>
          </Card>
          <Chips title="Highlights" items={p.highlights} onChange={(v) => set('highlights', v)} />
          <Chips title="Inclusions" items={p.inclusions} onChange={(v) => set('inclusions', v)} />
          <Chips title="Exclusions" items={p.exclusions} onChange={(v) => set('exclusions', v)} />
          <Chips title="Tags" items={p.tags} onChange={(v) => set('tags', v)} />
        </div>
      </fieldset>
    </div>
  );
}

function Chips({ title, items, onChange }: { title: string; items: string[]; onChange: (v: string[]) => void }) {
  const [v, setV] = useState('');
  const add = () => {
    if (v.trim()) onChange([...items, v.trim()]);
    setV('');
  };
  return (
    <Card title={title}>
      <ul className="mb-2 space-y-1 text-sm">
        {items.map((x, i) => (
          <li key={i} className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1 dark:bg-navy-700">
            <span>{x}</span>
            <button type="button" className="text-ink-faint hover:text-danger" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Remove">
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input className="input" value={v} placeholder="Add and press Enter" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} />
        <button type="button" className="btn-outline btn-sm" onClick={add}>
          Add
        </button>
      </div>
    </Card>
  );
}
