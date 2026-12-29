import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, CheckCircle2, Copy, Eye, EyeOff, KeyRound, Pencil, Plus, RefreshCw, Smartphone, Trash2, Webhook, XCircle } from 'lucide-react';
import { api, refreshSession } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, PageHeader, Select, Textarea, useToast } from '../components/ui';
import { FacebookIcon, GmailIcon, InstagramIcon, WhatsAppIcon } from '../components/ChannelIcons';
import { StatusPill } from '../components/StatusChip';
import { ago, date, dateTime, humanize, inr, isoDate } from '../utils/format';
import { runEmbeddedSignup } from '../utils/embeddedSignup';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tab = 'company' | 'sales' | 'quotation' | 'lookups' | 'users' | 'templates' | 'forms' | 'websites' | 'integrations' | 'campaigns' | 'seasons' | 'audit' | 'webhooks';

export default function SettingsPage() {
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const allTabs: { key: Tab; label: string; show: boolean }[] = [
    { key: 'company', label: 'Company', show: can('settings.read', 'settings.manage') },
    { key: 'sales', label: 'Sales & tax', show: can('settings.read', 'settings.manage') },
    { key: 'quotation', label: 'Quotation & cancellation', show: can('settings.read', 'settings.manage') },
    { key: 'lookups', label: 'Destinations & lookups', show: can('package.manage') },
    { key: 'users', label: 'Users & roles', show: can('user.manage') },
    { key: 'templates', label: 'Message templates', show: can('settings.read', 'settings.manage') },
    { key: 'forms', label: 'Website forms', show: can('settings.read', 'settings.manage') },
    { key: 'websites', label: 'Website API keys', show: can('settings.system') },
    { key: 'integrations', label: 'Integrations', show: can('settings.system') },
    { key: 'campaigns', label: 'Campaigns', show: can('campaign.manage', 'report.read') },
    { key: 'seasons', label: 'Yatra seasons', show: can('settings.read', 'settings.manage') },
    { key: 'audit', label: 'Audit log', show: can('audit.read') },
    { key: 'webhooks', label: 'Webhook log', show: can('settings.system') },
  ];
  const tabs = allTabs.filter((t) => t.show);
  const tab = (tabs.find((t) => t.key === sp.get('tab'))?.key ?? tabs[0]?.key) as Tab;
  return (
    <div>
      <PageHeader eyebrow="Administration" title="Settings" subtitle="Business rules, people, integrations and website lead capture." />
      <div className="grid gap-5 lg:grid-cols-[220px_1fr]">
        <nav className="card h-max p-2">
          {tabs.map((t) => (
            <button key={t.key} onClick={() => setSp({ tab: t.key }, { replace: true })} className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${tab === t.key ? 'bg-forest text-white' : 'hover:bg-mint-soft'}`}>
              {t.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0">
          {(tab === 'company' || tab === 'sales' || tab === 'quotation') && <BusinessSettings tab={tab} />}
          {tab === 'lookups' && <Lookups />}
          {tab === 'users' && <Users />}
          {tab === 'templates' && <Templates />}
          {tab === 'forms' && <WebsiteForms />}
          {tab === 'websites' && <Websites />}
          {tab === 'integrations' && <Integrations />}
          {tab === 'campaigns' && <Campaigns />}
          {tab === 'seasons' && <Seasons />}
          {tab === 'audit' && <AuditLog />}
          {tab === 'webhooks' && <Webhooks />}
        </div>
      </div>
    </div>
  );
}

/* ───────── Business settings (generic editor over the settings JSON) ───────── */
const LABELS: Record<string, string> = {
  gstPct: 'GST % on tour packages',
  tcsPct: 'TCS % on international packages',
  tcsAppliesToInternational: 'Apply TCS on international packages',
  discountApprovalLimitPct: 'Discount above this % needs Sales Manager approval',
  enquiryMergeWindowDays: 'Merge repeat enquiries from the same phone within (days)',
  assignmentMode: 'Lead assignment',
  firstResponseSlaMinutes: 'First-response SLA (minutes)',
  whatsappAlertToConsultant: 'WhatsApp alert to consultant on new lead',
  whatsappClickStubMatchHours: 'Match WhatsApp-click to first message within (hours)',
  validityDays: 'Quotation validity (days)',
  stateName: 'State (for CGST/SGST vs IGST)',
  tollFree: 'Toll-free number',
  logoUrl: 'Logo URL',
};

function BusinessSettings({ tab }: { tab: 'company' | 'sales' | 'quotation' }) {
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['settings'], queryFn: () => api.get('/settings') });
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const sections: Record<typeof tab, string[]> = { company: ['company'], sales: ['sales', 'tax', 'codes'], quotation: ['quotation', 'cancellation'] };
  return (
    <div className="space-y-5">
      {sections[tab].map((k) => (
        <SettingSection key={k} name={k} value={data[k]} />
      ))}
    </div>
  );
}

const TITLES: Record<string, string> = { company: 'Company profile', sales: 'Sales rules', tax: 'Tax', codes: 'Document numbering', quotation: 'Quotation defaults', cancellation: 'Cancellation policy' };

function SettingSection({ name, value }: { name: string; value: any }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState<any>(value);
  useEffect(() => {
    setV(value);
  }, [value]);
  const save = useMutation({
    mutationFn: () => api.put(`/settings/${name}`, v),
    onSuccess: () => {
      toast.success('Settings saved');
      qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: toast.error,
  });
  const editable = can('settings.manage');
  const render = (obj: any, path: string[]): React.ReactNode =>
    Object.entries(obj).map(([k, val]) => {
      const p = [...path, k];
      const label = LABELS[k] ?? humanize(k.replace(/([A-Z])/g, '_$1'));
      const update = (nv: unknown) =>
        setV((s: any) => {
          const copy = structuredClone(s);
          let o = copy;
          for (const key of p.slice(0, -1)) o = o[key];
          o[p[p.length - 1]] = nv;
          return copy;
        });
      if (k === 'slabs' && Array.isArray(val)) return <Slabs key={k} slabs={val as any[]} onChange={update} editable={editable} />;
      if (k === 'assignmentMode')
        return (
          <Field key={k} label={label}>
            <Select value={val as string} onChange={(e) => update(e.target.value)} options={[['ROUND_ROBIN', 'Round robin'], ['DESTINATION_SPECIALIST', 'Destination specialist'], ['MANUAL', 'Manual']]} />
          </Field>
        );
      if (typeof val === 'boolean')
        return (
          <label key={k} className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" className="accent-forest" checked={val} onChange={(e) => update(e.target.checked)} /> {label}
          </label>
        );
      if (typeof val === 'number')
        return (
          <Field key={k} label={label}>
            <Input type="number" step="any" value={val} onChange={(e) => update(Number(e.target.value))} />
          </Field>
        );
      if (Array.isArray(val))
        return (
          <Field key={k} label={`${label} (one per line)`} className="sm:col-span-2">
            <Textarea rows={4} value={(val as string[]).join('\n')} onChange={(e) => update(e.target.value.split('\n'))} onBlur={(e) => update(e.target.value.split('\n').map((x) => x.trim()).filter(Boolean))} />
          </Field>
        );
      if (val && typeof val === 'object')
        return (
          <fieldset key={k} className="grid gap-3 rounded-xl border border-ink-line p-3 sm:col-span-2 sm:grid-cols-2 dark:border-navy-600">
            <legend className="px-1 text-xs font-bold uppercase tracking-wider text-ink-muted">{label}</legend>
            {render(val, p)}
          </fieldset>
        );
      const long = typeof val === 'string' && val.length > 80;
      return (
        <Field key={k} label={label} className={long ? 'sm:col-span-2' : ''}>
          {long ? <Textarea rows={3} value={val as string} onChange={(e) => update(e.target.value)} /> : <Input value={(val as string) ?? ''} onChange={(e) => update(e.target.value)} />}
        </Field>
      );
    });
  return (
    <Card
      title={TITLES[name] ?? humanize(name)}
      actions={
        editable && (
          <button className="btn-primary btn-sm" disabled={save.isPending} onClick={() => save.mutate()}>
            Save
          </button>
        )
      }
    >
      {name === 'company' && <div className="mb-3"><Notice tone="info">Logo: place the file at <code>/img/travelbit-logo.png</code> (frontend/public/img and backend/assets) — PDFs and the sidebar use it automatically.</Notice></div>}
      <fieldset disabled={!editable} className="grid gap-3 sm:grid-cols-2">
        {render(v, [])}
      </fieldset>
    </Card>
  );
}

function Slabs({ slabs, onChange, editable }: { slabs: { minDaysBefore: number; chargePct: number }[]; onChange: (v: unknown) => void; editable: boolean }) {
  const set = (i: number, k: 'minDaysBefore' | 'chargePct', n: number) => onChange(slabs.map((s, j) => (j === i ? { ...s, [k]: n } : s)).sort((a, b) => b.minDaysBefore - a.minDaysBefore));
  return (
    <div className="sm:col-span-2">
      <div className="label">Cancellation slabs (charge on total tour cost)</div>
      <div className="space-y-2">
        {slabs.map((s, i) => (
          <div key={i} className="flex items-center gap-2 text-sm">
            <Input type="number" className="!w-24" value={s.minDaysBefore} onChange={(e) => set(i, 'minDaysBefore', Number(e.target.value))} />
            <span className="text-ink-muted">+ days before departure →</span>
            <Input type="number" className="!w-24" value={s.chargePct} onChange={(e) => set(i, 'chargePct', Number(e.target.value))} />
            <span className="text-ink-muted">% charge</span>
            {editable && (
              <button type="button" className="btn-ghost btn-sm !px-2 text-danger" onClick={() => onChange(slabs.filter((_, j) => j !== i))} aria-label="Remove slab">
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        ))}
      </div>
      {editable && (
        <button type="button" className="btn-outline btn-sm mt-2" onClick={() => onChange([...slabs, { minDaysBefore: 0, chargePct: 100 }])}>
          <Plus className="h-4 w-4" /> Add slab
        </button>
      )}
    </div>
  );
}

/* ───────── Lookups ───────── */
const REGIONS = [
  ['UTTARAKHAND_CHAR_DHAM', 'Uttarakhand & Char Dham'],
  ['HIMACHAL_KASHMIR', 'Himachal & Kashmir'],
  ['SOUTH_ASIA', 'South Asia'],
  ['SOUTH_EAST_ASIA', 'South-East Asia'],
  ['WEST_ASIA', 'West Asia'],
  ['AFRICA', 'Africa'],
  ['EUROPE', 'Europe'],
  ['OTHERS', 'Others'],
] as const;

function Lookups() {
  const toast = useToast();
  const qc = useQueryClient();
  const dest = useQuery<any[]>({ queryKey: ['destinations'], queryFn: () => api.get('/catalogue/destinations') });
  const l = useQuery<any>({ queryKey: ['lookups'], queryFn: () => api.get('/catalogue/lookups') });
  const [d, setD] = useState({ name: '', region: 'UTTARAKHAND_CHAR_DHAM' });
  const done = () => {
    qc.invalidateQueries({ queryKey: ['lookups'] });
    qc.invalidateQueries({ queryKey: ['destinations'] });
  };
  const addDest = useMutation({ mutationFn: () => api.post('/catalogue/destinations', d), onSuccess: () => (toast.success('Destination added'), setD({ ...d, name: '' }), done()), onError: toast.error });
  const toggleDest = useMutation({ mutationFn: (x: any) => api.patch(`/catalogue/destinations/${x.id}`, { isActive: !x.isActive }), onSuccess: done, onError: toast.error });
  return (
    <div className="space-y-5">
      <Card title="Destinations" bodyClass="p-0">
        <div className="grid gap-2 border-b border-ink-line p-3 sm:grid-cols-[1fr_1fr_auto] dark:border-navy-600">
          <Input placeholder="New destination, e.g. Ladakh" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
          <Select value={d.region} onChange={(e) => setD({ ...d, region: e.target.value })} options={REGIONS} />
          <button className="btn-primary" disabled={!d.name.trim() || addDest.isPending} onClick={() => addDest.mutate()}>
            <Plus className="h-4 w-4" /> Add
          </button>
        </div>
        {dest.isLoading ? (
          <Loading />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Destination</th>
                  <th>Region</th>
                  <th className="text-right">Packages</th>
                  <th className="text-right">Enquiries</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {(dest.data ?? []).map((x) => (
                  <tr key={x.id} className={x.isActive ? '' : 'opacity-50'}>
                    <td>
                      <b>{x.name}</b> <span className="text-xs text-ink-faint">{x.slug}</span>
                    </td>
                    <td className="text-xs">{REGIONS.find((r) => r[0] === x.region)?.[1] ?? x.region}</td>
                    <td className="text-right">{x._count.packages}</td>
                    <td className="text-right">{x._count.enquiries}</td>
                    <td>
                      <button className="btn-ghost btn-sm" onClick={() => toggleDest.mutate(x)}>
                        {x.isActive ? 'Hide' : 'Show'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <div className="grid gap-5 lg:grid-cols-3">
        <LookupList title="Departure cities" path="departure-cities" items={l.data?.departureCities} />
        <LookupList title="Package types / hotel tiers" path="package-types" items={l.data?.packageTypes} />
        <LookupList title="Package categories" path="categories" items={l.data?.categories} canToggle={false} />
      </div>
    </div>
  );
}

function LookupList({ title, path, items, canToggle = true }: { title: string; path: string; items?: any[]; canToggle?: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const add = useMutation({ mutationFn: () => api.post(`/catalogue/${path}`, { name: name.trim() }), onSuccess: () => (setName(''), qc.invalidateQueries({ queryKey: ['lookups'] })), onError: toast.error });
  const toggle = useMutation({ mutationFn: (x: any) => api.patch(`/catalogue/${path}/${x.id}`, { isActive: !x.isActive }), onSuccess: () => qc.invalidateQueries({ queryKey: ['lookups'] }), onError: toast.error });
  return (
    <Card title={title}>
      <div className="mb-3 flex gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add…" onKeyDown={(e) => e.key === 'Enter' && name.trim() && add.mutate()} />
        <button className="btn-outline btn-sm" disabled={!name.trim() || add.isPending} onClick={() => add.mutate()} aria-label={`Add to ${title}`}>
          <Plus className="h-4 w-4" />
        </button>
      </div>
      <ul className="space-y-1 text-sm">
        {(items ?? []).map((x) => (
          <li key={x.id} className={`flex items-center justify-between rounded-lg px-2 py-1 hover:bg-slate-50 dark:hover:bg-navy-700 ${x.isActive === false ? 'opacity-50' : ''}`}>
            {x.name}
            {canToggle && (
              <button className="text-xs text-ink-muted hover:text-forest" onClick={() => toggle.mutate(x)}>
                {x.isActive === false ? 'Enable' : 'Disable'}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/* ───────── Users ───────── */
const ROLE_OPTIONS = [
  ['SUPER_ADMIN', 'Super Admin'],
  ['ADMIN', 'Admin'],
  ['SALES_MANAGER', 'Sales Manager'],
  ['CONSULTANT', 'Travel Consultant'],
  ['OPERATIONS', 'Operations'],
  ['ACCOUNTS', 'Accounts'],
] as const;

function Users() {
  const [edit, setEdit] = useState<any | null>(null);
  const [showRoles, setShowRoles] = useState(false);
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['users'], queryFn: () => api.get('/settings/users') });
  const roles = useQuery<any>({ queryKey: ['roles'], queryFn: () => api.get('/settings/roles'), enabled: showRoles });
  return (
    <div className="space-y-5">
      <Card
        title="Team"
        bodyClass="p-0"
        actions={
          <>
            <button className="btn-ghost btn-sm" onClick={() => setShowRoles((s) => !s)}>
              {showRoles ? 'Hide' : 'View'} role permissions
            </button>
            <button className="btn-primary btn-sm" onClick={() => setEdit({})}>
              <Plus className="h-4 w-4" /> Add user
            </button>
          </>
        }
      >
        <ErrorBox error={error} />
        {isLoading ? (
          <Loading />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Leads</th>
                  <th>Specialities</th>
                  <th>Last login</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {(data ?? []).map((u) => (
                  <tr key={u.id} className={u.isActive ? '' : 'opacity-50'}>
                    <td>
                      <b>{u.name}</b>
                      <div className="text-xs text-ink-faint">{u.email}</div>
                    </td>
                    <td className="text-xs">{u.role.name}{u.partnerAgent ? ` · ${u.partnerAgent.companyName}` : ''}</td>
                    <td className="text-xs">{u.acceptsLeads ? 'Receives leads' : '—'}</td>
                    <td className="text-xs">{u.specialities.join(', ') || '—'}</td>
                    <td className="text-xs">{u.lastLoginAt ? ago(u.lastLoginAt) : 'Never'}</td>
                    <td>
                      {u.role.key !== 'PARTNER_AGENT' && (
                        <button className="btn-ghost btn-sm !px-2" onClick={() => setEdit(u)} aria-label="Edit">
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
      {showRoles && roles.data && (
        <Card title="Role permissions" bodyClass="p-0">
          <div className="overflow-x-auto">
            <table className="table-base text-xs">
              <thead>
                <tr>
                  <th>Permission</th>
                  {roles.data.roles.map((r: any) => (
                    <th key={r.key} className="text-center">
                      {r.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.entries(roles.data.permissions as Record<string, string>).map(([k, label]) => (
                  <tr key={k}>
                    <td>{label}</td>
                    {roles.data.roles.map((r: any) => (
                      <td key={r.key} className="text-center">
                        {r.permissions.includes(k) ? <CheckCircle2 className="mx-auto h-4 w-4 text-success" /> : <span className="text-ink-faint">·</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {edit && <UserForm u={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function UserForm({ u, onClose }: { u: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data: l } = useQuery<any>({ queryKey: ['lookups'], queryFn: () => api.get('/catalogue/lookups') });
  const [v, setV] = useState({
    name: u.name ?? '',
    email: u.email ?? '',
    phone: u.phone ?? '',
    whatsapp: u.whatsapp ?? '',
    role: u.role?.key ?? 'CONSULTANT',
    password: '',
    isActive: u.isActive ?? true,
    acceptsLeads: u.acceptsLeads ?? true,
    specialities: (u.specialities ?? []) as string[],
  });
  const m = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { name: v.name, email: v.email, phone: v.phone || null, whatsapp: v.whatsapp || null, role: v.role, isActive: v.isActive, acceptsLeads: v.acceptsLeads, specialities: v.specialities };
      if (v.password) body.password = v.password;
      return u.id ? api.patch(`/settings/users/${u.id}`, body) : api.post('/settings/users', body);
    },
    onSuccess: () => {
      toast.success('User saved');
      qc.invalidateQueries({ queryKey: ['users'] });
      qc.invalidateQueries({ queryKey: ['lookups'] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: 'name' | 'email' | 'phone' | 'whatsapp' | 'role' | 'password') => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  const pwOk = !v.password || (v.password.length >= 10 && /[A-Za-z]/.test(v.password) && /\d/.test(v.password));
  return (
    <Modal
      open
      onClose={onClose}
      title={u.id ? `Edit ${u.name}` : 'Add user'}
      size="md"
      footer={
        <button className="btn-primary" disabled={!v.name || !v.email || (!u.id && !v.password) || !pwOk || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name *">
          <Input {...f('name')} />
        </Field>
        <Field label="Email *">
          <Input type="email" {...f('email')} />
        </Field>
        <Field label="Mobile">
          <Input {...f('phone')} />
        </Field>
        <Field label="WhatsApp (for lead alerts)">
          <Input {...f('whatsapp')} />
        </Field>
        <Field label="Role">
          <Select {...f('role')} options={ROLE_OPTIONS} />
        </Field>
        <Field label={u.id ? 'Reset password' : 'Password *'} error={pwOk ? undefined : 'At least 10 characters with a letter and a number'} hint="Signs the user out of all devices when changed">
          <Input type="password" autoComplete="new-password" {...f('password')} />
        </Field>
        <div className="sm:col-span-2">
          <div className="label">Destination specialities (used by specialist assignment)</div>
          <div className="flex flex-wrap gap-1.5">
            {(l?.destinations ?? []).map((d: any) => (
              <button
                type="button"
                key={d.id}
                onClick={() => setV((x) => ({ ...x, specialities: x.specialities.includes(d.slug) ? x.specialities.filter((s) => s !== d.slug) : [...x.specialities, d.slug] }))}
                className={`chip !py-1 ${v.specialities.includes(d.slug) ? 'bg-forest text-white' : 'bg-slate-100 text-ink-body dark:bg-navy-700'}`}
              >
                {d.name}
              </button>
            ))}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={v.acceptsLeads} onChange={(e) => setV((x) => ({ ...x, acceptsLeads: e.target.checked }))} /> Receives new leads
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={v.isActive} onChange={(e) => setV((x) => ({ ...x, isActive: e.target.checked }))} /> Active
        </label>
      </div>
    </Modal>
  );
}

/* ───────── Templates ───────── */
function Templates() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<any | null>(null);
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['templates', 'all'], queryFn: () => api.get('/settings/templates') });
  return (
    <Card
      title="Message templates"
      bodyClass="p-0"
      actions={
        can('settings.manage') && (
          <button className="btn-primary btn-sm" onClick={() => setEdit({})}>
            <Plus className="h-4 w-4" /> New template
          </button>
        )
      }
    >
      <div className="border-b border-ink-line px-4 py-2 text-xs text-ink-muted dark:border-navy-600">
        Placeholders: {'{{customerName}} {{packageName}} {{destination}} {{travelDate}} {{consultantName}} {{companyName}} {{tollFree}} {{whatsapp}} {{enquiryCode}} {{total}} {{link}} {{validUntil}} {{amount}} {{tour}} {{bookingCode}}'}. For WhatsApp messages outside the 24-hour window, enter the approved Meta template name.
      </div>
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : (
        <ul className="divide-y divide-ink-line dark:divide-navy-600">
          {(data ?? []).map((t) => (
            <li key={t.id} className="flex items-start justify-between gap-2 px-4 py-3 text-sm">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <b>{t.name}</b> <span className="tag">{t.channel}</span> <span className="text-xs text-ink-faint">{t.key}</span>
                  {!t.isActive && <span className="chip bg-slate-100 text-slate-500">Inactive</span>}
                  {t.waTemplateName && <span className="text-xs text-ink-faint">Meta: {t.waTemplateName}</span>}
                </div>
                <div className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-ink-muted">{t.body}</div>
              </div>
              {can('settings.manage') && (
                <button className="btn-ghost btn-sm !px-2" onClick={() => setEdit(t)} aria-label="Edit">
                  <Pencil className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && <TemplateForm t={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function TemplateForm({ t, onClose }: { t: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ key: t.key ?? '', name: t.name ?? '', channel: t.channel ?? 'WHATSAPP', category: t.category ?? 'sales', subject: t.subject ?? '', body: t.body ?? '', waTemplateName: t.waTemplateName ?? '', waLanguage: t.waLanguage ?? 'en', isActive: t.isActive ?? true });
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, subject: v.subject || null, waTemplateName: v.waTemplateName || null };
      return t.id ? api.patch(`/settings/templates/${t.id}`, body) : api.post('/settings/templates', body);
    },
    onSuccess: () => {
      toast.success('Template saved');
      qc.invalidateQueries({ queryKey: ['templates'] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: Exclude<keyof typeof v, 'isActive'>) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title={t.id ? 'Edit template' : 'New template'}
      size="lg"
      footer={
        <button className="btn-primary" disabled={!v.key || !v.name || !v.body || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Key (lowercase, underscores)">
          <Input {...f('key')} disabled={!!t.id} />
        </Field>
        <Field label="Name">
          <Input {...f('name')} />
        </Field>
        <Field label="Channel">
          <Select {...f('channel')} options={[['WHATSAPP', 'WhatsApp'], ['EMAIL', 'Email'], ['SMS', 'SMS']]} />
        </Field>
        <Field label="Category">
          <Input {...f('category')} />
        </Field>
        {v.channel === 'EMAIL' && (
          <Field label="Subject" className="sm:col-span-2">
            <Input {...f('subject')} />
          </Field>
        )}
        <Field label="Body" className="sm:col-span-2">
          <Textarea rows={6} {...f('body')} />
        </Field>
        {v.channel === 'WHATSAPP' && (
          <>
            <Field label="Approved Meta template name" hint="Needed to message customers outside the 24-hour window">
              <Input {...f('waTemplateName')} />
            </Field>
            <Field label="Template language">
              <Input {...f('waLanguage')} />
            </Field>
          </>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={v.isActive} onChange={(e) => setV((x) => ({ ...x, isActive: e.target.checked }))} /> Active
        </label>
      </div>
    </Modal>
  );
}

/* ───────── Website forms ───────── */
const CANON = ['name', 'phone', 'email', 'package', 'destination', 'travelDate', 'travellers', 'departureCity', 'message', 'duration', 'season', 'packageType', 'children'];

function WebsiteForms() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<any | null>(null);
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['website-forms'], queryFn: () => api.get('/settings/website-forms') });
  return (
    <Card
      title="Website forms → CRM"
      bodyClass="p-0"
      actions={
        can('settings.manage') && (
          <button className="btn-primary btn-sm" onClick={() => setEdit({})}>
            <Plus className="h-4 w-4" /> Add form
          </button>
        )
      }
    >
      <div className="border-b border-ink-line px-4 py-2 text-xs text-ink-muted dark:border-navy-600">
        Every form on travelbitholidays.co posts to <code>/api/public/enquiries</code> with its <code>form_id</code>. Built-in forms already understand the site’s field names; add a field map only for new or renamed fields. See docs/WEBSITE_INTEGRATION.md.
      </div>
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Empty title="No forms registered" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Form</th>
                <th>form_id</th>
                <th>Kind</th>
                <th>Page</th>
                <th className="text-right">Enquiries</th>
                <th>Last submission</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.map((f) => (
                <tr key={f.id} className={f.isActive ? '' : 'opacity-50'}>
                  <td className="font-medium">{f.name}</td>
                  <td className="font-mono text-xs">{f.formKey}</td>
                  <td>
                    <span className="tag">{humanize(f.kind)}</span>
                  </td>
                  <td className="max-w-[160px] truncate text-xs">{f.pageUrl ?? '—'}</td>
                  <td className="text-right">{f.enquiries}</td>
                  <td className="text-xs">{f.lastSubmission ? ago(f.lastSubmission) : <span className="text-amber-700">No submissions yet</span>}</td>
                  <td>
                    {can('settings.manage') && (
                      <button className="btn-ghost btn-sm !px-2" onClick={() => setEdit(f)} aria-label="Edit">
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
      {edit && <FormEditor f={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function FormEditor({ f, onClose }: { f: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ formKey: f.formKey ?? '', name: f.name ?? '', pageUrl: f.pageUrl ?? '', kind: f.kind ?? 'ENQUIRY', defaultDestination: f.defaultDestination ?? '', isActive: f.isActive ?? true });
  const [map, setMap] = useState<[string, string][]>(Object.entries((f.fieldMap as Record<string, string>) ?? {}));
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, pageUrl: v.pageUrl || null, defaultDestination: v.defaultDestination || null, fieldMap: Object.fromEntries(map.filter(([k, c]) => k && c)) };
      return f.id ? api.patch(`/settings/website-forms/${f.id}`, body) : api.post('/settings/website-forms', body);
    },
    onSuccess: () => {
      toast.success('Form saved');
      qc.invalidateQueries({ queryKey: ['website-forms'] });
      onClose();
    },
    onError: toast.error,
  });
  const fld = (k: Exclude<keyof typeof v, 'isActive'>) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title={f.id ? `Edit ${f.name}` : 'Register website form'}
      size="lg"
      footer={
        <button className="btn-primary" disabled={!v.formKey || !v.name || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="form_id">
          <Input {...fld('formKey')} disabled={!!f.id} />
        </Field>
        <Field label="Name">
          <Input {...fld('name')} />
        </Field>
        <Field label="Page URL">
          <Input {...fld('pageUrl')} placeholder="/kashmir/" />
        </Field>
        <Field label="Kind">
          <Select {...fld('kind')} options={[['ENQUIRY', 'Enquiry'], ['SEARCH_INTENT', 'Search intent'], ['NEWSLETTER', 'Newsletter'], ['WHATSAPP_CLICK', 'WhatsApp click']]} />
        </Field>
        <Field label="Default destination slug" hint="e.g. char-dham, kashmir">
          <Input {...fld('defaultDestination')} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={v.isActive} onChange={(e) => setV((x) => ({ ...x, isActive: e.target.checked }))} /> Active
        </label>
        <div className="sm:col-span-2">
          <div className="label">Extra field mapping (website field name → CRM field)</div>
          <div className="space-y-2">
            {map.map(([k, c], i) => (
              <div key={i} className="flex gap-2">
                <input className="input" placeholder="website field, e.g. yatri_count" value={k} onChange={(e) => setMap((s) => s.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))} />
                <select className="input" value={c} onChange={(e) => setMap((s) => s.map((x, j) => (j === i ? [x[0], e.target.value] : x)))}>
                  <option value="">→ CRM field</option>
                  {CANON.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn-ghost btn-sm !px-2 text-danger" onClick={() => setMap((s) => s.filter((_, j) => j !== i))} aria-label="Remove">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="btn-outline btn-sm mt-2" onClick={() => setMap((s) => [...s, ['', '']])}>
            <Plus className="h-4 w-4" /> Add mapping
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ───────── Website API keys ───────── */
function Websites() {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ name: 'TravelBit website', domain: 'travelbitholidays.co' });
  const [newKey, setNewKey] = useState<string | null>(null);
  const { data, isLoading } = useQuery<any[]>({ queryKey: ['websites'], queryFn: () => api.get('/settings/websites') });
  const create = useMutation({ mutationFn: () => api.post<any>('/settings/websites', v), onSuccess: (r) => (setNewKey(r.apiKey), qc.invalidateQueries({ queryKey: ['websites'] })), onError: toast.error });
  const revoke = useMutation({ mutationFn: (id: string) => api.post(`/settings/websites/${id}/revoke`), onSuccess: () => qc.invalidateQueries({ queryKey: ['websites'] }), onError: toast.error });
  return (
    <div className="space-y-5">
      {newKey && (
        <Notice tone="warn">
          <div className="font-semibold">Copy this API key now — it will not be shown again.</div>
          <div className="mt-1 flex items-center gap-2">
            <code className="break-all rounded bg-white px-2 py-1 text-xs text-ink">{newKey}</code>
            <button className="btn-outline btn-sm" onClick={() => navigator.clipboard.writeText(newKey).then(() => toast.success('Copied'))}>
              <Copy className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-1 text-xs">Put it in the website snippet as <code>data-key</code>. It only allows creating enquiries.</div>
        </Notice>
      )}
      <Card title="Create API key">
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Name" />
          <Input value={v.domain} onChange={(e) => setV({ ...v, domain: e.target.value })} placeholder="Domain" />
          <button className="btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>
            <KeyRound className="h-4 w-4" /> Generate
          </button>
        </div>
      </Card>
      <Card title="Keys" bodyClass="p-0">
        {isLoading ? (
          <Loading />
        ) : !data?.length ? (
          <Empty title="No keys" />
        ) : (
          <table className="table-base">
            <tbody>
              {data.map((w) => (
                <tr key={w.id} className={w.isActive ? '' : 'opacity-50'}>
                  <td>
                    <b>{w.name}</b>
                    <div className="text-xs text-ink-faint">{w.domain}</div>
                  </td>
                  <td className="font-mono text-xs">{w.keyPrefix}…</td>
                  <td className="text-xs">{date(w.createdAt)}</td>
                  <td>
                    {w.isActive ? (
                      <button className="btn-ghost btn-sm text-danger" onClick={() => confirm('Revoke this key? The website will stop sending leads until a new key is installed.') && revoke.mutate(w.id)}>
                        Revoke
                      </button>
                    ) : (
                      'Revoked'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

/* ───────── Integrations ───────── */
const MetaIcon = () => (
  <span className="flex items-center -space-x-1.5">
    <FacebookIcon className="h-4 w-4 ring-1 ring-white rounded-full" />
    <InstagramIcon className="h-4 w-4 bg-white rounded-md ring-1 ring-white" />
  </span>
);

const PROVIDER_INFO: Record<string, { title: string; subtitle: string; webhook?: string; icon: JSX.Element }> = {
  meta_app: {
    title: 'Meta app (one app for WhatsApp, Messenger, Instagram & Lead Ads)',
    subtitle:
      'From developers.facebook.com → your app → App settings → Basic (App ID, App secret). The System user token comes from Business settings → System users, with the app, both WhatsApp accounts, the Page and Instagram assigned. Use the webhook URL below for WhatsApp, Page and Instagram webhooks, with the same verify token.',
    webhook: '/api/webhooks/meta',
    icon: <MetaIcon />,
  },
  whatsapp: {
    title: 'WhatsApp number 1',
    subtitle: 'From the app → WhatsApp → API Setup. Leave the token, secret and verify token blank to use the Meta app ones.',
    icon: <WhatsAppIcon className="h-5 w-5" />,
  },
  whatsapp2: {
    title: 'WhatsApp number 2',
    subtitle: 'A second WhatsApp number (same or another WhatsApp Business Account). Replies go out from the number the customer wrote to.',
    icon: <WhatsAppIcon className="h-5 w-5" />,
  },
  meta_leads: {
    title: 'Facebook Page (Messenger + Lead Ads)',
    subtitle: 'Page messages appear in Chat → Facebook and Lead Ad forms (Facebook and Instagram) become enquiries. The Page token is fetched automatically with the System user token.',
    icon: <MetaIcon />,
  },
  instagram: {
    title: 'Instagram direct messages',
    subtitle: 'The Instagram professional account linked to the Facebook Page above. DMs appear in Chat → Instagram; replies are possible within 24 hours of the customer’s last message.',
    icon: <InstagramIcon className="h-5 w-5" />,
  },
  smtp: {
    title: 'Email account 1',
    subtitle: 'Business email (e.g. info@travelbitholidays.co via Hostinger: smtp.hostinger.com, port 465, TLS true). All email (quotations, vouchers, invoices, replies, supplier requests, reports) goes out from the info@ account only, with a copy in its Sent folder.',
    icon: <GmailIcon className="h-5 w-5" />,
  },
  gmail: {
    title: 'Email account 2',
    subtitle: 'A second mailbox, e.g. Gmail with an App Password (smtp.gmail.com, port 465, TLS true). Its incoming mail appears in Chat; customers are always answered from the info@ account.',
    icon: <GmailIcon className="h-5 w-5" />,
  },
  claude: {
    title: 'Claude API',
    subtitle: 'API key from platform.claude.com → API keys. Stored encrypted; staff never see it. Default model claude-opus-5-6 (needs the organisation’s standard 30-day data retention). Usage is billed to your Anthropic account.',
    icon: <Bot className="h-5 w-5 text-forest" />,
  },
  automation: {
    title: 'FastAPI / n8n Lead Webhook',
    subtitle: 'Push verified leads into POST /api/webhooks/leads (X-TB-Webhook-Secret), verify incoming email/social messages via Lead Verification URL (expects {"valid": true/false}), and trigger an outbound webhook on new leads.',
    webhook: '/api/webhooks/leads',
    icon: <Webhook className="h-5 w-5 text-forest" />,
  },
};

const PROVIDER_GROUPS: { title: string; hint: string; keys: string[] }[] = [
  { title: 'Meta app', hint: 'Set this up first: the channels below use its secret, verify token and System user token.', keys: ['meta_app'] },
  { title: 'WhatsApp', hint: 'Up to two WhatsApp numbers. Incoming chats are filed under the number they came in on.', keys: ['whatsapp', 'whatsapp2'] },
  { title: 'Facebook & Instagram', hint: 'Messenger and Instagram DMs in the chat, plus Lead Ad forms as enquiries.', keys: ['meta_leads', 'instagram'] },
  { title: 'Email', hint: 'Two sending accounts. Staff pick the “From” account in the chat.', keys: ['smtp', 'gmail'] },
  { title: 'Automation (FastAPI & n8n)', hint: 'Two-way webhook sync for external FastAPI services and n8n workflows.', keys: ['automation'] },
  { title: 'Claude AI assistant', hint: 'The chat assistant (robot icon in the top bar, Ctrl + J) that looks up CRM data and prepares changes for staff to confirm.', keys: ['claude'] },
];

function Integrations() {
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['integrations'], queryFn: () => api.get('/settings/integrations') });
  if (isLoading) return <Loading />;
  const items = data ?? [];
  const connectedCount = items.filter((p) => p.status === 'CONNECTED').length;

  return (
    <div className="space-y-6">
      <ErrorBox error={error} />
      <Notice tone="info">
        <b>{connectedCount} of {items.length}</b> integrations verified. “Connected” appears only after the provider confirms your credentials. Saving new credentials resets status until you click <b>Verify</b>. All secrets are encrypted with AES-256-GCM at rest.
      </Notice>

      {PROVIDER_GROUPS.map((g) => {
        const group = items.filter((p) => g.keys.includes(p.provider));
        if (!group.length) return null;
        return (
          <div key={g.title} className="space-y-3">
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-forest">{g.title}</h3>
              <p className="text-xs text-ink-muted">{g.hint}</p>
            </div>
            {group.map((p) => (
              <Provider key={p.provider} p={p} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Provider({ p }: { p: any }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(p.fields.map((f: any) => [f.key, f.value])));
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const [verify, setVerify] = useState<{ ok: boolean; detail: string } | null>(null);
  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['integrations'] });
    qc.invalidateQueries({ queryKey: ['sidebar', 'channels'] });
    qc.invalidateQueries({ queryKey: ['inbox', 'status'] });
  };
  const save = useMutation({
    mutationFn: () => api.put(`/settings/integrations/${p.provider}`, v),
    onSuccess: () => {
      toast.success('Credentials saved — click Verify to test connection');
      setVerify(null);
      invalidateAll();
    },
    onError: toast.error,
  });
  const check = useMutation({
    mutationFn: () => api.post<any>(`/settings/integrations/${p.provider}/verify`),
    onSuccess: (r) => {
      setVerify(r);
      if (r.ok) toast.success(`${PROVIDER_INFO[p.provider]?.title ?? p.provider} connected`);
      invalidateAll();
    },
    onError: toast.error,
  });
  const disconnect = useMutation({
    mutationFn: () => api.post<any>(`/settings/integrations/${p.provider}/disconnect`),
    onSuccess: () => {
      setVerify(null);
      toast.info(`${PROVIDER_INFO[p.provider]?.title ?? p.provider} disconnected — you can now edit credentials`);
      invalidateAll();
    },
    onError: toast.error,
  });
  const sync = useMutation({
    mutationFn: () => api.post<{ ok: boolean; detail: string }>(`/settings/integrations/${p.provider}/sync`),
    onSuccess: (r) => {
      setVerify(r);
      if (r.ok) toast.success(r.detail);
      else toast.info(r.detail);
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['inbox'] });
    },
    onError: toast.error,
  });
  const canSync = p.provider === 'meta_leads' || p.provider === 'instagram' || p.provider === 'smtp' || p.provider === 'gmail';
  const info = PROVIDER_INFO[p.provider] ?? { title: p.provider, subtitle: '', icon: <KeyRound className="h-5 w-5 text-forest" /> };
  const webhookUrl = info.webhook ? `${window.location.origin}${info.webhook}` : null;
  const isConnected = p.status === 'CONNECTED';
  const summaryFields = p.fields.filter((f: any) => !f.secret && v[f.key]);

  return (
    <Card
      className="overflow-hidden"
      title={
        <div className="flex items-center gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-ink-line bg-slate-50 shadow-sm">
            {info.icon}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-ink">{info.title}</span>
              <StatusPill status={p.status} />
            </div>
          </div>
        </div>
      }
      actions={
        <div className="flex items-center gap-2">
          {isConnected ? (
            <>
              {canSync && (
                <button className="btn-outline btn-sm" disabled={sync.isPending} onClick={() => sync.mutate()}>
                  <RefreshCw className={`h-3.5 w-3.5 ${sync.isPending ? 'animate-spin' : ''}`} /> {sync.isPending ? 'Syncing…' : 'Sync old data'}
                </button>
              )}
              <button className="btn-outline btn-sm text-danger hover:border-danger/40 hover:bg-red-50" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
                {disconnect.isPending ? 'Disconnecting…' : 'Disconnect'}
              </button>
            </>
          ) : (
            <>
              <button className="btn-outline btn-sm" disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : 'Save'}
              </button>
              <button className="btn-forest btn-sm" disabled={check.isPending} onClick={() => check.mutate()}>
                <RefreshCw className={`h-3.5 w-3.5 ${check.isPending ? 'animate-spin' : ''}`} /> Verify
              </button>
            </>
          )}
        </div>
      }
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-muted">{info.subtitle}</p>
        {webhookUrl && (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-full border border-ink-line bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-ink-body transition hover:border-forest/40 hover:bg-mint-soft"
            onClick={() => {
              navigator.clipboard?.writeText(webhookUrl);
              toast.success('Webhook URL copied');
            }}
            title="Copy webhook URL"
          >
            <span className="font-mono text-[10px] text-ink-muted">{info.webhook}</span>
            <Copy className="h-3 w-3 text-forest" />
          </button>
        )}
      </div>

      {!isConnected && (p.provider === 'whatsapp' || p.provider === 'whatsapp2') && (
        <CoexistenceConnect
          line={p.provider}
          onDone={(r) => {
            setVerify(r);
            invalidateAll();
          }}
        />
      )}

      {isConnected ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 text-xs text-emerald-900">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {summaryFields.length > 0 ? (
              summaryFields.map((f: any) => (
                <span key={f.key}>
                  <span className="text-emerald-700/80">{f.label}:</span> <b>{v[f.key]}</b>
                </span>
              ))
            ) : (
              <span>Credentials verified and active.</span>
            )}
          </div>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {p.fields.map((f: any) => (
            <Field key={f.key} label={`${f.label}${f.optional ? ' (optional)' : ''}`}>
              <div className="relative">
                <Input
                  type={f.secret && !reveal[f.key] ? 'password' : 'text'}
                  autoComplete="off"
                  className={f.secret ? 'pr-9' : undefined}
                  value={v[f.key] ?? ''}
                  placeholder={f.secret && f.isSet ? 'Saved – type to replace' : `Enter ${f.label.toLowerCase()}`}
                  onChange={(e) => setV((x) => ({ ...x, [f.key]: e.target.value }))}
                />
                {f.secret && (
                  <button
                    type="button"
                    onClick={() => setReveal((r) => ({ ...r, [f.key]: !r[f.key] }))}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-faint transition hover:text-ink"
                    aria-label={reveal[f.key] ? 'Hide secret' : 'Show secret'}
                  >
                    {reveal[f.key] ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                )}
              </div>
            </Field>
          ))}
        </div>
      )}

      {verify && (
        <div className="animate-pop-in mt-3">
          <Notice tone={verify.ok ? 'success' : 'warn'}>
            {verify.detail}
          </Notice>
        </div>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-4 text-xs">
        {p.lastVerifiedAt && <span className="text-ink-faint">Last verified {dateTime(p.lastVerifiedAt)}</span>}
        {p.lastError && p.status !== 'CONNECTED' && <span className="text-danger">Last error: {p.lastError}</span>}
      </div>
    </Card>
  );
}

/** "Keep the WhatsApp Business app on the phone" – Meta Embedded Signup (coexistence). */
function CoexistenceConnect({ line, onDone }: { line: 'whatsapp' | 'whatsapp2'; onDone: (r: { ok: boolean; detail: string }) => void }) {
  const toast = useToast();
  const cfg = useQuery<{ appId: string | null; configId: string | null }>({
    queryKey: ['integrations', 'coexistence-config'],
    queryFn: () => api.get('/settings/integrations/whatsapp-coexistence/config'),
  });
  const connect = useMutation({
    mutationFn: async () => {
      const { appId, configId } = cfg.data ?? {};
      if (!appId || !configId) throw new Error('Add the App ID and the Embedded Signup configuration ID in the Meta app card first');
      const r = await runEmbeddedSignup(appId, configId);
      // Facebook's code works once: renew the login first (it may have expired while the popup was open), then send the code a single time.
      if (!(await refreshSession())) throw new Error('Your login has expired. Log in again, then connect WhatsApp.');
      return api.postOnce<{ ok: boolean; detail: string; sync?: Record<string, string> }>('/settings/integrations/whatsapp-coexistence/connect', { line, ...r });
    },
    onSuccess: (r) => {
      onDone(r);
      if (r.ok) toast.success('WhatsApp connected — it keeps working on the phone too');
      else toast.info(r.detail);
    },
    onError: toast.error,
  });
  const ready = !!cfg.data?.appId && !!cfg.data?.configId;
  return (
    <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 text-xs text-ink-body">
          <div className="flex items-center gap-1.5 font-semibold text-ink">
            <Smartphone className="h-4 w-4 text-forest" /> Keep using the WhatsApp Business app on the phone
          </div>
          <p className="mt-0.5 text-ink-muted">
            Connect the number with Facebook: chats show on the phone, WhatsApp Web and in the CRM. The owner approves it on the phone (WhatsApp Business app 2.24.17 or newer).
          </p>
          {!ready && !cfg.isLoading && <p className="mt-1 text-amber-700">Add the Embedded Signup configuration ID in the Meta app card to enable this.</p>}
        </div>
        <button className="btn-forest btn-sm shrink-0" disabled={!ready || connect.isPending} onClick={() => connect.mutate()}>
          {connect.isPending ? 'Connecting…' : 'Connect WhatsApp Business app'}
        </button>
      </div>
      <p className="mt-2 text-[11px] text-ink-faint">Or fill the fields below for a number that is used only through the CRM (Cloud API).</p>
    </div>
  );
}

/* ───────── Campaigns ───────── */
function Campaigns() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<any | null>(null);
  const { data, isLoading } = useQuery<any[]>({ queryKey: ['campaigns'], queryFn: () => api.get('/settings/campaigns') });
  return (
    <Card
      title="Marketing campaigns"
      bodyClass="p-0"
      actions={
        can('campaign.manage') && (
          <button className="btn-primary btn-sm" onClick={() => setEdit({})}>
            <Plus className="h-4 w-4" /> Add campaign
          </button>
        )
      }
    >
      <div className="border-b border-ink-line px-4 py-2 text-xs text-ink-muted dark:border-navy-600">Enter actual spend to see cost per lead and cost per booking. Enquiries are linked by utm_campaign.</div>
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Empty title="No campaigns" />
      ) : (
        <table className="table-base">
          <thead>
            <tr>
              <th>Campaign</th>
              <th>Platform</th>
              <th>utm_campaign</th>
              <th className="text-right">Spend</th>
              <th className="text-right">Enquiries</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id} className={c.isActive ? '' : 'opacity-50'}>
                <td className="font-medium">{c.name}</td>
                <td className="text-xs">{humanize(c.platform)}</td>
                <td className="font-mono text-xs">{c.utmCampaign ?? '—'}</td>
                <td className="text-right">{inr(c.spend)}</td>
                <td className="text-right">{c._count.enquiries}</td>
                <td>
                  {can('campaign.manage') && (
                    <button className="btn-ghost btn-sm !px-2" onClick={() => setEdit(c)} aria-label="Edit">
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {edit && <CampaignForm c={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function CampaignForm({ c, onClose }: { c: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ name: c.name ?? '', platform: c.platform ?? 'GOOGLE_ADS', utmCampaign: c.utmCampaign ?? '', startDate: isoDate(c.startDate), endDate: isoDate(c.endDate), spend: String(c.spend ?? 0), isActive: c.isActive ?? true });
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, utmCampaign: v.utmCampaign || null, startDate: v.startDate || null, endDate: v.endDate || null, spend: Number(v.spend) };
      return c.id ? api.patch(`/settings/campaigns/${c.id}`, body) : api.post('/settings/campaigns', body);
    },
    onSuccess: () => {
      toast.success('Campaign saved');
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: Exclude<keyof typeof v, 'isActive'>) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title={c.id ? 'Edit campaign' : 'Add campaign'}
      size="md"
      footer={
        <button className="btn-primary" disabled={!v.name || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2">
          <Input {...f('name')} />
        </Field>
        <Field label="Platform">
          <Select {...f('platform')} options={[['GOOGLE_ADS', 'Google Ads'], ['META', 'Meta'], ['INSTAGRAM', 'Instagram'], ['FACEBOOK', 'Facebook'], ['OTHER', 'Other']]} />
        </Field>
        <Field label="utm_campaign">
          <Input {...f('utmCampaign')} />
        </Field>
        <Field label="Start">
          <Input type="date" {...f('startDate')} />
        </Field>
        <Field label="End">
          <Input type="date" {...f('endDate')} />
        </Field>
        <Field label="Spend (₹)">
          <Input type="number" min={0} {...f('spend')} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={v.isActive} onChange={(e) => setV((x) => ({ ...x, isActive: e.target.checked }))} /> Active
        </label>
      </div>
    </Modal>
  );
}

/* ───────── Yatra seasons ───────── */
const SHRINES = [
  ['KEDARNATH', 'Kedarnath'],
  ['BADRINATH', 'Badrinath'],
  ['GANGOTRI', 'Gangotri'],
  ['YAMUNOTRI', 'Yamunotri'],
  ['HEMKUND_SAHIB', 'Hemkund Sahib'],
] as const;

function Seasons() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<any[]>({ queryKey: ['seasons'], queryFn: () => api.get('/catalogue/yatra-seasons') });
  const [v, setV] = useState({ year: String(new Date().getFullYear()), shrine: 'KEDARNATH', openingDate: '', closingDate: '', notes: '' });
  const save = useMutation({
    mutationFn: () => api.put('/catalogue/yatra-seasons', { ...v, year: Number(v.year), notes: v.notes || null }),
    onSuccess: () => {
      toast.success('Season dates saved');
      qc.invalidateQueries({ queryKey: ['seasons'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: toast.error,
  });
  const del = useMutation({ mutationFn: (id: string) => api.del(`/catalogue/yatra-seasons/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['seasons'] }), onError: toast.error });
  return (
    <div className="space-y-5">
      <Notice tone="info">Enter the officially announced opening and closing dates each year (temple committees announce them around Basant Panchami / Maha Shivratri). These dates are not pre-filled because they change every year.</Notice>
      {can('settings.manage') && (
        <Card title="Add / update dates">
          <div className="grid gap-3 sm:grid-cols-5">
            <Input type="number" value={v.year} onChange={(e) => setV({ ...v, year: e.target.value })} aria-label="Year" />
            <Select value={v.shrine} onChange={(e) => setV({ ...v, shrine: e.target.value })} options={SHRINES} />
            <Input type="date" value={v.openingDate} onChange={(e) => setV({ ...v, openingDate: e.target.value })} aria-label="Opening date" />
            <Input type="date" value={v.closingDate} onChange={(e) => setV({ ...v, closingDate: e.target.value })} aria-label="Closing date" />
            <button className="btn-primary" disabled={!v.openingDate || !v.closingDate || save.isPending} onClick={() => save.mutate()}>
              Save
            </button>
          </div>
        </Card>
      )}
      <Card title="Season calendar" bodyClass="p-0">
        {isLoading ? (
          <Loading />
        ) : !data?.length ? (
          <Empty title="No dates entered" />
        ) : (
          <table className="table-base">
            <thead>
              <tr>
                <th>Year</th>
                <th>Shrine</th>
                <th>Opens</th>
                <th>Closes</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.map((s) => (
                <tr key={s.id}>
                  <td>{s.year}</td>
                  <td>{humanize(s.shrine)}</td>
                  <td>{date(s.openingDate)}</td>
                  <td>{date(s.closingDate)}</td>
                  <td>
                    {can('settings.manage') && (
                      <button className="btn-ghost btn-sm !px-2 text-danger" onClick={() => del.mutate(s.id)} aria-label="Delete">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

/* ───────── Audit & webhooks ───────── */
function AuditLog() {
  const [entity, setEntity] = useState('');
  const { data, isLoading } = useQuery<any[]>({ queryKey: ['audit', entity], queryFn: () => api.get(`/settings/audit-log${entity ? `?entity=${entity}` : ''}`) });
  return (
    <Card
      title="Audit log"
      bodyClass="p-0"
      actions={
        <select className="input w-auto" value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="">All</option>
          {['Payment', 'Refund', 'Booking', 'Quotation', 'User', 'Setting', 'Integration', 'Traveller', 'Document', 'Enquiry', 'Report', 'Website'].map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
      }
    >
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Empty title="No entries" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base text-xs">
            <thead>
              <tr>
                <th>When</th>
                <th>User</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data.map((a) => (
                <tr key={a.id}>
                  <td className="whitespace-nowrap">{dateTime(a.createdAt)}</td>
                  <td>{a.user?.name ?? 'System'}</td>
                  <td className="font-semibold">{a.action}</td>
                  <td>{a.entity}</td>
                  <td className="max-w-[360px] truncate font-mono" title={JSON.stringify(a.meta)}>
                    {a.meta ? JSON.stringify(a.meta) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Webhooks() {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<any[]>({ queryKey: ['webhooks'], queryFn: () => api.get('/settings/webhooks') });
  const retry = useMutation({ mutationFn: (id: string) => api.post(`/settings/webhooks/${id}/retry`), onSuccess: () => (toast.success('Retried'), qc.invalidateQueries({ queryKey: ['webhooks'] })), onError: toast.error });
  return (
    <Card title="Webhook events" bodyClass="p-0">
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Empty title="No webhook events received yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base text-xs">
            <thead>
              <tr>
                <th>Received</th>
                <th>Provider</th>
                <th>Type</th>
                <th>Signature</th>
                <th>Status</th>
                <th>Attempts</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.map((w) => (
                <tr key={w.id}>
                  <td className="whitespace-nowrap">{dateTime(w.createdAt)}</td>
                  <td>{w.provider}</td>
                  <td>{w.type ?? '—'}</td>
                  <td>{w.signatureValid ? <CheckCircle2 className="h-4 w-4 text-success" /> : <XCircle className="h-4 w-4 text-danger" />}</td>
                  <td>
                    <StatusPill status={w.status} />
                    {w.error && <div className="max-w-[240px] truncate text-danger" title={w.error}>{w.error}</div>}
                  </td>
                  <td>{w.attempts}</td>
                  <td>
                    {w.status === 'FAILED' && (
                      <button className="btn-outline btn-sm" onClick={() => retry.mutate(w.id)}>
                        Retry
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
  );
}
