import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CheckCircle2, Clock, MessageCircle, Paperclip, Phone, Plus, Send, X } from 'lucide-react';
import { api, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useLookups, salesUsers } from '../hooks/useLookups';
import { Card, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Tabs, Textarea, useToast } from '../components/ui';
import { EnquiryStatus } from '../components/StatusChip';
import { EditFollowUpMessage, EMPTY_DRAFT, FollowUpFiles, FollowUpMessageFields, canAutoSend, draftIncomplete, followUpForm } from '../components/FollowUpMessage';
import { dateTime, humanize, localDateTimeInput, telLink, waLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tab = 'today' | 'overdue' | 'upcoming' | 'completed';

export default function FollowUps() {
  const { can } = useAuth();
  const { data: lookups } = useLookups();
  const [tab, setTab] = useState<Tab>('today');
  const [owner, setOwner] = useState('');
  const [done, setDone] = useState<any>(null);
  const [resched, setResched] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [addOpen, setAddOpen] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const query = qs({ tab, assignedToId: owner });
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['follow-ups', query], queryFn: () => api.get(`/follow-ups${query}`) });
  const cancel = useMutation({ mutationFn: (id: string) => api.post(`/follow-ups/${id}/cancel`), onSuccess: () => qc.invalidateQueries({ queryKey: ['follow-ups'] }), onError: toast.error });
  const sendNow = useMutation({
    mutationFn: (id: string) => api.post<{ sent: boolean; summary: string }>(`/follow-ups/${id}/send`),
    onSuccess: (r) => {
      if (r.sent) toast.success(r.summary);
      else toast.info(r.summary);
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
    },
    onError: toast.error,
  });
  return (
    <div>
      <PageHeader
        eyebrow="Sales"
        title="Follow-ups"
        subtitle="Call, WhatsApp or meet — then record the outcome and schedule the next step."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {can('enquiry.read.all') && (
              <select className="input w-auto rounded-full" value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="">Everyone</option>
                {salesUsers(lookups).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}
            {can('followup.manage') && (
              <button className="btn-primary btn-sm" onClick={() => setAddOpen(true)}>
                <Plus className="h-4 w-4" /> Add follow-up
              </button>
            )}
          </div>
        }
      />
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'today', label: 'Today', count: data?.counts.today },
          { key: 'overdue', label: 'Overdue', count: data?.counts.overdue },
          { key: 'upcoming', label: 'Upcoming', count: data?.counts.upcoming },
          { key: 'completed', label: 'Completed', count: data?.counts.completed },
        ]}
      />
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.items.length ? (
        <Card>
          <Empty title={tab === 'overdue' ? 'Nothing overdue — great work!' : 'No follow-ups here'} />
        </Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {data.items.map((f: any) => {
            const cust = f.enquiry?.customer ?? f.customer;
            const overdue = f.status === 'PENDING' && new Date(f.dueAt) < new Date();
            return (
              <div key={f.id} className={clsx('card p-4', overdue && 'border-red-200')}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className={clsx('flex items-center gap-1 text-xs font-semibold', overdue ? 'text-danger' : 'text-ink-muted')}>
                      <Clock className="h-3.5 w-3.5" /> {humanize(f.type)} · {dateTime(f.dueAt)}
                      {f.rescheduleCount > 0 && <span className="text-ink-faint">· moved {f.rescheduleCount}×</span>}
                    </div>
                    <div className="mt-1 font-semibold">{cust?.name ?? f.title ?? 'Follow-up'}</div>
                    {f.enquiry && (
                      <Link to={`/enquiries/${f.enquiry.id}`} className="text-xs text-forest hover:underline dark:text-mint">
                        {f.enquiry.code} · {f.enquiry.packageInterest ?? ''}
                      </Link>
                    )}
                    {f.booking && (
                      <Link to={`/bookings/${f.booking.id}`} className="block text-xs text-forest hover:underline dark:text-mint">
                        {f.booking.code} · {f.booking.title}
                      </Link>
                    )}
                    {f.notes && <div className="mt-1 text-sm text-ink-muted">{f.notes}</div>}
                    {f.message && <div className="mt-1.5 whitespace-pre-wrap break-words rounded-lg bg-mint-soft px-2.5 py-1.5 text-sm text-ink">{f.message}</div>}
                    <FollowUpFiles id={f.id} files={f.attachments} />
                    {f.status === 'PENDING' && f.autoSend && !f.sendError && <div className="mt-1 text-xs font-semibold text-success">Will be sent automatically</div>}
                    {f.status === 'PENDING' && f.sendError && <div className="mt-1 text-xs font-semibold text-danger">Not sent: {f.sendError}</div>}
                    {f.outcome && <div className="mt-1 text-sm text-success">✓ {f.outcome}</div>}
                    <div className="mt-1 text-[11px] text-ink-faint">{f.assignedTo?.name}</div>
                  </div>
                  {f.enquiry && <EnquiryStatus status={f.enquiry.status} />}
                </div>
                {f.status === 'PENDING' && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {cust?.phone && (
                      <a href={telLink(cust.phone)} className="btn-outline btn-sm">
                        <Phone className="h-3.5 w-3.5" /> Call
                      </a>
                    )}
                    {cust?.phone && (
                      <a href={waLink(cust.whatsapp || cust.phone, f.message || undefined)} target="_blank" rel="noreferrer" className="btn-wa btn-sm">
                        <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                      </a>
                    )}
                    <button className="btn-forest btn-sm" onClick={() => setDone(f)}>
                      <CheckCircle2 className="h-3.5 w-3.5" /> Done
                    </button>
                    {can('inbox.use') && canAutoSend(f.type) && (f.message || !!f.attachments?.length) && (
                      <button className="btn-outline btn-sm" disabled={sendNow.isPending} onClick={() => confirm(`Send this message to ${cust?.name ?? 'the customer'} now?`) && sendNow.mutate(f.id)}>
                        <Send className="h-3.5 w-3.5" /> Send now
                      </button>
                    )}
                    <button className="btn-outline btn-sm" onClick={() => setEditing(f)}>
                      <Paperclip className="h-3.5 w-3.5" /> {canAutoSend(f.type) ? 'Message & files' : 'Files'}
                    </button>
                    <button className="btn-outline btn-sm" onClick={() => setResched(f)}>
                      Reschedule
                    </button>
                    <button className="btn-ghost btn-sm text-danger" onClick={() => confirm('Cancel this follow-up?') && cancel.mutate(f.id)}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {done && <Complete f={done} onClose={() => setDone(null)} />}
      {resched && <Reschedule f={resched} onClose={() => setResched(null)} />}
      {editing && <EditFollowUpMessage f={editing} onClose={() => setEditing(null)} />}
      <AddFollowUpModal open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  );
}

function Complete({ f, onClose }: { f: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [outcome, setOutcome] = useState('');
  const [next, setNext] = useState(true);
  const [type, setType] = useState('CALL');
  const [dueAt, setDueAt] = useState(localDateTimeInput(new Date(Date.now() + 2 * 86_400_000)));
  const [notes, setNotes] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/follow-ups/${f.id}/complete`, { outcome, next: next ? { type, dueAt: new Date(dueAt).toISOString(), notes: notes || undefined } : undefined }),
    onSuccess: () => {
      toast.success(next ? 'Done — next follow-up scheduled' : 'Follow-up completed');
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      qc.invalidateQueries({ queryKey: ['enquiry'] });
      onClose();
    },
    onError: toast.error,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Complete follow-up"
      size="sm"
      footer={
        <button className="btn-primary" disabled={!outcome.trim() || m.isPending} onClick={() => m.mutate()}>
          Save
        </button>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1">
          {['Spoke – interested', 'Sent details on WhatsApp', 'Not reachable', 'Asked to call later', 'Discussed quote', 'Will confirm with family'].map((x) => (
            <button key={x} type="button" className="chip !py-1 bg-slate-100 text-ink-body dark:bg-navy-700" onClick={() => setOutcome(x)}>
              {x}
            </button>
          ))}
        </div>
        <Field label="Outcome *">
          <Textarea value={outcome} onChange={(e) => setOutcome(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-forest" checked={next} onChange={(e) => setNext(e.target.checked)} /> Schedule next follow-up
        </label>
        {next && (
          <div className="grid grid-cols-2 gap-2">
            <Select value={type} onChange={(e) => setType(e.target.value)} options={[['CALL', 'Call'], ['WHATSAPP', 'WhatsApp'], ['EMAIL', 'Email'], ['MEETING', 'Meeting']]} />
            <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
            <Input className="col-span-2" placeholder="Notes for next time" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        )}
      </div>
    </Modal>
  );
}

function Reschedule({ f, onClose }: { f: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [dueAt, setDueAt] = useState(localDateTimeInput(new Date(Date.now() + 86_400_000)));
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/follow-ups/${f.id}/reschedule`, { dueAt: new Date(dueAt).toISOString(), reason: reason || undefined }),
    onSuccess: () => {
      toast.success('Rescheduled');
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      onClose();
    },
    onError: toast.error,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Reschedule"
      size="sm"
      footer={
        <button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>
          Reschedule
        </button>
      }
    >
      <div className="space-y-3">
        <Field label="New time">
          <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
        </Field>
        <Field label="Reason">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {!!f.reschedules?.length && (
          <div className="text-xs text-ink-muted">
            <div className="font-semibold">History</div>
            {f.reschedules.map((r: any) => (
              <div key={r.id}>
                {dateTime(r.fromAt)} → {dateTime(r.toAt)} {r.reason ? `· ${r.reason}` : ''}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function AddFollowUpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [enquiryId, setEnquiryId] = useState('');
  const [type, setType] = useState<'CALL' | 'WHATSAPP' | 'EMAIL' | 'MEETING'>('CALL');
  const [dueAt, setDueAt] = useState(() => localDateTimeInput(new Date(Date.now() + 2 * 3600e3)));
  const [title, setTitle] = useState('');
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [notes, setNotes] = useState('');

  const enquiries = useQuery({
    queryKey: ['enquiries', 'picker'],
    queryFn: () => api.get<{ items: any[] }>('/enquiries?pageSize=100'),
    enabled: open,
  });

  const save = useMutation({
    mutationFn: () =>
      api.post('/follow-ups', followUpForm({ enquiryId, type, dueAt: new Date(dueAt).toISOString(), title: title.trim(), notes: notes.trim() }, draft, type)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Follow-up scheduled');
      setEnquiryId('');
      setTitle('');
      setNotes('');
      setDraft(EMPTY_DRAFT);
      onClose();
    },
    onError: toast.error,
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add follow-up"
      footer={
        <>
          <button className="btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!enquiryId || !dueAt || save.isPending || draftIncomplete(draft, type)} onClick={() => save.mutate()}>
            Schedule follow-up
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Enquiry">
          <Select
            value={enquiryId}
            onChange={(e) => setEnquiryId(e.target.value)}
            placeholder="Select enquiry…"
            options={(enquiries.data?.items || []).map((e: any) => ({
              value: e.id,
              label: `${e.code} · ${e.customer?.name || 'Customer'} (${e.destination?.name || e.packageName || 'Trip'})`,
            }))}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Channel">
            <Select
              value={type}
              onChange={(e) => setType(e.target.value as any)}
              options={[
                ['CALL', 'Call'],
                ['WHATSAPP', 'WhatsApp'],
                ['EMAIL', 'Email'],
                ['MEETING', 'Meeting'],
              ]}
            />
          </Field>
          <Field label="Due date & time">
            <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
          </Field>
        </div>
        <Field label="Title">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Confirm hotel preference & budget" />
        </Field>
        <Field label="Notes">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Context for this follow-up (only the team sees it)" />
        </Field>
        <FollowUpMessageFields type={type} value={draft} onChange={setDraft} />
      </div>
    </Modal>
  );
}
