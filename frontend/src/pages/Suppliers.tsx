import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Pencil, Plus } from 'lucide-react';
import { api, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Textarea, useToast } from '../components/ui';
import { humanize, inr, telLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
const TYPES = [
  ['HOTEL', 'Hotel'],
  ['TRANSPORT', 'Transport'],
  ['HELICOPTER', 'Helicopter'],
  ['GUIDE', 'Guide'],
  ['HOUSEBOAT', 'Houseboat'],
  ['DMC_PARTNER', 'DMC / partner'],
  ['OTHER', 'Other'],
] as const;

export default function Suppliers() {
  const { can } = useAuth();
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<any | null>(null);
  const query = qs({ type, q });
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['suppliers', query], queryFn: () => api.get(`/suppliers${query}`) });
  return (
    <div>
      <PageHeader
        eyebrow="Operations"
        title="Suppliers"
        subtitle="Hotels, transporters, helicopter operators, guides and houseboats. Bank details are encrypted."
        actions={
          can('supplier.manage') && (
            <button className="btn-primary" onClick={() => setEdit({})}>
              <Plus className="h-4 w-4" /> Add supplier
            </button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input w-auto" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {TYPES.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <Card bodyClass="p-0">
        <ErrorBox error={error} />
        {isLoading ? (
          <Loading />
        ) : !data?.length ? (
          <Empty title="No suppliers yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Type</th>
                  <th>Contact</th>
                  <th>City</th>
                  <th className="text-right">Services</th>
                  <th className="text-right">Outstanding</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {data.map((s) => (
                  <tr key={s.id} className={s.isActive ? '' : 'opacity-50'}>
                    <td>
                      <b>{s.name}</b> {s.hasBankDetails && <Lock className="inline h-3 w-3 text-saffron-700" aria-label="Bank details on file" />}
                      {s.gstin && <div className="text-[10px] text-ink-faint">GSTIN {s.gstin}</div>}
                    </td>
                    <td className="text-xs">{humanize(s.type)}</td>
                    <td className="text-xs">
                      {s.contactPerson}
                      {s.phone && (
                        <a href={telLink(s.phone)} className="block text-forest dark:text-mint">
                          {s.phone}
                        </a>
                      )}
                    </td>
                    <td className="text-xs">{s.city ?? '—'}</td>
                    <td className="text-right">{s._count.services}</td>
                    <td className={`text-right ${s.outstanding > 0 ? 'font-semibold text-danger' : ''}`}>{inr(s.outstanding)}</td>
                    <td>
                      {can('supplier.manage') && (
                        <button className="btn-ghost btn-sm !px-2" onClick={() => setEdit(s)} aria-label="Edit">
                          <Pencil className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {edit && <SupplierForm s={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function SupplierForm({ s, onClose }: { s: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({
    name: s.name ?? '',
    type: s.type ?? 'HOTEL',
    contactPerson: s.contactPerson ?? '',
    phone: s.phone ?? '',
    email: s.email ?? '',
    city: s.city ?? '',
    gstin: s.gstin ?? '',
    rateNotes: s.rateNotes ?? '',
    bankDetails: '',
    isActive: s.isActive ?? true,
  });
  const n = (x: string) => x || null;
  const m = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { name: v.name, type: v.type, contactPerson: n(v.contactPerson), phone: n(v.phone), email: v.email, city: n(v.city), gstin: n(v.gstin), rateNotes: n(v.rateNotes), isActive: v.isActive };
      if (v.bankDetails) body.bankDetails = v.bankDetails;
      return s.id ? api.patch(`/suppliers/${s.id}`, body) : api.post('/suppliers', body);
    },
    onSuccess: () => {
      toast.success('Supplier saved');
      qc.invalidateQueries({ queryKey: ['suppliers'] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: Exclude<keyof typeof v, 'isActive'>) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title={s.id ? 'Edit supplier' : 'Add supplier'}
      size="lg"
      footer={
        <button className="btn-primary" disabled={!v.name || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name *">
          <Input {...f('name')} />
        </Field>
        <Field label="Type">
          <Select {...f('type')} options={TYPES} />
        </Field>
        <Field label="Contact person">
          <Input {...f('contactPerson')} />
        </Field>
        <Field label="Phone">
          <Input {...f('phone')} />
        </Field>
        <Field label="Email">
          <Input type="email" {...f('email')} />
        </Field>
        <Field label="City">
          <Input {...f('city')} />
        </Field>
        <Field label="GSTIN">
          <Input {...f('gstin')} />
        </Field>
        <Field label="Bank details" hint={s.hasBankDetails ? 'On file (encrypted). Enter new details to replace.' : 'Encrypted at rest; changes are audited.'}>
          <Input {...f('bankDetails')} autoComplete="off" placeholder="A/c, IFSC, bank" />
        </Field>
        <Field label="Rate notes" className="sm:col-span-2">
          <Textarea {...f('rateNotes')} placeholder="Season rates, contract validity…" />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={v.isActive} onChange={(e) => setV((x) => ({ ...x, isActive: e.target.checked }))} /> Active
        </label>
      </div>
    </Modal>
  );
}
