import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarClock, FileUp, Lock, Trash2, Download } from 'lucide-react';
import { api, openFile } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Empty, Field, Input, Modal, Select, Textarea, useToast } from './ui';
import { EMPTY_DRAFT, FollowUpMessageFields, draftIncomplete, followUpForm } from './FollowUpMessage';
import { ago, dateTime, localDateTimeInput } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */

const ACT_DOT: Record<string, string> = {
  CREATED: 'bg-saffron',
  STATUS_CHANGE: 'bg-violet-500',
  NOTE: 'bg-slate-400',
  CALL: 'bg-sky-500',
  WHATSAPP: 'bg-wa',
  EMAIL: 'bg-sky-400',
  QUOTE_CREATED: 'bg-indigo-500',
  QUOTE_SENT: 'bg-indigo-600',
  QUOTE_VIEWED: 'bg-emerald-500',
  PAYMENT: 'bg-emerald-600',
  BOOKING_CREATED: 'bg-emerald-700',
  ASSIGNED: 'bg-amber-500',
  FOLLOW_UP: 'bg-orange-400',
  FOLLOW_UP_DONE: 'bg-orange-600',
};

export function Timeline({ activities }: { activities: any[] }) {
  if (!activities?.length) return <Empty title="No activity yet" />;
  return (
    <ol className="relative ml-2 border-l border-ink-line pl-5 dark:border-navy-600">
      {activities.map((a) => (
        <li key={a.id} className="relative pb-4 last:pb-0">
          <span className={clsx('absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white dark:ring-navy-800', ACT_DOT[a.type] ?? 'bg-slate-300')} />
          <div className="text-sm text-ink dark:text-slate-200">{a.title}</div>
          <div className="text-[11px] text-ink-faint">
            {dateTime(a.createdAt)} · {a.user?.name ?? 'System'}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function DocumentsPanel({ docs, link, invalidate }: { docs: any[]; link: { enquiryId?: string; bookingId?: string; customerId?: string }; invalidate: unknown[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();
  const file = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState('OTHER');
  const up = useMutation({
    mutationFn: (f: File) => {
      const fd = new FormData();
      fd.append('file', f);
      fd.append('kind', kind);
      for (const [k, v] of Object.entries(link)) if (v) fd.append(k, v);
      return api.post('/documents', fd);
    },
    onSuccess: () => {
      toast.success('Document uploaded');
      qc.invalidateQueries({ queryKey: invalidate });
    },
    onError: toast.error,
  });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/documents/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: invalidate }),
    onError: toast.error,
  });
  const canSensitive = can('document.read_sensitive', 'booking.operations', 'settings.manage');
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="OTHER">Other</option>
          <option value="ID_PROOF">ID proof (encrypted)</option>
          <option value="TICKET">Ticket</option>
          <option value="VOUCHER">Voucher</option>
        </select>
        <input ref={file} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" className="hidden" onChange={(e) => e.target.files?.[0] && up.mutate(e.target.files[0])} />
        <button className="btn-outline btn-sm" disabled={up.isPending} onClick={() => file.current?.click()}>
          <FileUp className="h-4 w-4" /> {up.isPending ? 'Uploading…' : 'Upload'}
        </button>
        <span className="text-xs text-ink-faint">PDF / JPG / PNG, max 10 MB. ID proofs are encrypted at rest.</span>
      </div>
      {!docs?.length ? (
        <Empty title="No documents" />
      ) : (
        <ul className="divide-y divide-ink-line dark:divide-navy-600">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 truncate font-medium">
                  {d.encrypted && <Lock className="h-3.5 w-3.5 text-saffron-700" />} {d.name}
                </div>
                <div className="text-[11px] text-ink-faint">
                  {d.kind.replace('_', ' ')} · {(d.sizeBytes / 1024).toFixed(0)} KB · {ago(d.createdAt)}
                </div>
              </div>
              <div className="flex gap-1">
                {(!d.encrypted || canSensitive) && (
                  <button className="btn-ghost btn-sm !px-2" onClick={() => openFile(`/documents/${d.id}/download`, true).catch(toast.error)} aria-label="Download">
                    <Download className="h-4 w-4" />
                  </button>
                )}
                <button className="btn-ghost btn-sm !px-2 text-danger" onClick={() => confirm('Delete this document?') && del.mutate(d.id)} aria-label="Delete">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ScheduleFollowUp({ open, onClose, enquiryId, bookingId, invalidate }: { open: boolean; onClose: () => void; enquiryId?: string; bookingId?: string; invalidate: unknown[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [type, setType] = useState('CALL');
  const [dueAt, setDueAt] = useState(() => localDateTimeInput(new Date(Date.now() + 2 * 3600_000)));
  const [notes, setNotes] = useState('');
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const m = useMutation({
    mutationFn: () => api.post('/follow-ups', followUpForm({ enquiryId, bookingId, type, dueAt: new Date(dueAt).toISOString(), notes }, draft, type)),
    onSuccess: () => {
      toast.success('Follow-up scheduled');
      qc.invalidateQueries({ queryKey: invalidate });
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      setNotes('');
      setDraft(EMPTY_DRAFT);
      onClose();
    },
    onError: toast.error,
  });
  const quick = (h: number) => setDueAt(localDateTimeInput(new Date(Date.now() + h * 3600_000)));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4" /> Schedule follow-up
        </span>
      }
      size="sm"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-forest" disabled={m.isPending || draftIncomplete(draft, type)} onClick={() => m.mutate()}>
            Schedule
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Type">
          <Select value={type} onChange={(e) => setType(e.target.value)} options={[['CALL', 'Call'], ['WHATSAPP', 'WhatsApp'], ['EMAIL', 'Email'], ['MEETING', 'Meeting']]} />
        </Field>
        <Field label="When">
          <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-1">
          {[
            [1, 'In 1 hour'],
            [4, 'In 4 hours'],
            [24, 'Tomorrow'],
            [72, 'In 3 days'],
            [168, 'Next week'],
          ].map(([h, l]) => (
            <button key={h} type="button" className="btn-outline btn-sm" onClick={() => quick(h as number)}>
              {l}
            </button>
          ))}
        </div>
        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <FollowUpMessageFields type={type} value={draft} onChange={setDraft} />
      </div>
    </Modal>
  );
}
