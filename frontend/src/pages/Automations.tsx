/**
 * Settings → Automations: kill switch / dry-run, built-in + custom rules, configuration,
 * human approvals, the persistent queue and the run log.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bot, CheckCircle2, Clock, Play, Power, RotateCcw, ShieldCheck, Sparkles, XCircle, Zap } from 'lucide-react';
import { api, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Chip, Empty, ErrorBox, Field, Input, Kpi, Loading, Modal, Notice, PageHeader, Pagination, Select, Tabs, Textarea, useToast } from '../components/ui';
import { ago } from '../utils/format';

/* ───────── types ───────── */
type Status = Record<string, number>;
interface RuleRef { id: string; name: string; key: string | null }
interface Overview {
  enabled: boolean;
  dryRun: boolean;
  rules: { total: number; active: number };
  queue: Status;
  runs24h: Status;
  pendingApprovals: number;
  recentFailures: Run[];
  nextDue: Job[];
}
interface Rule {
  id: string;
  key: string | null;
  name: string;
  description: string | null;
  trigger: string;
  isSystem: boolean;
  isActive: boolean;
  priority: number;
  conditions: Record<string, unknown>;
  actions: { type: string; [k: string]: unknown }[];
  delayMinutes: number;
  requireApproval: boolean;
  runs7d: Status;
  pending: number;
}
interface Run { id: string; trigger: string; entityType: string | null; entityId: string | null; status: string; summary: string; error: string | null; details: unknown; createdAt: string; scheduledActionId: string | null; rule: RuleRef | null }
interface Job { id: string; actionType: string; entityType: string; entityId: string; runAt: string; status: string; attempts: number; maxAttempts: number; lastError: string | null; cancelReason: string | null; idempotencyKey: string; rule: RuleRef | null }
interface Approval { id: string; kind: string; entityType: string; entityId: string; title: string; payload: Record<string, unknown>; status: string; note: string | null; createdAt: string; reviewedAt: string | null }
interface Paged<T> { items: T[]; total: number; page: number; pageSize: number }
interface Catalog { triggers: string[]; actions: string[]; workflows: string[] }
interface AiStatus { available: boolean; model?: string; reason?: string | null }

/* eslint-disable @typescript-eslint/no-explicit-any */
type AutoSettings = Record<string, any>;

const RUN_TONE: Record<string, string> = {
  SUCCESS: 'bg-emerald-50 text-emerald-700',
  DRY_RUN: 'bg-sky-50 text-sky-700',
  SKIPPED: 'bg-slate-100 text-slate-600',
  FAILED: 'bg-red-50 text-red-700',
  PARTIAL: 'bg-amber-50 text-amber-700',
  PENDING_APPROVAL: 'bg-saffron-50 text-saffron-700',
};
const JOB_TONE: Record<string, string> = {
  PENDING: 'bg-sky-50 text-sky-700',
  PROCESSING: 'bg-amber-50 text-amber-700',
  COMPLETED: 'bg-emerald-50 text-emerald-700',
  FAILED: 'bg-red-50 text-red-700',
  CANCELLED: 'bg-slate-100 text-slate-600',
};
const dt = (s: string) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const sum = (s: Status) => Object.values(s).reduce((a, b) => a + b, 0);

type TabKey = 'overview' | 'rules' | 'config' | 'approvals' | 'queue' | 'logs';

export default function AutomationsPage() {
  const { can } = useAuth();
  const canRead = can('automation.read') || can('automation.manage');
  const [tab, setTab] = useState<TabKey>(canRead ? 'overview' : 'approvals');
  const ov = useQuery({ queryKey: ['automation', 'overview'], queryFn: () => api.get<Overview>('/automations/overview'), enabled: canRead, refetchInterval: 30_000 });
  const tabs = useMemo(
    () =>
      [
        ...(canRead
          ? ([
              { key: 'overview', label: 'Overview' },
              { key: 'rules', label: 'Rules', count: ov.data?.rules.total },
              { key: 'config', label: 'Configuration' },
            ] as const)
          : []),
        { key: 'approvals', label: 'Approvals', count: ov.data?.pendingApprovals },
        ...(canRead
          ? ([
              { key: 'queue', label: 'Queue', count: ov.data ? (ov.data.queue.PENDING ?? 0) : undefined },
              { key: 'logs', label: 'Run log' },
            ] as const)
          : []),
      ] as { key: TabKey; label: string; count?: number }[],
    [canRead, ov.data],
  );
  return (
    <div>
      <PageHeader eyebrow="Settings" title="Automations" subtitle="Built-in follow-ups, reminders, trip messages and AI helpers – every action is logged, rate-limited and respects consent." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'overview' && <OverviewTab ov={ov.data} loading={ov.isLoading} error={ov.error} onTab={setTab} />}
      {tab === 'rules' && <RulesTab />}
      {tab === 'config' && <ConfigTab />}
      {tab === 'approvals' && <ApprovalsTab />}
      {tab === 'queue' && <QueueTab />}
      {tab === 'logs' && <LogsTab />}
    </div>
  );
}

