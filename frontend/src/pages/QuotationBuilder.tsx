import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, FileText, Mail, MessageCircle, Plus, Send, Trash2, X, CalendarCheck, ArrowUp, ArrowDown, Sparkles } from 'lucide-react';
import { api } from '../services/api';
import { useFileViewer } from '../components/files/FileViewer';
import { quoteFile } from '../components/files/quoteFile';
import { useAuth } from '../contexts/AuthContext';
import { useLookups, opsUsers } from '../hooks/useLookups';
import { Card, ErrorBox, Field, Input, Loading, Modal, Notice, PageHeader, Select, Textarea, useToast } from '../components/ui';
import { StatusPill } from '../components/StatusChip';
import { SendResult, type SendResultData } from '../components/SendResult';
import { HOTEL_CATEGORIES, SERVICE_TYPES } from '../utils/labels';
import { inr, inr2, isoDate, waLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Item {
  type: string;
  description: string;
  dayNumber: number | '';
  quantity: number;
  unitCost: number;
  unitSell: number | '';
  supplierId: string;
}
interface Day {
  dayNumber: number;
  title: string;
  description: string;
  overnightAt: string;
  meals: string;
}
interface Draft {
  enquiryId: string;
  packageId: string;
  title: string;
  travelStart: string;
  travelEnd: string;
  adults: number;
  children: number;
  hotelCategory: string;
  departureCity: string;
  isInternational: boolean;
  markupPct: number;
  discountType: 'NONE' | 'PERCENT' | 'FLAT';
  discountValue: number;
  items: Item[];
  itinerary: Day[];
  inclusions: string[];
  exclusions: string[];
  terms: string;
  paymentTerms: string;
  cancellationPolicy: string;
  validUntil: string;
  sourceAgentQuoteId?: string | null;
}

const blankItem = (): Item => ({ type: 'HOTEL', description: '', dayNumber: '', quantity: 1, unitCost: 0, unitSell: '', supplierId: '' });

function fromServer(src: any, enquiryId: string): Draft {
  return {
    enquiryId,
    packageId: src.packageId ?? '',
    title: src.title ?? '',
    travelStart: isoDate(src.travelStart),
    travelEnd: isoDate(src.travelEnd),
    adults: src.adults ?? 2,
    children: src.children ?? 0,
    hotelCategory: src.hotelCategory ?? '',
    departureCity: src.departureCity ?? '',
    isInternational: !!src.isInternational,
    markupPct: Number(src.markupPct ?? 0),
    discountType: src.discountType ?? 'NONE',
    discountValue: Number(src.discountValue ?? 0),
    items: (src.items ?? []).map((i: any) => ({
      type: i.type,
      description: i.description,
      dayNumber: i.dayNumber ?? '',
      quantity: Number(i.quantity ?? 1),
      unitCost: Number(i.unitCost ?? 0),
      unitSell: i.unitSell === null || i.unitSell === undefined ? '' : Number(i.unitSell),
      supplierId: i.supplierId ?? '',
    })),
    itinerary: (Array.isArray(src.itinerary) ? src.itinerary : []).map((d: any) => ({ dayNumber: d.dayNumber, title: d.title ?? '', description: d.description ?? '', overnightAt: d.overnightAt ?? '', meals: d.meals ?? '' })),
    inclusions: src.inclusions ?? [],
    exclusions: src.exclusions ?? [],
    terms: src.terms ?? '',
    paymentTerms: src.paymentTerms ?? '',
    cancellationPolicy: src.cancellationPolicy ?? '',
    validUntil: isoDate(src.validUntil),
    sourceAgentQuoteId: src.sourceAgentQuoteId ?? null,
  };
}

function toPayload(d: Draft) {
  return {
    ...d,
    packageId: d.packageId || null,
    travelStart: d.travelStart || null,
    travelEnd: d.travelEnd || null,
    hotelCategory: d.hotelCategory || null,
    departureCity: d.departureCity || null,
    validUntil: d.validUntil || null,
    terms: d.terms || null,
    paymentTerms: d.paymentTerms || null,
    cancellationPolicy: d.cancellationPolicy || null,
    items: d.items.map((i) => ({ ...i, dayNumber: i.dayNumber === '' ? null : Number(i.dayNumber), unitSell: i.unitSell === '' ? null : Number(i.unitSell), supplierId: i.supplierId || null })),
    itinerary: d.itinerary.map((x) => ({ ...x, description: x.description || null, overnightAt: x.overnightAt || null, meals: x.meals || null })),
  };
}

export default function QuotationBuilder() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const enquiryParam = sp.get('enquiry') || sp.get('enquiryId');
  const isNew = !id;

  const existing = useQuery<any>({ queryKey: ['quotation', id], queryFn: () => api.get(`/quotations/${id}`), enabled: !isNew });
  const prefill = useQuery<any>({ queryKey: ['prefill', enquiryParam], queryFn: () => api.get(`/quotations/prefill?enquiryId=${enquiryParam}`), enabled: isNew && !!enquiryParam });

  if (isNew && !enquiryParam) return <Notice tone="warn">Open a quotation from an enquiry (Enquiry → New quotation).</Notice>;
  const err = existing.error || prefill.error;
  if (err) return <ErrorBox error={err} />;
  const src = isNew ? prefill.data : existing.data;
  if (!src) return <Loading />;
  return <Builder key={id ?? 'new'} q={isNew ? null : existing.data} initial={fromServer(src, isNew ? enquiryParam! : existing.data.enquiryId)} priceNote={isNew ? prefill.data.priceNote : undefined} />;
}

