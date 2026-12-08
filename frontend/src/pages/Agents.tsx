import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, PageHeader, useToast } from '../components/ui';
import { ago } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function Agents() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<any | null>(null);
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['agents'], queryFn: () => api.get('/marketplace/agents') });
  return (
    <div>
      <PageHeader
        eyebrow="Marketplace"
        title="Partner agents"
        subtitle="Share a requirement with up to 3 partner agencies, compare their quotes and sell the best one with your margin."
        actions={
          can('agent.manage') && (
            <button className="btn-primary" onClick={() => setEdit({})}>
              <Plus className="h-4 w-4" /> Add agent
            </button>
          )
        }
      />
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Card>
          <Empty title="No partner agents yet" hint="Add a partner agency and give it a portal login. Agents never see customer contact details." />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data.map((a) => (
            <Card key={a.id} className={a.isActive ? '' : 'opacity-60'}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-display text-base font-bold">{a.companyName}</div>
                  <div className="text-xs text-ink-muted">
                    {a.contactName} · {a.city ?? '—'}
                  </div>
                  <div className="text-xs text-ink-faint">{a.email}</div>
                </div>
                {can('agent.manage') && (
                  <button className="btn-ghost btn-sm !px-2" onClick={() => setEdit(a)} aria-label="Edit">
                    <Pencil className="h-4 w-4" />
                  </button>
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {a.specialities.map((s: string) => (
                  <span key={s} className="tag">
                    {s}
                  </span>
                ))}
              </div>
              <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                {[
                  ['Shared', a.stats.shared],
                  ['Quoted', a.stats.quoted],
                  ['Won', a.stats.won],
                  ['Win %', `${a.stats.winRate}%`],
                ].map(([l, v]) => (
                  <div key={l as string} className="rounded-lg bg-slate-50 py-1.5 dark:bg-navy-700">
                    <div className="font-bold text-ink dark:text-white">{v}</div>
                    <div className="text-[10px] text-ink-muted">{l}</div>
                  </div>
                ))}
              </div>
              <div className="mt-2 text-xs text-ink-muted">
                {a.stats.avgRating ? `Avg rating ★ ${a.stats.avgRating}` : 'Not rated yet'} · Portal:{' '}
                {a.user ? (a.user.isActive ? `active${a.user.lastLoginAt ? `, last login ${ago(a.user.lastLoginAt)}` : ''}` : 'disabled') : 'no login'}
              </div>
            </Card>
          ))}
        </div>
      )}
      {edit && <AgentForm a={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function AgentForm({ a, onClose }: { a: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({
    companyName: a.companyName ?? '',
    contactName: a.contactName ?? '',
    email: a.email ?? '',
    phone: a.phone ?? '',
    city: a.city ?? '',
    specialities: (a.specialities ?? []).join(', '),
    password: '',
    isActive: a.isActive ?? true,
  });
  const m = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        companyName: v.companyName,
        contactName: v.contactName,
        email: v.email,
        phone: v.phone || null,
        city: v.city || null,
        specialities: v.specialities
          .split(',')
          .map((s: string) => s.trim())
          .filter(Boolean),
        isActive: v.isActive,
      };
      if (v.password) body.password = v.password;
      return a.id ? api.patch(`/marketplace/agents/${a.id}`, body) : api.post('/marketplace/agents', body);
    },
    onSuccess: () => {
      toast.success('Partner agent saved');
      qc.invalidateQueries({ queryKey: ['agents'] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: Exclude<keyof typeof v, 'isActive'>) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title={a.id ? 'Edit partner agent' : 'Add partner agent'}
      size="md"
      footer={
        <button className="btn-primary" disabled={!v.companyName || !v.contactName || !v.email || (!!v.password && v.password.length < 10) || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Agency name *" className="sm:col-span-2">
          <Input {...f('companyName')} />
        </Field>
        <Field label="Contact person *">
          <Input {...f('contactName')} />
        </Field>
        <Field label="Email (portal login) *">
          <Input type="email" {...f('email')} disabled={!!a.id} />
        </Field>
        <Field label="Phone">
          <Input {...f('phone')} />
        </Field>
        <Field label="City">
          <Input {...f('city')} />
        </Field>
        <Field label="Specialities" hint="Comma separated, e.g. Char Dham, Kashmir" className="sm:col-span-2">
          <Input {...f('specialities')} />
        </Field>
        <Field label={a.user ? 'Reset portal password' : 'Portal password'} hint="At least 10 characters. Leave empty to skip." className="sm:col-span-2">
          <Input type="password" autoComplete="new-password" {...f('password')} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={v.isActive} onChange={(e) => setV((x) => ({ ...x, isActive: e.target.checked }))} /> Active
        </label>
        <div className="sm:col-span-2">
          <Notice tone="info">Share the portal URL and password with the agent yourself. Agents only see anonymised requirements.</Notice>
        </div>
      </div>
    </Modal>
  );
}