/* ───────── Overview ───────── */
function OverviewTab({ ov, loading, error, onTab }: { ov?: Overview; loading: boolean; error: unknown; onTab: (t: TabKey) => void }) {
  const { can } = useAuth();
  const manage = can('automation.manage');
  const qc = useQueryClient();
  const toast = useToast();
  const ai = useQuery({ queryKey: ['automation', 'ai'], queryFn: () => api.get<AiStatus>('/automations/ai/status') });
  const controls = useMutation({
    mutationFn: (b: { enabled?: boolean; dryRun?: boolean }) => api.put('/automations/controls', b),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['automation'] });
      toast.success('Saved');
    },
    onError: toast.error,
  });
  const [digest, setDigest] = useState<{ text?: string; subject?: string } | null>(null);
  const digestMut = useMutation({
    mutationFn: (b: { kind: 'morning' | 'evening'; preview: boolean }) => api.post<{ text?: string; subject?: string; sent?: number; recipients?: number; preview?: boolean }>('/automations/digest/send-now', b),
    onSuccess: (r, v) => (v.preview ? setDigest(r) : toast.success(`Digest sent to ${r.sent ?? 0} of ${r.recipients ?? 0} recipient(s)`)),
    onError: toast.error,
  });
  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!ov) return null;
  return (
    <div className="space-y-4">
      {!ov.enabled && <Notice tone="danger">Automations are switched off – nothing is sent or scheduled to run until you switch them back on.</Notice>}
      {ov.enabled && ov.dryRun && <Notice tone="warn">Dry-run mode: every action is logged as “would send” and no customer receives anything.</Notice>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Active rules" value={`${ov.rules.active} / ${ov.rules.total}`} icon={<Zap className="h-5 w-5" />} />
        <Kpi label="Queued jobs" value={ov.queue.PENDING ?? 0} hint={`${ov.queue.FAILED ?? 0} failed`} icon={<Clock className="h-5 w-5" />} tone="navy" />
        <Kpi label="Runs (24h)" value={sum(ov.runs24h)} hint={`${ov.runs24h.SUCCESS ?? 0} sent · ${ov.runs24h.FAILED ?? 0} failed`} icon={<Play className="h-5 w-5" />} tone="success" />
        <Kpi label="Waiting approval" value={ov.pendingApprovals} icon={<ShieldCheck className="h-5 w-5" />} tone="saffron" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Controls">
          <div className="space-y-3">
            <Toggle label="Automations enabled" hint="Global kill switch for every rule, reminder and trip message." checked={ov.enabled} disabled={!manage || controls.isPending} onChange={(v) => controls.mutate({ enabled: v })} icon={<Power className="h-4 w-4" />} />
            <Toggle label="Dry-run mode" hint="Log what would happen without contacting anyone – use it while setting up." checked={ov.dryRun} disabled={!manage || controls.isPending} onChange={(v) => controls.mutate({ dryRun: v })} />
            <div className="flex items-start gap-2 rounded-xl border border-ink-line px-3 py-2 text-sm">
              <Sparkles className="mt-0.5 h-4 w-4 text-saffron" />
              <div>
                <div className="font-semibold">Gemini AI {ai.data?.available ? <Chip className="ml-1 bg-emerald-50 text-emerald-700">ready</Chip> : <Chip className="ml-1 bg-slate-100 text-slate-600">not set up</Chip>}</div>
                <div className="text-xs text-ink-muted">
                  {ai.data?.available ? `Model ${ai.data.model ?? ''} – lead extraction, scoring, reply copilot and draft quotes are on.` : 'Add the Gemini API key under Settings → Integrations → Automation and verify it. Without it, rule-based scoring and catalogue pricing are used.'}
                </div>
              </div>
            </div>
            {manage && (
              <div className="flex flex-wrap gap-2 pt-1">
                <button className="btn-outline btn-sm" onClick={() => digestMut.mutate({ kind: 'morning', preview: true })} disabled={digestMut.isPending}>
                  Preview morning digest
                </button>
                <button className="btn-outline btn-sm" onClick={() => digestMut.mutate({ kind: 'evening', preview: true })} disabled={digestMut.isPending}>
                  Preview evening digest
                </button>
                <button className="btn-primary btn-sm" onClick={() => confirm('Send the morning digest to the configured staff now?') && digestMut.mutate({ kind: 'morning', preview: false })} disabled={digestMut.isPending}>
                  Send digest now
                </button>
              </div>
            )}
          </div>
        </Card>
        <Card title="Next due" actions={<button className="btn-ghost btn-sm" onClick={() => onTab('queue')}>Open queue</button>}>
          {ov.nextDue.length ? (
            <ul className="divide-y divide-ink-line text-sm">
              {ov.nextDue.map((j) => (
                <li key={j.id} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0 truncate">
                    <b>{j.rule?.name ?? j.actionType}</b> <span className="text-ink-muted">· {j.entityType}</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-muted">{dt(j.runAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="Nothing queued" />
          )}
        </Card>
      </div>
      <Card title="Recent failures" actions={<button className="btn-ghost btn-sm" onClick={() => onTab('logs')}>Open run log</button>}>
        {ov.recentFailures.length ? <RunList runs={ov.recentFailures} /> : <Empty title="No failures" hint="Every recent run went through or was skipped for a valid reason." />}
      </Card>
      <Modal open={!!digest} onClose={() => setDigest(null)} title={digest?.subject ?? 'Digest preview'} size="lg">
        <pre className="whitespace-pre-wrap text-sm">{digest?.text}</pre>
      </Modal>
    </div>
  );
}

function Toggle({ label, hint, checked, onChange, disabled, icon }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; icon?: ReactNode }) {
  return (
    <label className={clsx('flex items-start justify-between gap-3', disabled && 'opacity-70')}>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          {icon}
          {label}
        </span>
        {hint && <span className="block text-xs text-ink-muted">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx('relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition', checked ? 'bg-forest' : 'bg-slate-300')}
      >
        <span className={clsx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', checked ? 'left-[22px]' : 'left-0.5')} />
      </button>
    </label>
  );
}

/* ───────── Rules ───────── */
function RulesTab() {
  const { can } = useAuth();
  const manage = can('automation.manage');
  const qc = useQueryClient();
  const toast = useToast();
  const [trigger, setTrigger] = useState('');
  const rules = useQuery({ queryKey: ['automation', 'rules', trigger], queryFn: () => api.get<Rule[]>(`/automations/rules${qs({ trigger: trigger || undefined })}`) });
  const catalog = useQuery({ queryKey: ['automation', 'catalog'], queryFn: () => api.get<Catalog>('/automations/catalog'), staleTime: 300_000 });
  const [editing, setEditing] = useState<Partial<Rule> | null>(null);
  const toggle = useMutation({
    mutationFn: (r: Rule) => api.patch(`/automations/rules/${r.id}`, { isActive: !r.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['automation'] }),
    onError: toast.error,
  });
  const groups = useMemo(() => {
    const g = new Map<string, Rule[]>();
    for (const r of rules.data ?? []) {
      const k = r.isSystem ? (r.key?.split('.')[0] ?? 'system') : 'custom';
      g.set(k, [...(g.get(k) ?? []), r]);
    }
    return [...g.entries()];
  }, [rules.data]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select className="w-64" value={trigger} onChange={(e) => setTrigger(e.target.value)} placeholder="All triggers" options={(catalog.data?.triggers ?? []).map((t) => [t, t] as const)} />
        {manage && (
          <button className="btn-primary btn-sm" onClick={() => setEditing({ name: '', trigger: 'ENQUIRY_CREATED', actions: [{ type: 'CREATE_TASK', title: 'Follow up' }], conditions: {}, delayMinutes: 0, priority: 100, isActive: true, requireApproval: false })}>
            New custom rule
          </button>
        )}
      </div>
      {rules.isLoading ? (
        <Loading />
      ) : rules.error ? (
        <ErrorBox error={rules.error} />
      ) : !groups.length ? (
        <Empty title="No rules" />
      ) : (
        groups.map(([g, list]) => (
          <Card key={g} title={<span className="capitalize">{g}</span>} bodyClass="p-0">
            <ul className="divide-y divide-ink-line">
              {list.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{r.name}</span>
                      <Chip className="bg-slate-100 text-slate-600">{r.trigger}</Chip>
                      {r.isSystem && <Chip className="bg-mint text-forest">built-in</Chip>}
                      {r.requireApproval && <Chip className="bg-saffron-50 text-saffron-700">needs approval</Chip>}
                      {r.delayMinutes > 0 && <Chip className="bg-sky-50 text-sky-700">after {fmtDelay(r.delayMinutes)}</Chip>}
                    </div>
                    {r.description && <div className="mt-0.5 text-xs text-ink-muted">{r.description}</div>}
                    <div className="mt-1 text-xs text-ink-faint">
                      7 days: {r.runs7d.SUCCESS ?? 0} sent · {r.runs7d.SKIPPED ?? 0} skipped · {r.runs7d.FAILED ?? 0} failed · {r.pending} queued
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {manage && (
                      <button className="btn-ghost btn-sm" onClick={() => setEditing(r)}>
                        Edit
                      </button>
                    )}
                    <Toggle label="" checked={r.isActive} disabled={!manage || toggle.isPending} onChange={() => toggle.mutate(r)} />
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
      {editing && <RuleEditor rule={editing} catalog={catalog.data} onClose={() => setEditing(null)} />}
    </div>
  );
}

const fmtDelay = (m: number) => (m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m}m`);

function RuleEditor({ rule, catalog, onClose }: { rule: Partial<Rule>; catalog?: Catalog; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({
    name: rule.name ?? '',
    description: rule.description ?? '',
    trigger: rule.trigger ?? 'ENQUIRY_CREATED',
    priority: rule.priority ?? 100,
    delayMinutes: rule.delayMinutes ?? 0,
    requireApproval: rule.requireApproval ?? false,
    isActive: rule.isActive ?? true,
    conditions: JSON.stringify(rule.conditions ?? {}, null, 2),
    actions: JSON.stringify(rule.actions ?? [], null, 2),
  });
  const [jsonErr, setJsonErr] = useState('');
  const save = useMutation({
    mutationFn: () => {
      let conditions: unknown, actions: unknown;
      try {
        conditions = JSON.parse(f.conditions || '{}');
        actions = JSON.parse(f.actions || '[]');
      } catch {
        throw new Error('Conditions and actions must be valid JSON');
      }
      const body = { name: f.name, description: f.description || null, trigger: f.trigger, priority: Number(f.priority), delayMinutes: Number(f.delayMinutes), requireApproval: f.requireApproval, isActive: f.isActive, conditions, actions };
      return rule.id ? api.patch(`/automations/rules/${rule.id}`, body) : api.post('/automations/rules', body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['automation'] });
      toast.success('Rule saved');
      onClose();
    },
    onError: (e) => setJsonErr((e as Error).message),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/automations/rules/${rule.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['automation'] });
      toast.success('Rule deleted');
      onClose();
    },
    onError: toast.error,
  });
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={rule.id ? `Edit rule – ${rule.name}` : 'New custom rule'}
      footer={
        <>
          {rule.id && !rule.isSystem && (
            <button className="btn-ghost btn-sm mr-auto text-danger" onClick={() => confirm('Delete this rule? Its queued jobs are cancelled.') && del.mutate()}>
              Delete
            </button>
          )}
          <button className="btn-outline btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary btn-sm" onClick={() => save.mutate()} disabled={save.isPending || f.name.length < 2}>
            Save
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2">
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Description" className="sm:col-span-2">
          <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
        <Field label="Trigger" hint={rule.isSystem ? 'A built-in rule keeps its trigger.' : undefined}>
          <Select value={f.trigger} disabled={rule.isSystem} onChange={(e) => setF({ ...f, trigger: e.target.value })} options={(catalog?.triggers ?? [f.trigger]).map((t) => [t, t] as const)} />
        </Field>
        <Field label="Delay (minutes)" hint="0 = run straight away (quiet hours still apply).">
          <Input type="number" min={0} value={f.delayMinutes} onChange={(e) => setF({ ...f, delayMinutes: Number(e.target.value) })} />
        </Field>
        <Field label="Priority" hint="Lower runs first.">
          <Input type="number" min={0} max={1000} value={f.priority} onChange={(e) => setF({ ...f, priority: Number(e.target.value) })} />
        </Field>
        <div className="space-y-2 pt-5">
          <Toggle label="Active" checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} />
          <Toggle label="Require approval" hint="Only for rules that issue a GST invoice. Messages, supplier requests and tasks always run directly – no approval." checked={f.requireApproval} onChange={(v) => setF({ ...f, requireApproval: v })} />
        </div>
        <Field label="Conditions (JSON)" hint='e.g. {"all":[{"fact":"enquiry.source","op":"in","value":["WHATSAPP"]}]}' className="sm:col-span-2">
          <Textarea rows={6} className="font-mono text-xs" value={f.conditions} onChange={(e) => setF({ ...f, conditions: e.target.value })} />
        </Field>
        <Field label="Actions (JSON array)" hint={catalog ? `Actions: ${catalog.actions.join(', ')} · workflows: ${catalog.workflows.join(', ')}` : undefined} className="sm:col-span-2">
          <Textarea rows={7} className="font-mono text-xs" value={f.actions} onChange={(e) => setF({ ...f, actions: e.target.value })} />
        </Field>
      </div>
      {jsonErr && <div className="mt-3"><ErrorBox error={new Error(jsonErr)} /></div>}
    </Modal>
  );
}

function LeadReportActions({ manage }: { manage: boolean }) {
  const toast = useToast();
  const [preview, setPreview] = useState<{ subject?: string; text?: string; to?: string[] } | null>(null);
  const run = useMutation({
    mutationFn: (p: boolean) => api.post<{ subject?: string; text?: string; to?: string[]; sent?: number; recipients?: number; results?: { to: string; sent: boolean; reason?: string }[] }>('/automations/lead-report/send-now', { preview: p }),
    onSuccess: (r, p) => {
      if (p) return setPreview(r);
      if (!r.recipients) toast.error('No owner email to send to – add one above or give an admin an email');
      else if (r.sent === r.recipients) toast.success(`Lead report emailed to ${r.sent} recipient(s)`);
      else toast.error(`Sent ${r.sent}/${r.recipients}: ${(r.results ?? []).filter((x) => !x.sent).map((x) => `${x.to} – ${x.reason}`).join('; ')}`);
    },
    onError: toast.error,
  });
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button className="btn-outline btn-sm" onClick={() => run.mutate(true)} disabled={run.isPending}>
          Preview today’s report
        </button>
        {manage && (
          <button className="btn-primary btn-sm" onClick={() => run.mutate(false)} disabled={run.isPending}>
            Send now
          </button>
        )}
      </div>
      <span className="block text-xs text-ink-faint">Save settings first – Send now uses the saved emails.</span>
      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.subject ?? 'Lead report'} size="lg">
        <div className="mb-2 text-xs text-ink-muted">To: {preview?.to?.length ? preview.to.join(', ') : 'nobody – add an owner email'}</div>
        <pre className="whitespace-pre-wrap text-sm">{preview?.text}</pre>
      </Modal>
    </>
  );
}

function MonthlyReportActions({ manage }: { manage: boolean }) {
  const toast = useToast();
  const [preview, setPreview] = useState<{ subject?: string; text?: string; to?: string[] } | null>(null);
  const run = useMutation({
    mutationFn: (p: boolean) => api.post<{ subject?: string; text?: string; to?: string[]; sent?: number; recipients?: number; results?: { to: string; sent: boolean; reason?: string }[] }>('/automations/monthly-report/send-now', { preview: p }),
    onSuccess: (r, p) => {
      if (p) return setPreview(r);
      if (!r.recipients) toast.error('No recipient email configured');
      else if (r.sent === r.recipients) toast.success(`Monthly report emailed to ${r.sent} recipient(s)`);
      else toast.error(`Sent ${r.sent}/${r.recipients}: ${(r.results ?? []).filter((x) => !x.sent).map((x) => `${x.to} – ${x.reason}`).join('; ')}`);
    },
    onError: toast.error,
  });
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button className="btn-outline btn-sm" onClick={() => run.mutate(true)} disabled={run.isPending}>
          Preview last month’s report
        </button>
        {manage && (
          <button className="btn-primary btn-sm" onClick={() => run.mutate(false)} disabled={run.isPending}>
            Send now
          </button>
        )}
      </div>
      <span className="block text-xs text-ink-faint">Save settings first – Send now uses the saved emails.</span>
      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.subject ?? 'Monthly full CRM report'} size="lg">
        <div className="mb-2 text-xs text-ink-muted">To: {preview?.to?.length ? preview.to.join(', ') : 'info@travelbitholidays.co.in'}</div>
        <pre className="whitespace-pre-wrap text-sm">{preview?.text}</pre>
      </Modal>
    </>
  );
}

/* ───────── Configuration ───────── */
function ConfigTab() {
  const { can } = useAuth();
  const manage = can('automation.manage');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['automation', 'settings'], queryFn: () => api.get<AutoSettings>('/automations/settings') });
  const users = useQuery({ queryKey: ['users', 'brief'], queryFn: () => api.get<{ id: string; name: string; isActive?: boolean }[]>('/settings/users'), enabled: can('user.manage'), retry: false });
  const [s, setS] = useState<AutoSettings | null>(null);
  useEffect(() => {
    if (q.data) setS(structuredClone(q.data));
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body: AutoSettings) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { enabled, dryRun, ...rest } = body;
      return api.put<AutoSettings>('/automations/settings', rest);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['automation'] });
      toast.success('Automation settings saved');
    },
    onError: toast.error,
  });
  if (q.isLoading || !s) return q.error ? <ErrorBox error={q.error} /> : <Loading />;
  const set = (group: string, key: string, value: unknown) => setS({ ...s, [group]: { ...s[group], [key]: value } });
  const num = (group: string, key: string) => ({ type: 'number', value: s[group]?.[key] ?? '', disabled: !manage, onChange: (e: { target: { value: string } }) => set(group, key, e.target.value === '' ? 0 : Number(e.target.value)) });
  const txt = (group: string, key: string) => ({ value: s[group]?.[key] ?? '', disabled: !manage, onChange: (e: { target: { value: string } }) => set(group, key, e.target.value) });
  const tog = (group: string, key: string, label: string, hint?: string) => <Toggle label={label} hint={hint} checked={!!s[group]?.[key]} disabled={!manage} onChange={(v) => set(group, key, v)} />;
  const list = (group: string, key: string) => ({
    value: (s[group]?.[key] ?? []).join(', '),
    disabled: !manage,
    onChange: (e: { target: { value: string } }) =>
      set(
        group,
        key,
        e.target.value
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => (/^\d+$/.test(x) ? Number(x) : x)),
      ),
  });
  const chans = (group: string, key: string, options: string[]) => (
    <div className="flex flex-wrap gap-2">
      {options.map((c) => {
        const on = (s[group]?.[key] ?? []).includes(c);
        return (
          <button key={c} type="button" disabled={!manage} className={clsx('rounded-full px-3 py-1 text-xs font-semibold', on ? 'bg-forest text-white' : 'bg-slate-100 text-ink-body')} onClick={() => set(group, key, on ? s[group][key].filter((x: string) => x !== c) : [...(s[group][key] ?? []), c])}>
            {c}
          </button>
        );
      })}
    </div>
  );
  const userList = (users.data ?? []).filter((u) => u.isActive !== false);
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return (
    <div className="space-y-4">
      {!manage && <Notice>You can view these settings; changing them needs the automation.manage permission.</Notice>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Office hours (IST)">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Opens">
              <Input type="time" {...txt('officeHours', 'start')} />
            </Field>
            <Field label="Closes">
              <Input type="time" {...txt('officeHours', 'end')} />
            </Field>
            <div className="sm:col-span-2">
              <span className="label">Working days</span>
              <div className="flex flex-wrap gap-1.5">
                {DAYS.map((d, i) => {
                  const on = (s.officeHours.days as number[]).includes(i);
                  return (
                    <button key={d} type="button" disabled={!manage} className={clsx('rounded-full px-3 py-1 text-xs font-semibold', on ? 'bg-forest text-white' : 'bg-slate-100')} onClick={() => set('officeHours', 'days', on ? s.officeHours.days.filter((x: number) => x !== i) : [...s.officeHours.days, i].sort())}>
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
            <Field label="Holidays" hint="Dates YYYY-MM-DD, comma separated – the off-hours reply is used all day." className="sm:col-span-2">
              <Input {...list('officeHours', 'holidays')} />
            </Field>
          </div>
        </Card>
        <Card title="Quiet hours & limits">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">{tog('quietHours', 'enabled', 'Quiet hours', 'Non-urgent messages wait until the morning.')}</div>
            <Field label="From">
              <Input type="time" {...txt('quietHours', 'start')} />
            </Field>
            <Field label="Until">
              <Input type="time" {...txt('quietHours', 'end')} />
            </Field>
            <Field label="Max messages per customer per day">
              <Input min={1} {...num('rateLimits', 'maxOutboundPerCustomerPerDay')} />
            </Field>
            <Field label="Max WhatsApp sends per hour">
              <Input min={1} {...num('rateLimits', 'maxGlobalWhatsAppPerHour')} />
            </Field>
          </div>
        </Card>
        <Card title="New enquiries">
          <div className="space-y-3">
            {tog('welcome', 'enabled', 'Welcome message', 'Sent on the channel the lead came from.')}
            {chans('welcome', 'channels', ['WHATSAPP', 'EMAIL', 'INSTAGRAM', 'MESSENGER'])}
            <Field label="Language (if the customer's is not known)">
              <Select value={s.welcome.language} disabled={!manage} onChange={(e) => set('welcome', 'language', e.target.value)} options={[['hinglish', 'Hinglish'], ['english', 'English']]} />
            </Field>
            {tog('offHours', 'enabled', 'Off-hours reply', 'Thanks the customer and asks for the trip details. It never says the office is closed.')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Quote follow-up days">
                <Input {...list('drip', 'quoteFollowUpDays')} />
              </Field>
              <Field label="Lost lead follow-up after (days)" hint="0 = off. Default 7 (1 week).">
                <Input min={0} max={365} {...num('drip', 'lostFollowUpDays')} />
              </Field>
              <Field label="Archive cold lead after (days)">
                <Input min={1} {...num('drip', 'coldLeadArchiveDays')} />
              </Field>
              <Field label="Escalate untouched after (h)">
                <Input min={1} {...num('drip', 'untouchedEscalateHours')} />
              </Field>
            </div>
            <Field label="Remind consultant before quote expiry (hours)">
              <Input min={1} type="number" value={s.quoteExpiryReminderHours} disabled={!manage} onChange={(e) => setS({ ...s, quoteExpiryReminderHours: Number(e.target.value) })} />
            </Field>
          </div>
        </Card>
        <Card title="Trips">
          <div className="space-y-3">
            {tog('preTrip', 'enabled', 'Pre-trip messages')}
            <div className="grid gap-2 sm:grid-cols-3">
              {tog('preTrip', 't7', 'T-7 packing list')}
              {tog('preTrip', 't3', 'T-3 vouchers')}
              {tog('preTrip', 't1', 'T-1 driver details')}
            </div>
            <Field label="Mid-trip check-in on day">
              <Input min={1} {...num('preTrip', 'midTripDay')} />
            </Field>
          </div>
        </Card>
        <Card title="Payments">
          <div className="space-y-3">
            <Field label="Balance reminders (days before due)">
              <Input {...list('payments', 'reminderDaysBefore')} />
            </Field>
            {tog('payments', 'autoReceipt', 'Send receipt automatically')}
            {tog('payments', 'autoInvoiceOnFullPayment', 'Issue GST invoice on full payment', 'Off: an accountant approves each invoice first.')}
            {tog('payments', 'autoRefundNotification', 'Notify customer when a refund is processed')}
            <Field label="Supplier payable alert (days before due)">
              <Input min={0} {...num('payments', 'payableAlertDaysBefore')} />
            </Field>
          </div>
        </Card>
        <Card title="Reviews & referrals">
          <div className="space-y-3">
            <Field label="Google review link" hint="Happy (4–5★) reviewers are invited to post here.">
              <Input type="url" placeholder="https://g.page/r/…" {...txt('reviews', 'googleReviewUrl')} />
            </Field>
            <Field label="TripAdvisor link">
              <Input type="url" {...txt('reviews', 'tripAdvisorUrl')} />
            </Field>
            {tog('reviews', 'referralEnabled', 'Referral offer after a good review')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Send after (days)">
                <Input min={0} {...num('reviews', 'referralDelayDays')} />
              </Field>
              <Field label="Code prefix">
                <Input {...txt('reviews', 'referralCodePrefix')} />
              </Field>
            </div>
            <Field label="Offer text" hint="e.g. ₹1,000 off for you and your friend">
              <Input {...txt('reviews', 'referralOfferText')} />
            </Field>
          </div>
        </Card>
        <Card title="Wishes & seasonal">
          <div className="space-y-3">
            <p className="text-xs text-ink-muted">Only customers who opted in to marketing receive these.</p>
            {tog('wishes', 'birthdayEnabled', 'Birthday wishes')}
            {tog('wishes', 'anniversaryEnabled', 'Anniversary wishes')}
            {tog('wishes', 'yatraLaunchEnabled', 'Yatra opening announcements')}
            <Field label="Announce days before opening">
              <Input min={1} {...num('wishes', 'yatraNoticeDays')} />
            </Field>
            <YatraOpenings value={s.wishes.yatraOpenings ?? []} disabled={!manage} onChange={(v) => set('wishes', 'yatraOpenings', v)} />
          </div>
        </Card>
        <Card title="Staff digest">
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>{tog('digest', 'morningEnabled', 'Morning digest')}</div>
              <Field label="At">
                <Input type="time" {...txt('digest', 'morningTime')} />
              </Field>
              <div>{tog('digest', 'eveningEnabled', 'Evening digest')}</div>
              <Field label="At">
                <Input type="time" {...txt('digest', 'eveningTime')} />
              </Field>
            </div>
            {chans('digest', 'channels', ['EMAIL', 'WHATSAPP'])}
            <div>
              <span className="label">Recipients</span>
              <span className="mb-1 block text-xs text-ink-faint">None selected = all admins.</span>
              <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                {userList.map((u) => {
                  const on = (s.digest.recipients as string[]).includes(u.id);
                  return (
                    <button key={u.id} type="button" disabled={!manage} className={clsx('rounded-full px-3 py-1 text-xs font-semibold', on ? 'bg-forest text-white' : 'bg-slate-100')} onClick={() => set('digest', 'recipients', on ? s.digest.recipients.filter((x: string) => x !== u.id) : [...s.digest.recipients, u.id])}>
                      {u.name}
                    </button>
                  );
                })}
                {!userList.length && <span className="text-xs text-ink-muted">{s.digest.recipients.length ? `${s.digest.recipients.length} selected` : 'All admins'} – choosing people needs the user.manage permission.</span>}
              </div>
            </div>
          </div>
        </Card>
        <Card title="Owner lead report (email)">
          <div className="space-y-3">
            {tog('leadReport', 'enabled', 'Email today’s leads to the owner every day', 'How many leads came, from which source, and the status of each – sent directly, no approval. Runs even when automations are paused.')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Send at">
                <Input type="time" {...txt('leadReport', 'time')} />
              </Field>
              <Field label="Owner emails" hint="Comma separated. Empty = every admin’s email.">
                <Input placeholder="owner@example.com" {...list('leadReport', 'emails')} />
              </Field>
            </div>
            <LeadReportActions manage={manage} />
          </div>
        </Card>
        <Card title="Monthly full CRM report (email)">
          <div className="space-y-3">
            {tog('monthlyReport', 'enabled', 'Email full monthly report on the 1st of every month', 'Covers the entire previous calendar month: leads, consultants/staff performance, bookings, revenue, margin, collections, outstanding balances, destinations, lost reasons & repeat customers. Runs even when automations are paused.')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Send at (on 1st of month, IST)">
                <Input type="time" {...txt('monthlyReport', 'time')} />
              </Field>
              <Field label="Recipient emails" hint="Comma separated. Defaults to info@travelbitholidays.co.in.">
                <Input placeholder="info@travelbitholidays.co.in" {...list('monthlyReport', 'emails')} />
              </Field>
            </div>
            <MonthlyReportActions manage={manage} />
          </div>
        </Card>
        <Card title="Auto-reply to customer messages">
          <div className="space-y-3">
            {tog('autoReply', 'enabled', 'Reply to every customer message automatically', 'About a minute after a customer writes, on the same channel – no approval. Skipped when a consultant or the welcome message already replied.')}
            {tog('messenger', 'autoSend', 'Send automatic messages on Facebook Messenger', 'On by default so Messenger replies match WhatsApp, Instagram and email in the customer’s language.')}
            {tog('autoReply', 'useAi', 'Write the reply with AI (Gemini)', 'Needs the Gemini key and “Reply suggestions” below. Without AI a short acknowledgement is sent.')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Max auto-replies per chat per day">
                <Input min={1} max={50} {...num('autoReply', 'maxPerConversationPerDay')} />
              </Field>
            </div>
            <Field label="Acknowledgement text (used without AI)" hint="Empty = thanks the customer and asks for the missing trip details.">
              <Textarea rows={2} {...txt('autoReply', 'fallbackText')} />
            </Field>
          </div>
        </Card>
        <Card title={<span className="flex items-center gap-1.5"><Bot className="h-4 w-4" /> AI (Gemini)</span>}>
          <div className="space-y-3">
            {tog('ai', 'autoExtract', 'Read requirements from new enquiries')}
            {tog('ai', 'autoScore', 'Score leads HOT / WARM / COLD')}
            {tog('ai', 'copilotEnabled', 'Reply suggestions in the Inbox')}
            {tog('ai', 'attachmentParseEnabled', 'Read payment screenshots & ID proofs', 'Always waits for a person to confirm.')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Reply language (if the customer's is not known)">
                <Select value={s.ai.defaultLanguage} disabled={!manage} onChange={(e) => set('ai', 'defaultLanguage', e.target.value)} options={[['hinglish', 'Hinglish'], ['english', 'English']]} />
              </Field>
              <Field label="Model">
                <Input {...txt('ai', 'model')} />
              </Field>
            </div>
          </div>
        </Card>
      </div>
      {manage && (
        <div className="sticky bottom-3 flex justify-end pr-16">
          <button className="btn-primary shadow-lift" onClick={() => save.mutate(s)} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save configuration'}
          </button>
        </div>
      )}
    </div>
  );
}

function YatraOpenings({ value, onChange, disabled }: { value: { shrine: string; openingDate: string }[]; onChange: (v: { shrine: string; openingDate: string }[]) => void; disabled?: boolean }) {
  return (
    <div>
      <span className="label">Shrine openings</span>
      <div className="space-y-2">
        {value.map((y, i) => (
          <div key={i} className="flex gap-2">
            <Input value={y.shrine} disabled={disabled} placeholder="Kedarnath" onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, shrine: e.target.value } : x)))} />
            <Input type="date" value={y.openingDate} disabled={disabled} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, openingDate: e.target.value } : x)))} />
            {!disabled && (
              <button type="button" className="btn-ghost btn-sm" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove">
                <XCircle className="h-4 w-4" />
              </button>
            )}
          </div>
        ))}
        {!disabled && (
          <button type="button" className="btn-outline btn-sm" onClick={() => onChange([...value, { shrine: '', openingDate: '' }])}>
            Add opening
          </button>
        )}
      </div>
    </div>
  );
}

/* ───────── Approvals ───────── */
const EDIT_FIELDS: Record<string, { key: string; label: string; type?: string }[]> = {
  PAYMENT_SUGGESTION: [
    { key: 'bookingId', label: 'Booking id' },
    { key: 'amount', label: 'Amount (₹)', type: 'number' },
    { key: 'reference', label: 'UTR / reference' },
    { key: 'mode', label: 'Mode (UPI, BANK_TRANSFER, CARD, CASH…)' },
    { key: 'paidAt', label: 'Paid on', type: 'date' },
  ],
  TRAVELLER_ID_SUGGESTION: [
    { key: 'name', label: 'Name' },
    { key: 'age', label: 'Age', type: 'number' },
    { key: 'gender', label: 'Gender' },
    { key: 'idType', label: 'ID type' },
    { key: 'idLast4', label: 'Last 4 of ID' },
  ],
};
const SOURCE_KEYS: Record<string, string> = { paidAt: 'paidOn' };

export function ApprovalsTab({ entityId }: { entityId?: string } = {}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const q = useQuery({ queryKey: ['automation', 'approvals', status, entityId], queryFn: () => api.get<Approval[]>(`/automations/approvals${qs({ status, entityId })}`) });
  const [open, setOpen] = useState<Approval | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: ({ id, verb }: { id: string; verb: 'approve' | 'reject' }) => {
      const e: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(edits)) if (v !== '') e[k] = v;
      return api.post<{ summary?: string }>(`/automations/approvals/${id}/${verb}`, { note: note || undefined, edits: Object.keys(e).length ? e : undefined });
    },
    onSuccess: (r, v) => {
      qc.invalidateQueries({ queryKey: ['automation'] });
      qc.invalidateQueries({ queryKey: ['booking'] });
      toast.success(r?.summary || (v.verb === 'approve' ? 'Approved' : 'Rejected'));
      setOpen(null);
    },
    onError: toast.error,
  });
  const openItem = (a: Approval) => {
    setOpen(a);
    setNote('');
    setEdits(Object.fromEntries((EDIT_FIELDS[a.kind] ?? []).map((f) => [f.key, a.payload[SOURCE_KEYS[f.key] ?? f.key] == null ? '' : String(a.payload[SOURCE_KEYS[f.key] ?? f.key]).slice(0, f.type === 'date' ? 10 : 200)])));
  };
  return (
    <div className="space-y-3">
      <div className="flex gap-1.5">
        {(['PENDING', 'APPROVED', 'REJECTED'] as const).map((st) => (
          <button key={st} className={clsx('rounded-full px-3 py-1 text-xs font-semibold', status === st ? 'bg-navy text-white' : 'bg-slate-100')} onClick={() => setStatus(st)}>
            {st.toLowerCase()}
          </button>
        ))}
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !q.data?.length ? (
        <Empty title={status === 'PENDING' ? 'Nothing waiting for approval' : 'No items'} hint="AI-read payment screenshots, ID proofs, invoices and gated messages appear here." />
      ) : (
        <Card bodyClass="p-0">
          <ul className="divide-y divide-ink-line">
            {q.data.map((a) => (
              <li key={a.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip className="bg-saffron-50 text-saffron-700">{a.kind.replace(/_/g, ' ').toLowerCase()}</Chip>
                    <span className="font-semibold">{a.title}</span>
                  </div>
                  <div className="text-xs text-ink-muted">
                    {a.entityType} · {ago(a.createdAt)}
                    {a.note && ` · “${a.note}”`}
                  </div>
                </div>
                {a.status === 'PENDING' && (
                  <button className="btn-outline btn-sm" onClick={() => openItem(a)}>
                    Review
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Modal
        open={!!open}
        onClose={() => setOpen(null)}
        title={open?.title ?? ''}
        footer={
          open && (
            <>
              <button className="btn-outline btn-sm text-danger" disabled={decide.isPending} onClick={() => decide.mutate({ id: open.id, verb: 'reject' })}>
                <XCircle className="h-4 w-4" /> Reject
              </button>
              <button className="btn-primary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: open.id, verb: 'approve' })}>
                <CheckCircle2 className="h-4 w-4" /> Approve
              </button>
            </>
          )
        }
      >
        {open && (
          <div className="space-y-3">
            {(open.kind === 'PAYMENT_SUGGESTION' || open.kind === 'TRAVELLER_ID_SUGGESTION') && <Notice tone="warn">Read by AI – check every value against the original attachment before approving.</Notice>}
            {(EDIT_FIELDS[open.kind] ?? []).length > 0 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {EDIT_FIELDS[open.kind].map((f) => (
                  <Field key={f.key} label={f.label}>
                    <Input type={f.type ?? 'text'} value={edits[f.key] ?? ''} onChange={(e) => setEdits({ ...edits, [f.key]: e.target.value })} />
                  </Field>
                ))}
              </div>
            ) : (
              <PayloadView payload={open.payload} />
            )}
            <Field label="Note (optional)">
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}

function PayloadView({ payload }: { payload: Record<string, unknown> }) {
  const rows = Object.entries(payload).filter(([k, v]) => !['ctx', 'sourceKey', 'ruleId', 'scheduledKey'].includes(k) && v != null && typeof v !== 'object');
  const preview = (payload.ctx as { facts?: { preview?: string } } | undefined)?.facts?.preview;
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="font-semibold text-ink-muted">{k}</dt>
          <dd className="break-words">{String(v)}</dd>
        </div>
      ))}
      {preview && <dd className="whitespace-pre-wrap rounded-lg bg-slate-50 p-2 sm:col-span-2">{preview}</dd>}
      {!rows.length && !preview && <dd className="text-ink-muted">Approving runs the waiting automation once.</dd>}
    </dl>
  );
}

/* ───────── Queue ───────── */
function QueueTab() {
  const { can } = useAuth();
  const manage = can('automation.manage');
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['automation', 'queue', status, page], queryFn: () => api.get<Paged<Job>>(`/automations/scheduled${qs({ status: status || undefined, page, pageSize: 25 })}`) });
  const act = useMutation({
    mutationFn: ({ id, verb }: { id: string; verb: 'cancel' | 'run-now' }) => api.post<{ run?: Run }>(`/automations/scheduled/${id}/${verb}`, {}),
    onSuccess: (r, v) => {
      qc.invalidateQueries({ queryKey: ['automation'] });
      toast.success(v.verb === 'cancel' ? 'Job cancelled' : r?.run ? `Ran: ${r.run.summary}` : 'Job ran');
    },
    onError: toast.error,
  });
  return (
    <div className="space-y-3">
      <Select
        className="w-56"
        value={status}
        onChange={(e) => {
          setStatus(e.target.value);
          setPage(1);
        }}
        placeholder="Open (pending / running / failed)"
        options={['PENDING', 'PROCESSING', 'FAILED', 'COMPLETED', 'CANCELLED'].map((x) => [x, x] as const)}
      />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !q.data?.items.length ? (
        <Empty title="Queue is empty" />
      ) : (
        <Card bodyClass="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-ink-muted">
                <tr>
                  <th className="px-3 py-2">Job</th>
                  <th className="px-3 py-2">Record</th>
                  <th className="px-3 py-2">Due</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-line">
                {q.data.items.map((j) => (
                  <tr key={j.id}>
                    <td className="px-3 py-2">
                      <div className="font-semibold">{j.rule?.name ?? j.actionType}</div>
                      <div className="max-w-xs truncate text-xs text-ink-faint" title={j.idempotencyKey}>{j.idempotencyKey}</div>
                    </td>
                    <td className="px-3 py-2 text-xs">{j.entityType}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs">{dt(j.runAt)}</td>
                    <td className="px-3 py-2">
                      <Chip className={JOB_TONE[j.status]}>{j.status}</Chip>
                      {j.attempts > 0 && <span className="ml-1 text-xs text-ink-faint">{j.attempts}/{j.maxAttempts}</span>}
                      {(j.lastError || j.cancelReason) && <div className="max-w-xs truncate text-xs text-ink-muted" title={j.lastError ?? j.cancelReason ?? ''}>{j.lastError ?? j.cancelReason}</div>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {manage && (j.status === 'PENDING' || j.status === 'FAILED') && (
                        <>
                          <button className="btn-ghost btn-sm" disabled={act.isPending} onClick={() => act.mutate({ id: j.id, verb: 'run-now' })}>
                            Run now
                          </button>
                          <button className="btn-ghost btn-sm text-danger" disabled={act.isPending} onClick={() => act.mutate({ id: j.id, verb: 'cancel' })}>
                            Cancel
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} />
        </Card>
      )}
    </div>
  );
}

/* ───────── Run log ───────── */
function LogsTab() {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['automation', 'runs', status, search, page], queryFn: () => api.get<Paged<Run>>(`/automations/runs${qs({ status: status || undefined, q: search || undefined, page, pageSize: 25 })}`) });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Select
          className="w-48"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          placeholder="All statuses"
          options={Object.keys(RUN_TONE).map((x) => [x, x] as const)}
        />
        <Input
          className="w-64"
          placeholder="Search summary…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !q.data?.items.length ? (
        <Empty title="No runs yet" />
      ) : (
        <Card bodyClass="p-0">
          <RunList runs={q.data.items} />
          <Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} />
        </Card>
      )}
    </div>
  );
}

export function RunList({ runs }: { runs: Run[] }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const retry = useMutation({
    mutationFn: (id: string) => api.post(`/automations/runs/${id}/retry`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['automation'] });
      toast.success('Queued again');
    },
    onError: toast.error,
  });
  return (
    <ul className="divide-y divide-ink-line">
      {runs.map((r) => (
        <li key={r.id} className="px-4 py-2.5 text-sm">
          <div className="flex items-start gap-2">
            <Chip className={clsx('shrink-0', RUN_TONE[r.status])}>{r.status.replace('_', ' ')}</Chip>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(open === r.id ? null : r.id)}>
              <div className="truncate">{r.summary}</div>
              <div className="text-xs text-ink-faint">
                {r.rule?.name ?? r.trigger} · {r.entityType ?? '—'} · {dt(r.createdAt)}
              </div>
            </button>
            {can('automation.manage') && r.status === 'FAILED' && r.scheduledActionId && (
              <button className="btn-ghost btn-sm shrink-0" onClick={() => retry.mutate(r.id)} disabled={retry.isPending}>
                <RotateCcw className="h-3.5 w-3.5" /> Retry
              </button>
            )}
          </div>
          {open === r.id && (
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-50 p-2 text-xs">
              {r.error ? `Error: ${r.error}\n\n` : ''}
              {JSON.stringify(r.details ?? {}, null, 2)}
            </pre>
          )}
        </li>
      ))}
    </ul>
  );
}
