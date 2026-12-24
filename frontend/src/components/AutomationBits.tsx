/** Small automation widgets reused on enquiry / booking pages. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Flame, Snowflake, Sparkles, Sun, Workflow } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Chip, useToast } from './ui';
import { ago, humanize } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type LeadTier = 'HOT' | 'WARM' | 'COLD';
const TIER: Record<LeadTier, { cls: string; icon: typeof Flame }> = {
  HOT: { cls: 'bg-red-50 text-red-700', icon: Flame },
  WARM: { cls: 'bg-amber-50 text-amber-700', icon: Sun },
  COLD: { cls: 'bg-sky-50 text-sky-700', icon: Snowflake },
};

export function LeadTierBadge({ tier, score, reason, className }: { tier?: LeadTier | null; score?: number | null; reason?: string | null; className?: string }) {
  if (!tier) return null;
  const t = TIER[tier];
  const Icon = t.icon;
  return (
    <span className={clsx('chip inline-flex items-center gap-1', t.cls, className)} title={reason ?? undefined}>
      <Icon className="h-3 w-3" />
      {tier}
      {score != null && <span className="opacity-70">{score}</span>}
    </span>
  );
}

export function useAiStatus() {
  return useQuery<{ available: boolean; reason: string | null; model?: string; features?: Record<string, unknown> }>({ queryKey: ['automation', 'ai'], queryFn: () => api.get('/automations/ai/status'), staleTime: 300_000 });
}

/** Lead score + what AI read from the customer's messages, with a "re-analyse" button. */
export function EnquiryAiCard({ e, queryKey }: { e: any; queryKey: unknown[] }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const ai = useAiStatus();
  const run = useMutation({
    mutationFn: () => api.post<any>(`/enquiries/${e.id}/ai-analyze`, { extract: true, score: true, apply: true }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ['enquiry-automations', e.id] });
      const parts = [r.applied?.length ? `Filled ${r.applied.join(', ')}` : null, r.score ? `Lead ${r.score.score}/100 (${r.score.tier}, ${r.score.via === 'ai' ? 'AI' : 'rules'})` : null].filter(Boolean);
      toast.success(parts.join(' · ') || 'Nothing new found');
      if (r.ai && !r.ai.ok && r.ai.reason) toast.info(`AI: ${r.ai.reason}`);
    },
    onError: toast.error,
  });
  const x = (e.aiExtractedJson ?? null) as Record<string, any> | null;
  const facts = x
    ? (
        [
          ['Summary', x.summary],
          ['Destination', x.destination],
          ['Travel', [x.travelDateText ?? x.travelMonth, x.durationNights && `${x.durationNights} nights`].filter(Boolean).join(' · ')],
          ['From', x.departureCity],
          ['Pax', [x.adults && `${x.adults} adults`, x.children && `${x.children} children`, x.seniors && `${x.seniors} seniors`].filter(Boolean).join(', ')],
          ['Budget', x.budget ? `₹${Number(x.budget).toLocaleString('en-IN')}` : null],
          ['Hotel', x.hotelCategory],
          ['Intent', x.intent],
          ['Urgency', x.urgency],
        ] as [string, unknown][]
      ).filter(([, v]) => v)
    : [];
  return (
    <Card
      title={
        <span className="flex items-center gap-1.5">
          <Sparkles className="h-4 w-4 text-saffron" /> Lead insight
        </span>
      }
      actions={
        can('enquiry.update') && (
          <button className="text-xs font-semibold text-forest hover:underline disabled:opacity-50 dark:text-mint" disabled={run.isPending} onClick={() => run.mutate()}>
            {run.isPending ? 'Analysing…' : ai.data?.available ? 'Analyse with AI' : 'Re-score'}
          </button>
        )
      }
    >
      <div className="space-y-2 text-sm">
        {e.leadTier ? (
          <div className="flex items-center gap-2">
            <LeadTierBadge tier={e.leadTier} score={e.leadScore} />
            <span className="text-xs text-ink-muted">{e.leadScoreReason}</span>
          </div>
        ) : (
          <div className="text-xs text-ink-muted">Not scored yet.</div>
        )}
        {facts.length > 0 && (
          <dl className="grid grid-cols-[90px_1fr] gap-x-2 gap-y-1 text-xs">
            {facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="font-semibold text-ink-muted">{k}</dt>
                <dd>{String(v)}</dd>
              </div>
            ))}
          </dl>
        )}
        {e.aiExtractedAt && <div className="text-[11px] text-ink-faint">Read by AI {ago(e.aiExtractedAt)} – check before quoting.</div>}
        {!ai.data?.available && <div className="text-[11px] text-ink-faint">Gemini not set up – scoring uses the CRM's rules only.</div>}
      </div>
    </Card>
  );
}

/** What is scheduled for a record (drips, reminders, trip messages) and what already ran. */
export function AutomationStrip({ url, queryKey, title = 'Automations' }: { url: string; queryKey: unknown[]; title?: string }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery<{ pending: any[]; runs: any[]; approvals?: any[] }>({ queryKey, queryFn: () => api.get(url), refetchInterval: 60_000 });
  const cancel = useMutation({
    mutationFn: (id: string) => api.post(`/automations/scheduled/${id}/cancel`, { reason: 'Cancelled from the record page' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey });
      toast.success('Stopped');
    },
    onError: toast.error,
  });
  if (q.isLoading || q.error || !q.data) return null;
  const { pending, runs, approvals = [] } = q.data;
  if (!pending.length && !runs.length && !approvals.length) return null;
  return (
    <Card
      title={
        <span className="flex items-center gap-1.5">
          <Workflow className="h-4 w-4" /> {title}
        </span>
      }
      actions={(can('automation.read') || can('automation.manage')) && <Link to="/automations" className="text-xs font-semibold text-forest hover:underline dark:text-mint">All</Link>}
    >
      <div className="space-y-2 text-xs">
        {pending.map((p) => (
          <div key={p.id} className="flex items-center gap-2">
            <Chip className="bg-sky-50 text-sky-700">{p.status === 'PROCESSING' ? 'running' : 'scheduled'}</Chip>
            <span className="min-w-0 flex-1 truncate">{p.rule?.name ?? humanize(p.actionType)}</span>
            <span className="shrink-0 text-ink-faint">{new Date(p.runAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
            {can('automation.manage') && p.status === 'PENDING' && (
              <button className="shrink-0 font-semibold text-danger hover:underline" disabled={cancel.isPending} onClick={() => cancel.mutate(p.id)}>
                Stop
              </button>
            )}
          </div>
        ))}
        {approvals.map((a) => (
          <div key={a.id} className="flex items-center gap-2">
            <Chip className="bg-saffron-50 text-saffron-700">approval</Chip>
            <span className="min-w-0 flex-1 truncate">{a.title}</span>
          </div>
        ))}
        {runs.slice(0, 6).map((r) => (
          <div key={r.id} className="flex items-center gap-2 text-ink-muted">
            <span className={clsx('h-1.5 w-1.5 shrink-0 rounded-full', r.status === 'SUCCESS' ? 'bg-emerald-500' : r.status === 'FAILED' ? 'bg-red-500' : 'bg-slate-300')} />
            <span className="min-w-0 flex-1 truncate" title={r.summary}>
              {r.summary}
            </span>
            <span className="shrink-0 text-ink-faint">{ago(r.createdAt)}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