function Builder({ q, initial, priceNote }: { q: any | null; initial: Draft; priceNote?: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const viewer = useFileViewer();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(initial);
  const [calc, setCalc] = useState<any>(null);
  const [calcErr, setCalcErr] = useState<unknown>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const editable = can('quotation.manage') && (!q || q.status === 'DRAFT');
  const { data: lookups } = useLookups();
  const packages = useQuery<any[]>({ queryKey: ['packages', 'active'], queryFn: () => api.get('/catalogue/packages?active=true') });
  const suppliers = useQuery<any[]>({ queryKey: ['suppliers'], queryFn: () => api.get('/suppliers'), enabled: can('supplier.read') });

  // live totals (debounced)
  const payloadKey = useMemo(() => JSON.stringify({ items: d.items, markupPct: d.markupPct, discountType: d.discountType, discountValue: d.discountValue, isInternational: d.isInternational }), [d.items, d.markupPct, d.discountType, d.discountValue, d.isInternational]);
  useEffect(() => {
    if (!d.items.length) return setCalc(null);
    const t = setTimeout(() => {
      const p = toPayload(d);
      api
        .post('/quotations/calculate', { items: p.items, markupPct: p.markupPct, discountType: p.discountType, discountValue: p.discountValue, isInternational: p.isInternational })
        .then((r) => {
          setCalc(r);
          setCalcErr(null);
        })
        .catch(setCalcErr);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadKey]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((s) => ({ ...s, [k]: v }));
  const setItem = (i: number, patch: Partial<Item>) => setD((s) => ({ ...s, items: s.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) }));
  const moveItem = (i: number, dir: -1 | 1) =>
    setD((s) => {
      const items = [...s.items];
      const j = i + dir;
      if (j < 0 || j >= items.length) return s;
      [items[i], items[j]] = [items[j], items[i]];
      return { ...s, items };
    });

  const loadPackage = async (packageId: string) => {
    set('packageId', packageId);
    if (!packageId) return;
    if (d.items.length && !confirm('Load itinerary, inclusions and price from this package? Current line items will be replaced.')) return;
    try {
      const p = await api.get<any>(`/quotations/prefill?enquiryId=${d.enquiryId}&packageId=${packageId}`);
      const n = fromServer(p, d.enquiryId);
      setD((s) => ({ ...s, packageId, title: n.title, isInternational: n.isInternational, items: n.items, itinerary: n.itinerary, inclusions: n.inclusions, exclusions: n.exclusions }));
      if (p.priceNote) toast.info(`Price: ${p.priceNote}`);
    } catch (e) {
      toast.error(e);
    }
  };

  const save = useMutation({
    mutationFn: () => (q ? api.put<any>(`/quotations/${q.id}`, toPayload(d)) : api.post<any>('/quotations', toPayload(d))),
    onSuccess: (r) => {
      toast.success(r.approvalStatus === 'PENDING' ? 'Saved – discount sent to the Sales Manager for approval' : 'Quotation saved');
      qc.invalidateQueries({ queryKey: ['enquiry', d.enquiryId] });
      qc.invalidateQueries({ queryKey: ['quotation', r.id] });
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      if (!q) nav(`/quotations/${r.id}`, { replace: true });
    },
    onError: toast.error,
  });
  const action = useMutation({
    mutationFn: (v: { path: string; body?: unknown; ok: string }) => api.post<any>(`/quotations/${q.id}/${v.path}`, v.body),
    onSuccess: (r, v) => {
      toast.success(v.ok);
      qc.invalidateQueries({ queryKey: ['quotation'] });
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['enquiry', d.enquiryId] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      if (v.path === 'revise') nav(`/quotations/${r.id}`);
    },
    onError: toast.error,
  });
  const del = useMutation({ mutationFn: () => api.del(`/quotations/${q.id}`), onSuccess: () => (toast.success('Draft deleted'), nav(`/enquiries/${d.enquiryId}?tab=quotations`)), onError: toast.error });

  const marginLow = calc && calc.marginPct < 5 && calc.taxableAmount > 0;
  const lineSell = (it: Item) => (it.unitSell === '' ? it.unitCost * (1 + d.markupPct / 100) : Number(it.unitSell)) * it.quantity;

  return (
    <div>
      <Link to={`/enquiries/${d.enquiryId}?tab=quotations`} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-forest">
        <ArrowLeft className="h-4 w-4" /> Back to enquiry {q?.enquiry?.code ?? ''}
      </Link>
      <PageHeader
        eyebrow={q ? `${q.code} · version ${q.version}` : 'New quotation'}
        title={d.title || 'Untitled quotation'}
        subtitle={q ? <span className="flex flex-wrap items-center gap-2">For {q.enquiry?.customer?.name} <StatusPill status={q.status} /> {q.approvalStatus !== 'NOT_REQUIRED' && <StatusPill status={q.approvalStatus} />}</span> : priceNote}
        actions={
          <>
            {q && (
              <button className="btn-outline btn-sm" onClick={() => viewer.open(quoteFile(q))}>
                <FileText className="h-4 w-4" /> {q.itinerary?.uploadedFile ? 'Download file' : 'PDF'}
              </button>
            )}
            {!q && can('quotation.manage') && (
              <button className="btn-outline btn-sm text-saffron-700" onClick={() => setAiOpen(true)} title="Draft Budget / Standard / Premium options for this enquiry">
                <Sparkles className="h-4 w-4" /> AI draft quote
              </button>
            )}
            {editable && (
              <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : q ? 'Save draft' : 'Create quotation'}
              </button>
            )}
          </>
        }
      />

      {aiOpen && <AiDraftModal enquiryId={d.enquiryId} packageId={d.packageId} packages={packages.data ?? []} onClose={() => setAiOpen(false)} />}
      {q && (
        <div className="card mb-5 flex flex-wrap items-center gap-2 p-3">
          {q.approvalStatus === 'PENDING' && (
            <>
              <Notice tone="warn">Discount of {q.discountPct}% exceeds the approval limit and needs Sales Manager approval before sending.</Notice>
              {can('quotation.approve_discount') && (
                <>
                  <button className="btn-forest btn-sm" onClick={() => action.mutate({ path: 'approve', body: { approve: true }, ok: 'Discount approved' })}>
                    <Check className="h-4 w-4" /> Approve
                  </button>
                  <button className="btn-danger btn-sm" onClick={() => action.mutate({ path: 'approve', body: { approve: false, note: prompt('Reason (optional)') || undefined }, ok: 'Discount rejected' })}>
                    <X className="h-4 w-4" /> Reject
                  </button>
                </>
              )}
            </>
          )}
          {can('quotation.manage') && (
            <>
              {['NOT_REQUIRED', 'APPROVED'].includes(q.approvalStatus) && !['ACCEPTED', 'REJECTED'].includes(q.status) && (
                <button className="btn-wa btn-sm" onClick={() => setSendOpen(true)}>
                  <Send className="h-4 w-4" /> Send to customer
                </button>
              )}
              <button className="btn-outline btn-sm" onClick={() => action.mutate({ path: 'revise', ok: 'New version created' })}>
                <Copy className="h-4 w-4" /> New version
              </button>
              {['SENT', 'VIEWED'].includes(q.status) && (
                <>
                  <button className="btn-outline btn-sm" onClick={() => action.mutate({ path: 'status', body: { status: 'ACCEPTED' }, ok: 'Marked accepted' })}>
                    Customer accepted
                  </button>
                  <button className="btn-outline btn-sm" onClick={() => action.mutate({ path: 'status', body: { status: 'REJECTED' }, ok: 'Marked rejected' })}>
                    Customer rejected
                  </button>
                </>
              )}
              {q.status === 'DRAFT' && (
                <button className="btn-ghost btn-sm text-danger" onClick={() => confirm('Delete this draft?') && del.mutate()}>
                  <Trash2 className="h-4 w-4" /> Delete
                </button>
              )}
            </>
          )}
          {can('booking.manage') && ['SENT', 'VIEWED', 'ACCEPTED'].includes(q.status) && !q.booking && ['NOT_REQUIRED', 'APPROVED'].includes(q.approvalStatus) && (
            <button className="btn-primary btn-sm ml-auto" onClick={() => setConvertOpen(true)}>
              <CalendarCheck className="h-4 w-4" /> Convert to booking
            </button>
          )}
          {q.booking && (
            <Link to={`/bookings/${q.booking.id}`} className="btn-forest btn-sm ml-auto">
              Booking {q.booking.code}
            </Link>
          )}
        </div>
      )}
      {!editable && q?.status !== 'DRAFT' && <div className="mb-3 text-xs text-ink-muted">This quotation has been sent and is read-only. Create a new version to change it.</div>}

      <div className="grid gap-5 xl:grid-cols-[1fr_340px]">
        <fieldset disabled={!editable} className="min-w-0 space-y-5">
          <Card title="Trip">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Package (optional)" className="sm:col-span-2">
                <select className="input" value={d.packageId} onChange={(e) => loadPackage(e.target.value)}>
                  <option value="">Custom itinerary</option>
                  {(packages.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.destination?.name} · {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Quotation title *" className="sm:col-span-2">
                <Input value={d.title} onChange={(e) => set('title', e.target.value)} />
              </Field>
              <Field label="Travel start">
                <Input type="date" value={d.travelStart} onChange={(e) => set('travelStart', e.target.value)} />
              </Field>
              <Field label="Travel end">
                <Input type="date" value={d.travelEnd} onChange={(e) => set('travelEnd', e.target.value)} />
              </Field>
              <Field label="Adults">
                <Input type="number" min={1} value={d.adults} onChange={(e) => set('adults', Number(e.target.value))} />
              </Field>
              <Field label="Children">
                <Input type="number" min={0} value={d.children} onChange={(e) => set('children', Number(e.target.value))} />
              </Field>
              <Field label="Hotel category">
                <Select value={d.hotelCategory} onChange={(e) => set('hotelCategory', e.target.value)} placeholder="—" options={HOTEL_CATEGORIES} />
              </Field>
              <Field label="Departure city">
                <Input list="qb-cities" value={d.departureCity} onChange={(e) => set('departureCity', e.target.value)} />
                <datalist id="qb-cities">
                  {(lookups?.departureCities ?? []).map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </Field>
              <Field label="Valid until">
                <Input type="date" value={d.validUntil} onChange={(e) => set('validUntil', e.target.value)} />
              </Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-forest" checked={d.isInternational} onChange={(e) => set('isInternational', e.target.checked)} /> International (TCS applies)
              </label>
            </div>
          </Card>

          <Card title="Line items" actions={editable && <button className="btn-outline btn-sm" onClick={() => set('items', [...d.items, blankItem()])}><Plus className="h-4 w-4" /> Add line</button>}>
            {!d.items.length && <div className="text-sm text-ink-muted">Add hotels, transport, helicopter, darshan passes, guide and other services. Leave “sell” empty to apply the markup on cost.</div>}
            <div className="space-y-2">
              {d.items.map((it, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 rounded-xl border border-ink-line p-2 dark:border-navy-600">
                  <select className="input col-span-6 sm:col-span-2" value={it.type} onChange={(e) => setItem(i, { type: e.target.value })} aria-label="Type">
                    {SERVICE_TYPES.map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <input className="input col-span-6 sm:col-span-1" type="number" min={1} placeholder="Day" value={it.dayNumber} onChange={(e) => setItem(i, { dayNumber: e.target.value === '' ? '' : Number(e.target.value) })} aria-label="Day" />
                  <input className="input col-span-12 sm:col-span-4" placeholder="Description *" value={it.description} onChange={(e) => setItem(i, { description: e.target.value })} aria-label="Description" />
                  <input className="input col-span-3 sm:col-span-1" type="number" min={0} step="any" value={it.quantity} onChange={(e) => setItem(i, { quantity: Number(e.target.value) })} aria-label="Quantity" title="Quantity" />
                  <input className="input col-span-4 sm:col-span-2" type="number" min={0} step="any" placeholder="Unit cost" value={it.unitCost} onChange={(e) => setItem(i, { unitCost: Number(e.target.value) })} aria-label="Unit cost" title="Unit cost" />
                  <input className="input col-span-5 sm:col-span-2" type="number" min={0} step="any" placeholder={`Sell (auto ${d.markupPct}%)`} value={it.unitSell} onChange={(e) => setItem(i, { unitSell: e.target.value === '' ? '' : Number(e.target.value) })} aria-label="Unit sell" title="Unit sell" />
                  <div className="col-span-12 flex flex-wrap items-center gap-2 text-xs">
                    {suppliers.data && (
                      <select className="input !w-auto !py-1 text-xs" value={it.supplierId} onChange={(e) => setItem(i, { supplierId: e.target.value })} aria-label="Supplier">
                        <option value="">No supplier</option>
                        {suppliers.data.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <span className="text-ink-muted">
                      Line: cost {inr(it.unitCost * it.quantity)} · sell <b className="text-ink dark:text-white">{inr(lineSell(it))}</b>
                    </span>
                    {editable && (
                      <span className="ml-auto flex gap-1">
                        <button type="button" className="btn-ghost btn-sm !px-1.5" onClick={() => moveItem(i, -1)} aria-label="Move up">
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" className="btn-ghost btn-sm !px-1.5" onClick={() => moveItem(i, 1)} aria-label="Move down">
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" className="btn-ghost btn-sm !px-1.5 text-danger" onClick={() => set('items', d.items.filter((_, j) => j !== i))} aria-label="Remove">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card
            title="Day-wise itinerary"
            actions={editable && <button className="btn-outline btn-sm" onClick={() => set('itinerary', [...d.itinerary, { dayNumber: d.itinerary.length + 1, title: '', description: '', overnightAt: '', meals: '' }])}><Plus className="h-4 w-4" /> Add day</button>}
          >
            {!d.itinerary.length && <div className="text-sm text-ink-muted">No itinerary yet. Choose a package to load its day plan, or add days.</div>}
            <div className="space-y-3">
              {d.itinerary.map((day, i) => (
                <div key={i} className="rounded-xl border border-ink-line p-3 dark:border-navy-600">
                  <div className="flex items-center gap-2">
                    <span className="grid h-8 w-12 shrink-0 place-items-center rounded-lg bg-forest text-xs font-bold text-white">Day {day.dayNumber}</span>
                    <input className="input" placeholder="Title (e.g. Haridwar → Barkot)" value={day.title} onChange={(e) => set('itinerary', d.itinerary.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
                    {editable && (
                      <button type="button" className="btn-ghost btn-sm !px-2 text-danger" onClick={() => set('itinerary', d.itinerary.filter((_, j) => j !== i).map((x, j) => ({ ...x, dayNumber: j + 1 })))} aria-label="Remove day">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <textarea className="input mt-2" rows={2} placeholder="Description" value={day.description} onChange={(e) => set('itinerary', d.itinerary.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <input className="input" placeholder="Overnight at" value={day.overnightAt} onChange={(e) => set('itinerary', d.itinerary.map((x, j) => (j === i ? { ...x, overnightAt: e.target.value } : x)))} />
                    <input className="input" placeholder="Meals (B/L/D)" value={day.meals} onChange={(e) => set('itinerary', d.itinerary.map((x, j) => (j === i ? { ...x, meals: e.target.value } : x)))} />
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <div className="grid gap-5 lg:grid-cols-2">
            <ListEditor title="Inclusions" items={d.inclusions} onChange={(v) => set('inclusions', v)} editable={editable} />
            <ListEditor title="Exclusions" items={d.exclusions} onChange={(v) => set('exclusions', v)} editable={editable} />
          </div>

          <Card title="Terms">
            <div className="grid gap-3">
              <Field label="Payment terms">
                <Textarea value={d.paymentTerms} onChange={(e) => set('paymentTerms', e.target.value)} />
              </Field>
              <Field label="Cancellation policy" hint="Leave empty to use the company policy from Settings">
                <Textarea value={d.cancellationPolicy} onChange={(e) => set('cancellationPolicy', e.target.value)} />
              </Field>
              <Field label="Terms & conditions">
                <Textarea rows={4} value={d.terms} onChange={(e) => set('terms', e.target.value)} />
              </Field>
            </div>
          </Card>
        </fieldset>

        {/* totals */}
        <div className="xl:sticky xl:top-20 xl:self-start">
          <Card title="Pricing">
            <fieldset disabled={!editable} className="grid grid-cols-2 gap-2">
              <Field label="Markup %">
                <Input type="number" min={0} step="any" value={d.markupPct} onChange={(e) => set('markupPct', Number(e.target.value))} />
              </Field>
              <Field label="Discount">
                <Select value={d.discountType} onChange={(e) => set('discountType', e.target.value as Draft['discountType'])} options={[['NONE', 'None'], ['PERCENT', '%'], ['FLAT', '₹ flat']]} />
              </Field>
              {d.discountType !== 'NONE' && (
                <Field label={d.discountType === 'PERCENT' ? 'Discount %' : 'Discount ₹'} className="col-span-2">
                  <Input type="number" min={0} step="any" value={d.discountValue} onChange={(e) => set('discountValue', Number(e.target.value))} />
                </Field>
              )}
            </fieldset>
            <ErrorBox error={calcErr} />
            {calc && (
              <dl className="mt-4 space-y-1.5 text-sm">
                <Line k="Cost subtotal" v={inr2(calc.subtotalCost)} muted />
                <Line k="Sell subtotal" v={inr2(calc.subtotalSell)} />
                {calc.discountAmount > 0 && <Line k={`Discount (${calc.discountPct}%)`} v={`– ${inr2(calc.discountAmount)}`} />}
                <Line k="Taxable value" v={inr2(calc.taxableAmount)} />
                <Line k="GST" v={inr2(calc.gstAmount)} />
                {calc.tcsAmount > 0 && <Line k={`TCS (${calc.tcsPct}%)`} v={inr2(calc.tcsAmount)} />}
                <div className="!mt-3 flex items-baseline justify-between border-t border-ink-line pt-3 dark:border-navy-600">
                  <dt className="font-bold">Grand total</dt>
                  <dd className="font-display text-2xl font-extrabold text-forest dark:text-saffron">{inr(calc.grandTotal)}</dd>
                </div>
                {d.adults + d.children > 0 && <Line k="Per person" v={inr(calc.grandTotal / (d.adults + d.children))} muted />}
                <div className={`!mt-3 rounded-xl p-3 ${marginLow ? 'bg-red-50 text-red-700' : 'bg-mint/60 text-forest dark:bg-navy-700 dark:text-mint'}`}>
                  <div className="text-[11px] font-bold uppercase tracking-wider">Margin (internal)</div>
                  <div className="font-display text-lg font-extrabold">
                    {inr(calc.marginAmount)} <span className="text-sm">({calc.marginPct}%)</span>
                  </div>
                </div>
                {calc.approval === 'PENDING' && <Notice tone="warn">Discount above {calc.discountApprovalLimitPct}% — will need Sales Manager approval.</Notice>}
              </dl>
            )}
          </Card>
        </div>
      </div>

      {sendOpen && q && <SendQuote q={q} onClose={() => setSendOpen(false)} />}
      {convertOpen && q && <ConvertToBooking q={q} opsList={opsUsers(lookups)} onClose={() => setConvertOpen(false)} />}
    </div>
  );
}

const Line = ({ k, v, muted }: { k: string; v: string; muted?: boolean }) => (
  <div className={`flex justify-between ${muted ? 'text-ink-muted' : ''}`}>
    <dt>{k}</dt>
    <dd className="font-medium">{v}</dd>
  </div>
);

function ListEditor({ title, items, onChange, editable }: { title: string; items: string[]; onChange: (v: string[]) => void; editable: boolean }) {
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
            {editable && (
              <button type="button" className="text-ink-faint hover:text-danger" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Remove">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <div className="flex gap-2">
          <input className="input" value={v} placeholder="Add and press Enter" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} />
          <button type="button" className="btn-outline btn-sm" onClick={add}>
            Add
          </button>
        </div>
      )}
    </Card>
  );
}

function SendQuote({ q, onClose }: { q: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [channels, setChannels] = useState<string[]>(['WHATSAPP']);
  const [message, setMessage] = useState('');
  const [res, setRes] = useState<{ link: string; text: string; results: Record<string, SendResultData> } | null>(null);
  const send = useMutation({
    mutationFn: () => api.post<any>(`/quotations/${q.id}/send`, { channels, message: message || undefined }),
    onSuccess: (r) => {
      setRes(r);
      qc.invalidateQueries({ queryKey: ['quotation'] });
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['enquiry', q.enquiryId] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
    },
    onError: toast.error,
  });
  const markSent = useMutation({
    mutationFn: (via: string) => api.post(`/quotations/${q.id}/mark-sent`, { via }),
    onSuccess: () => {
      toast.success('Marked as shared');
      qc.invalidateQueries({ queryKey: ['quotation'] });
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['enquiry', q.enquiryId] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      onClose();
    },
    onError: toast.error,
  });
  const phone = q.enquiry?.customer?.whatsapp || q.enquiry?.customer?.phone;
  const anyNotSent = res && Object.values(res.results).some((r) => !r.sent);
  return (
    <Modal open onClose={onClose} title={`Send ${q.code} v${q.version}`} size="md">
      {!res ? (
        <div className="space-y-3">
          <div className="flex gap-2">
            {[
              ['WHATSAPP', 'WhatsApp', MessageCircle],
              ['EMAIL', 'Email (PDF attached)', Mail],
            ].map(([k, l, I]) => {
              const Icon = I as typeof Mail;
              return (
                <label key={k as string} className={`flex flex-1 cursor-pointer items-center gap-2 rounded-xl border p-3 text-sm ${channels.includes(k as string) ? 'border-saffron bg-saffron-50 dark:bg-navy-700' : 'border-ink-line dark:border-navy-600'}`}>
                  <input type="checkbox" className="accent-forest" checked={channels.includes(k as string)} onChange={(e) => setChannels((c) => (e.target.checked ? [...c, k as string] : c.filter((x) => x !== k)))} />
                  <Icon className="h-4 w-4" /> {l as string}
                </label>
              );
            })}
          </div>
          <Field label="Message" hint="Leave empty to use the “quotation” template. The PDF link is added automatically.">
            <Textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
          </Field>
          <button className="btn-wa w-full" disabled={!channels.length || send.isPending} onClick={() => send.mutate()}>
            <Send className="h-4 w-4" /> {send.isPending ? 'Sending…' : 'Send quotation'}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {Object.entries(res.results).map(([ch, r]) => (
            <SendResult key={ch} result={r} label={ch === 'WHATSAPP' ? 'WhatsApp' : 'Email'} />
          ))}
          {anyNotSent && (
            <div className="rounded-xl border border-ink-line p-3 text-sm dark:border-navy-600">
              <div className="mb-2 font-semibold">Share manually, then confirm:</div>
              <div className="flex flex-wrap gap-2">
                {phone && (
                  <a className="btn-wa btn-sm" href={waLink(phone, res.text)} target="_blank" rel="noreferrer">
                    Open WhatsApp with message
                  </a>
                )}
                <button className="btn-outline btn-sm" onClick={() => navigator.clipboard.writeText(res.link).then(() => toast.success('Link copied'))}>
                  Copy PDF link
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="btn-forest btn-sm" onClick={() => markSent.mutate('WHATSAPP_MANUAL')}>
                  I sent it on WhatsApp
                </button>
                <button className="btn-outline btn-sm" onClick={() => markSent.mutate('EMAIL_MANUAL')}>
                  I sent it by email
                </button>
                <button className="btn-outline btn-sm" onClick={() => markSent.mutate('IN_PERSON')}>
                  Shared in person
                </button>
              </div>
            </div>
          )}
          <button className="btn-ghost w-full" onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </Modal>
  );
}

function ConvertToBooking({ q, opsList, onClose }: { q: any; opsList: { id: string; name: string }[]; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const travellers: any[] = q.enquiry?.customer?.travellers ?? [];
  const cust = useQuery<any>({ queryKey: ['customer', q.enquiry?.customerId], queryFn: () => api.get(`/customers/${q.enquiry.customerId}`), enabled: !!q.enquiry?.customerId });
  const list: any[] = cust.data?.travellers ?? travellers;
  const [v, setV] = useState({
    startDate: isoDate(q.travelStart),
    endDate: isoDate(q.travelEnd),
    opsUserId: '',
    pickupPoint: '',
    pickupTime: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    travellerIds: [] as string[],
  });
  const m = useMutation({
    mutationFn: () => api.post<any>(`/bookings/from-quotation/${q.id}`, { ...v, opsUserId: v.opsUserId || null }),
    onSuccess: (b) => {
      toast.success(`Booking ${b.code} confirmed`);
      qc.invalidateQueries({ queryKey: ['quotation'] });
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['enquiry', q.enquiryId] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['accounts'] });
      nav(`/bookings/${b.id}`);
    },
    onError: toast.error,
  });
  const f = (k: keyof typeof v) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title="Convert to booking"
      size="lg"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!v.startDate || !v.endDate || m.isPending} onClick={() => m.mutate()}>
            Confirm booking · {inr(q.grandTotal)}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Start date *">
          <Input type="date" {...f('startDate')} />
        </Field>
        <Field label="End date *">
          <Input type="date" {...f('endDate')} />
        </Field>
        <Field label="Operations owner">
          <Select {...f('opsUserId')} placeholder="Assign later" options={opsList.map((u) => [u.id, u.name] as const)} />
        </Field>
        <Field label="Pickup time">
          <Input {...f('pickupTime')} placeholder="e.g. 06:00 AM" />
        </Field>
        <Field label="Pickup point" className="sm:col-span-2">
          <Input {...f('pickupPoint')} placeholder="e.g. Haridwar railway station" />
        </Field>
        <Field label="Emergency contact name">
          <Input {...f('emergencyContactName')} />
        </Field>
        <Field label="Emergency contact phone">
          <Input {...f('emergencyContactPhone')} />
        </Field>
        <div className="sm:col-span-2">
          <div className="label">Travellers on this booking</div>
          {!list.length ? (
            <div className="text-sm text-ink-muted">No travellers saved for this customer yet — add them later from the booking.</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {list.map((t) => (
                <label key={t.id} className="flex items-center gap-2 rounded-xl border border-ink-line px-3 py-1.5 text-sm dark:border-navy-600">
                  <input type="checkbox" className="accent-forest" checked={v.travellerIds.includes(t.id)} onChange={(e) => setV((s) => ({ ...s, travellerIds: e.target.checked ? [...s.travellerIds, t.id] : s.travellerIds.filter((x) => x !== t.id) }))} />
                  {t.name}
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** AI (or catalogue) drafts 1–3 priced DRAFT versions; nothing is sent – the consultant reviews each one. */
function AiDraftModal({ enquiryId, packageId, packages, onClose }: { enquiryId: string; packageId?: string | null; packages: any[]; onClose: () => void }) {
  const toast = useToast();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [tiers, setTiers] = useState(true);
  const [pkg, setPkg] = useState(packageId ?? '');
  const [instructions, setInstructions] = useState('');
  const [out, setOut] = useState<any>(null);
  const run = useMutation({
    mutationFn: () => api.post<any>('/quotations/ai-draft', { enquiryId, tiers, packageId: pkg || undefined, instructions: instructions.trim() || undefined, save: true }),
    onSuccess: (r) => {
      setOut(r);
      qc.invalidateQueries({ queryKey: ['enquiry', enquiryId] });
      toast.success(`${r.quotations.length} draft${r.quotations.length === 1 ? '' : 's'} created (${r.source === 'ai' ? 'AI' : 'catalogue prices'})`);
    },
    onError: toast.error,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="AI draft quote"
      footer={
        out ? (
          <button className="btn-outline btn-sm" onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <button className="btn-outline btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button className="btn-primary btn-sm" disabled={run.isPending} onClick={() => run.mutate()}>
              <Sparkles className="h-4 w-4" /> {run.isPending ? 'Drafting…' : 'Create drafts'}
            </button>
          </>
        )
      }
    >
      {out ? (
        <div className="space-y-3 text-sm">
          {out.source !== 'ai' && <Notice>Gemini was not used{out.aiReason ? ` (${out.aiReason})` : ''} – drafts are priced from the package catalogue.</Notice>}
          {(out.warnings ?? []).map((w: string, i: number) => (
            <Notice key={i} tone="warn">
              {w}
            </Notice>
          ))}
          <ul className="divide-y divide-ink-line rounded-xl border border-ink-line">
            {out.quotations.map((x: any) => (
              <li key={x.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0 truncate">
                  <b>{x.title}</b> <span className="text-xs text-ink-muted">v{x.version}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {inr(Number(x.grandTotal))}
                  <button
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      onClose();
                      nav(`/quotations/${x.id}`);
                    }}
                  >
                    Review
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink-muted">All drafts stay in DRAFT – check hotels, prices and dates before sending.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <Notice>Builds draft options from the enquiry and our package catalogue. Prices come from the CRM pricing engine; nothing is sent to the customer.</Notice>
          <Field label="Base package (optional)">
            <Select value={pkg} onChange={(e) => setPkg(e.target.value)} placeholder="Let AI choose from the catalogue" options={packages.map((p) => [p.id, p.name] as const)} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={tiers} onChange={(e) => setTiers(e.target.checked)} /> Three options: Budget / Standard / Premium
          </label>
          <Field label="Notes for the draft (optional)">
            <Textarea rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. senior citizens, need helicopter for Kedarnath, veg meals" />
          </Field>
          {!!run.error && <ErrorBox error={run.error} />}
        </div>
      )}
    </Modal>
  );
}
