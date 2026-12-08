import { useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LogOut, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Field, Input, Loading, Logo, Notice, Select, Textarea, useToast } from '../components/ui';
import { StatusPill } from '../components/StatusChip';
import { ago, date, inr, isoDate } from '../utils/format';
import { HOTEL_CATEGORIES, groupLabel, hotelLabel } from '../utils/labels';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Restricted portal for partner agents: anonymised requirements only. */
export default function Portal() {
  const { user, logout } = useAuth();
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 flex h-16 items-center justify-between bg-forest px-4 text-white sm:px-6">
        <Logo light />
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden sm:inline">{user?.name} · Partner portal</span>
          <button className="btn-ghost btn-sm !text-white hover:!bg-white/10" onClick={logout}>
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">
        <Routes>
          <Route index element={<List />} />
          <Route path="enquiries/:id" element={<Detail />} />
        </Routes>
      </main>
    </div>
  );
}

function List() {
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['portal'], queryFn: () => api.get('/portal/enquiries') });
  return (
    <div>
      <div className="mb-4">
        <div className="eyebrow-saffron">TravelBit partner portal</div>
        <h1 className="text-2xl font-extrabold">Requirements shared with you</h1>
        <p className="mt-1 flex items-center gap-1 text-sm text-ink-muted">
          <ShieldCheck className="h-4 w-4" /> Customer identity and contact details are never shared.
        </p>
      </div>
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Card>
          <Empty title="Nothing shared yet" hint="You will be notified when TravelBit shares a requirement with you." />
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {data.map((s) => (
            <Link key={s.enquiry.id} to={`/portal/enquiries/${s.enquiry.id}`} className="card block p-4 hover:shadow-lift">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-ink-muted">
                    {s.enquiry.code} · shared {ago(s.sharedAt)}
                  </div>
                  <div className="mt-1 font-semibold">{s.enquiry.package?.name ?? s.enquiry.packageInterest ?? s.enquiry.destination?.name ?? 'Custom requirement'}</div>
                  <div className="text-sm text-ink-muted">
                    {[s.enquiry.travelDateText, s.enquiry.paxCount ? `${s.enquiry.paxCount} pax` : null, s.enquiry.departureCity].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <StatusPill status={s.shareStatus} />
              </div>
              {s.myQuote && (
                <div className="mt-2 text-sm">
                  Your quote: <b>{inr(s.myQuote.totalAmount)}</b> <StatusPill status={s.myQuote.status} />
                </div>
              )}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function Detail() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['portal', id], queryFn: () => api.get(`/portal/enquiries/${id}`) });
  const decline = useMutation({ mutationFn: () => api.post(`/portal/enquiries/${id}/decline`), onSuccess: () => (qc.invalidateQueries({ queryKey: ['portal'] }), nav('/portal')), onError: toast.error });
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorBox error={error} />;
  const e = data.enquiry;
  const decided = data.myQuote && data.myQuote.status !== 'SUBMITTED';
  return (
    <div>
      <Link to="/portal" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-forest">
        <ArrowLeft className="h-4 w-4" /> All requirements
      </Link>
      <div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]">
        <Card title={`Requirement ${e.code}`}>
          <dl className="grid grid-cols-[120px_1fr] gap-y-2 text-sm">
            <dt className="text-ink-muted">Destination</dt>
            <dd>{e.destination?.name ?? '—'}</dd>
            <dt className="text-ink-muted">Package</dt>
            <dd>
              {e.package ? `${e.package.name} (${e.package.nights}N/${e.package.days}D)` : e.packageInterest ?? '—'}
            </dd>
            <dt className="text-ink-muted">Travel</dt>
            <dd>{e.travelDateText ?? e.travelMonth ?? '—'}</dd>
            <dt className="text-ink-muted">Travellers</dt>
            <dd>
              {e.paxCount ? `${e.paxCount} pax` : '—'} {e.groupSize ? `· ${groupLabel(e.groupSize)}` : ''}
              {(e.adults || e.children || e.seniors) && (
                <div className="text-xs text-ink-faint">
                  {e.adults ?? 0} adults · {e.children ?? 0} children · {e.seniors ?? 0} seniors
                </div>
              )}
            </dd>
            <dt className="text-ink-muted">From</dt>
            <dd>{e.departureCity ?? '—'}</dd>
            <dt className="text-ink-muted">Hotel</dt>
            <dd>{e.hotelCategory ? hotelLabel(e.hotelCategory) : e.packageTypePref ?? '—'}</dd>
            <dt className="text-ink-muted">Budget</dt>
            <dd>{e.budget ? inr(e.budget) : '—'}</dd>
          </dl>
          {e.specialRequirements && <div className="mt-3 whitespace-pre-wrap rounded-xl bg-saffron-50 p-3 text-sm dark:bg-navy-700">{e.specialRequirements}</div>}
        </Card>
        {decided ? (
          <Card title="Your quote">
            <Notice tone={data.myQuote.status === 'SELECTED' ? 'success' : 'info'}>
              {data.myQuote.status === 'SELECTED' ? 'Your quote was selected. TravelBit operations will contact you.' : 'This requirement has been decided.'}
            </Notice>
            <div className="mt-3 font-display text-2xl font-extrabold">{inr(data.myQuote.totalAmount)}</div>
          </Card>
        ) : data.shareStatus === 'DECLINED' ? (
          <Card>
            <Empty title="You declined this requirement" />
          </Card>
        ) : (
          <QuoteForm id={id!} existing={data.myQuote} onDecline={() => confirm('Decline this requirement?') && decline.mutate()} />
        )}
      </div>
    </div>
  );
}

function QuoteForm({ id, existing, onDecline }: { id: string; existing: any; onDecline: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    totalAmount: existing?.totalAmount ?? '',
    hotelCategory: existing?.hotelCategory ?? '',
    vehicle: existing?.vehicle ?? '',
    inclusions: (existing?.inclusions ?? []).join('\n'),
    exclusions: (existing?.exclusions ?? []).join('\n'),
    itinerary: existing?.itinerary ?? '',
    validUntil: isoDate(existing?.validUntil),
    notes: existing?.notes ?? '',
  });
  const lines = (s: string) =>
    s
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);
  const m = useMutation({
    mutationFn: () =>
      api.post(`/portal/enquiries/${id}/quote`, {
        totalAmount: Number(v.totalAmount),
        hotelCategory: v.hotelCategory || null,
        vehicle: v.vehicle || null,
        inclusions: lines(v.inclusions),
        exclusions: lines(v.exclusions),
        itinerary: v.itinerary || null,
        validUntil: v.validUntil || null,
        notes: v.notes || null,
      }),
    onSuccess: () => {
      toast.success(existing ? 'Quote updated' : 'Quote submitted');
      qc.invalidateQueries({ queryKey: ['portal'] });
    },
    onError: toast.error,
  });
  const f = (k: keyof typeof v) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Card title={existing ? `Update your quote (submitted ${date(existing.submittedAt)})` : 'Submit your quote'}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Total land cost for the group (₹) *">
          <Input type="number" min={1} {...f('totalAmount')} />
        </Field>
        <Field label="Hotel category">
          <Select {...f('hotelCategory')} placeholder="—" options={HOTEL_CATEGORIES} />
        </Field>
        <Field label="Vehicle">
          <Input {...f('vehicle')} placeholder="e.g. Innova Crysta" />
        </Field>
        <Field label="Valid until">
          <Input type="date" {...f('validUntil')} />
        </Field>
        <Field label="Inclusions (one per line)">
          <Textarea rows={4} {...f('inclusions')} />
        </Field>
        <Field label="Exclusions (one per line)">
          <Textarea rows={4} {...f('exclusions')} />
        </Field>
        <Field label="Day-wise itinerary" className="sm:col-span-2" hint="One line per day, e.g. “Day 1: Haridwar to Barkot”">
          <Textarea rows={5} {...f('itinerary')} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea {...f('notes')} />
        </Field>
      </div>
      <div className="mt-4 flex justify-between gap-2">
        <button className="btn-ghost text-danger" onClick={onDecline}>
          Decline
        </button>
        <button className="btn-primary" disabled={!Number(v.totalAmount) || m.isPending} onClick={() => m.mutate()}>
          {existing ? 'Update quote' : 'Submit quote'}
        </button>
      </div>
    </Card>
  );
}
