import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Eye, MessageCircle, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Field, Input, Loading, Modal, Select, Stars, Textarea, useToast } from '../components/ui';
import { BookingStatus, EnquiryStatus, PaymentStatus } from '../components/StatusChip';
import { DocumentsPanel } from '../components/Panels';
import { ago, date, inr, isoDate, telLink, waLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function CustomerDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const [edit, setEdit] = useState(false);
  const [trav, setTrav] = useState<any | null>(null);
  const key = ['customer', id];
  const { data: c, isLoading, error } = useQuery<any>({ queryKey: key, queryFn: () => api.get(`/customers/${id}`) });
  if (isLoading) return <Loading />;
  if (error || !c) return <ErrorBox error={error} />;
  return (
    <div>
      <Link to="/customers" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-forest">
        <ArrowLeft className="h-4 w-4" /> Customers
      </Link>
      <div className="card mb-5 flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap gap-1">
            {c.tags.map((t: string) => (
              <span key={t} className="tag">
                {t}
              </span>
            ))}
          </div>
          <h1 className="mt-1 text-2xl font-extrabold">{c.name}</h1>
          <div className="mt-1 flex flex-wrap gap-x-4 text-sm text-ink-muted">
            {c.phone && <span>{c.phone}</span>}
            {c.email && <span>{c.email}</span>}
            <span>{[c.city, c.state].filter(Boolean).join(', ')}</span>
            <span>{c.marketingOptIn && !c.optOutAt ? 'Opted in to offers' : 'No marketing consent'}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-3 text-right">
            <div className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">Lifetime value</div>
            <div className="font-display text-xl font-extrabold text-forest dark:text-saffron">{inr(c.lifetimeValue)}</div>
          </div>
          {c.phone && (
            <a href={telLink(c.phone)} className="btn-outline">
              <Phone className="h-4 w-4" /> Call
            </a>
          )}
          {(c.whatsapp || c.phone) && (
            <a href={waLink(c.whatsapp || c.phone)} target="_blank" rel="noreferrer" className="btn-wa">
              <MessageCircle className="h-4 w-4" /> WhatsApp
            </a>
          )}
          {can('customer.update') && (
            <button className="btn-outline" onClick={() => setEdit(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Enquiries" bodyClass="p-0">
          {!c.enquiries.length ? (
            <Empty title="No enquiries" />
          ) : (
            <ul className="divide-y divide-ink-line dark:divide-navy-600">
              {c.enquiries.map((e: any) => (
                <li key={e.id}>
                  <Link to={`/enquiries/${e.id}`} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm hover:bg-mint-soft">
                    <span className="min-w-0">
                      <b>{e.code}</b> <span className="text-ink-muted">· {e.packageInterest ?? e.destination?.name ?? '—'}</span>
                      <span className="block text-[11px] text-ink-faint">
                        {ago(e.createdAt)} · {e.assignedTo?.name ?? 'Unassigned'}
                      </span>
                    </span>
                    <EnquiryStatus status={e.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Trips" bodyClass="p-0">
          {!c.bookings.length ? (
            <Empty title="No bookings yet" />
          ) : (
            <ul className="divide-y divide-ink-line dark:divide-navy-600">
              {c.bookings.map((b: any) => (
                <li key={b.id}>
                  <Link to={`/bookings/${b.id}`} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm hover:bg-mint-soft">
                    <span className="min-w-0">
                      <b>{b.code}</b> <span className="text-ink-muted">· {b.title}</span>
                      <span className="block text-[11px] text-ink-faint">
                        {date(b.startDate)} · {inr(b.totalAmount)} {b.review?.rating ? `· ★ ${b.review.rating}` : ''}
                      </span>
                    </span>
                    <span className="flex flex-col items-end gap-1">
                      <BookingStatus status={b.status} />
                      <PaymentStatus status={b.paymentStatus} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card
          title={`Travellers (${c.travellers.length})`}
          bodyClass="p-0"
          actions={
            can('customer.update') && (
              <button className="btn-primary btn-sm" onClick={() => setTrav({})}>
                <Plus className="h-4 w-4" /> Add traveller
              </button>
            )
          }
        >
          {!c.travellers.length ? <Empty title="No travellers saved" hint="Saved travellers can be added to bookings and manifests." /> : <TravellerList c={c} onEdit={setTrav} />}
        </Card>

        <Card title="Profile">
          <dl className="grid grid-cols-[120px_1fr] gap-y-2 text-sm">
            <dt className="text-ink-muted">Language</dt>
            <dd>{c.language ?? '—'}</dd>
            <dt className="text-ink-muted">Birthday</dt>
            <dd>{date(c.dob)}</dd>
            <dt className="text-ink-muted">Anniversary</dt>
            <dd>{date(c.anniversary)}</dd>
            <dt className="text-ink-muted">GSTIN</dt>
            <dd>{c.gstin ?? '—'}</dd>
            <dt className="text-ink-muted">Notes</dt>
            <dd className="whitespace-pre-wrap">{c.notes ?? '—'}</dd>
          </dl>
          {c.reviews.some((r: any) => r.submittedAt) && (
            <div className="mt-4 border-t border-ink-line pt-3 dark:border-navy-600">
              <div className="mb-1 text-xs font-bold uppercase tracking-wider text-ink-muted">Reviews</div>
              {c.reviews
                .filter((r: any) => r.submittedAt)
                .map((r: any) => (
                  <div key={r.id} className="mb-2 text-sm">
                    <Stars value={r.rating} /> <div className="text-ink-muted">{r.comment}</div>
                  </div>
                ))}
            </div>
          )}
        </Card>

        <Card title="Documents" className="xl:col-span-2">
          <DocumentsPanel docs={c.documents} link={{ customerId: c.id }} invalidate={key} />
        </Card>
      </div>
      {edit && <EditCustomer c={c} onClose={() => setEdit(false)} />}
      {trav && <TravellerForm c={c} t={trav} onClose={() => setTrav(null)} />}
    </div>
  );
}

function TravellerList({ c, onEdit }: { c: any; onEdit: (t: any) => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const del = useMutation({ mutationFn: (tid: string) => api.del(`/customers/${c.id}/travellers/${tid}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['customer', c.id] }), onError: toast.error });
  const reveal = async (tid: string) => {
    try {
      const r = await api.get<{ idNumber: string }>(`/customers/${c.id}/travellers/${tid}/id-number`);
      setRevealed((s) => ({ ...s, [tid]: r.idNumber }));
      setTimeout(() => setRevealed((s) => ({ ...s, [tid]: '' })), 30_000);
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <ul className="divide-y divide-ink-line dark:divide-navy-600">
      {c.travellers.map((t: any) => (
        <li key={t.id} className="flex items-start justify-between gap-2 px-4 py-2.5 text-sm">
          <div>
            <b>{t.name}</b> {t.age ? `· ${t.age}y` : ''} {t.gender ? `· ${t.gender}` : ''}
            <div className="text-xs text-ink-faint">
              {t.idType ? (
                <>
                  {t.idType}: {revealed[t.id] || `••••${t.idNumberLast4 ?? ''}`}{' '}
                  {can('document.read_sensitive', 'booking.operations') && !revealed[t.id] && t.idNumberLast4 && (
                    <button className="inline-flex items-center gap-0.5 text-forest underline dark:text-mint" onClick={() => reveal(t.id)}>
                      <Eye className="h-3 w-3" /> reveal (audited)
                    </button>
                  )}
                </>
              ) : (
                'No ID on file'
              )}
              {t.mealPreference ? ` · ${t.mealPreference}` : ''}
            </div>
            {t.medicalNotes && <div className="text-xs text-danger">{t.medicalNotes}</div>}
          </div>
          {can('customer.update') && (
            <div className="flex gap-1">
              <button className="btn-ghost btn-sm !px-2" onClick={() => onEdit(t)} aria-label="Edit">
                <Pencil className="h-4 w-4" />
              </button>
              <button className="btn-ghost btn-sm !px-2 text-danger" onClick={() => confirm('Remove traveller?') && del.mutate(t.id)} aria-label="Delete">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function TravellerForm({ c, t, onClose }: { c: any; t: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ name: t.name ?? '', age: t.age ?? '', gender: t.gender ?? '', idType: t.idType ?? '', idNumber: '', mealPreference: t.mealPreference ?? '', medicalNotes: t.medicalNotes ?? '' });
  const m = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { name: v.name, age: v.age === '' ? null : Number(v.age), gender: v.gender || null, idType: v.idType || null, mealPreference: v.mealPreference || null, medicalNotes: v.medicalNotes || null };
      if (v.idNumber) body.idNumber = v.idNumber;
      return t.id ? api.patch(`/customers/${c.id}/travellers/${t.id}`, body) : api.post(`/customers/${c.id}/travellers`, body);
    },
    onSuccess: () => {
      toast.success('Traveller saved');
      qc.invalidateQueries({ queryKey: ['customer', c.id] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: keyof typeof v) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title={t.id ? 'Edit traveller' : 'Add traveller'}
      size="md"
      footer={
        <button className="btn-primary" disabled={!v.name || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Full name (as on ID) *" className="sm:col-span-3">
          <Input {...f('name')} />
        </Field>
        <Field label="Age">
          <Input type="number" {...f('age')} />
        </Field>
        <Field label="Gender">
          <Select {...f('gender')} placeholder="—" options={[['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other']]} />
        </Field>
        <Field label="Meal">
          <Select {...f('mealPreference')} placeholder="—" options={[['Veg', 'Veg'], ['Satvik', 'Satvik'], ['Jain', 'Jain'], ['Non-veg', 'Non-veg']]} />
        </Field>
        <Field label="ID type">
          <Select {...f('idType')} placeholder="—" options={[['Aadhaar', 'Aadhaar'], ['Passport', 'Passport'], ['Voter ID', 'Voter ID'], ['Driving licence', 'Driving licence']]} />
        </Field>
        <Field label="ID number" className="sm:col-span-2" hint={t.idNumberLast4 ? `Saved: ••••${t.idNumberLast4}. Leave empty to keep it.` : 'Encrypted at rest; only the last 4 digits are shown.'}>
          <Input {...f('idNumber')} autoComplete="off" />
        </Field>
        <Field label="Medical notes" className="sm:col-span-3" hint="e.g. needs oxygen, wheelchair, knee issue – helps plan pony / palki / helicopter">
          <Textarea {...f('medicalNotes')} />
        </Field>
      </div>
    </Modal>
  );
}

function EditCustomer({ c, onClose }: { c: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({
    name: c.name,
    phone: c.phone ?? '',
    whatsapp: c.whatsapp ?? '',
    email: c.email ?? '',
    city: c.city ?? '',
    state: c.state ?? '',
    language: c.language ?? '',
    dob: isoDate(c.dob),
    anniversary: isoDate(c.anniversary),
    gstin: c.gstin ?? '',
    notes: c.notes ?? '',
    tags: c.tags.join(', '),
    marketingOptIn: !!c.marketingOptIn && !c.optOutAt,
  });
  const n = (x: string) => x || null;
  const m = useMutation({
    mutationFn: () =>
      api.patch(`/customers/${c.id}`, {
        name: v.name,
        phone: n(v.phone),
        whatsapp: n(v.whatsapp),
        email: v.email,
        city: n(v.city),
        state: n(v.state),
        language: n(v.language),
        dob: n(v.dob),
        anniversary: n(v.anniversary),
        gstin: n(v.gstin),
        notes: n(v.notes),
        tags: v.tags
          .split(',')
          .map((x: string) => x.trim())
          .filter(Boolean),
        marketingOptIn: v.marketingOptIn,
      }),
    onSuccess: () => {
      toast.success('Customer updated');
      qc.invalidateQueries({ queryKey: ['customer', c.id] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: Exclude<keyof typeof v, 'marketingOptIn'>) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit customer"
      size="lg"
      footer={
        <button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2">
          <Input {...f('name')} />
        </Field>
        <Field label="Mobile">
          <Input {...f('phone')} />
        </Field>
        <Field label="WhatsApp (if different)">
          <Input {...f('whatsapp')} />
        </Field>
        <Field label="Email">
          <Input type="email" {...f('email')} />
        </Field>
        <Field label="Language">
          <Input {...f('language')} placeholder="Hindi, English, Gujarati…" />
        </Field>
        <Field label="City">
          <Input {...f('city')} />
        </Field>
        <Field label="State" hint="Used for CGST/SGST vs IGST on invoices">
          <Input {...f('state')} />
        </Field>
        <Field label="Date of birth">
          <Input type="date" {...f('dob')} />
        </Field>
        <Field label="Anniversary">
          <Input type="date" {...f('anniversary')} />
        </Field>
        <Field label="GSTIN">
          <Input {...f('gstin')} />
        </Field>
        <Field label="Tags (comma separated)">
          <Input {...f('tags')} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea {...f('notes')} />
        </Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" className="accent-forest" checked={v.marketingOptIn} onChange={(e) => setV((x) => ({ ...x, marketingOptIn: e.target.checked }))} /> Customer consents to offers on WhatsApp / email
        </label>
      </div>
    </Modal>
  );
}
