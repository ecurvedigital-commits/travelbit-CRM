import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarClock, Check, Download, Eye, Lock, Pencil, Trash2, X } from 'lucide-react';
import { api, downloadFile } from '../services/api';
import { FileThumb } from './files/Attachment';
import { FileUploadManager } from './files/FileUploadManager';
import { useFileViewer } from './files/FileViewer';
import { formatSize } from './files/types';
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
  DOCUMENT: 'bg-teal-500',
  FOLLOW_UP: 'bg-orange-400',
  FOLLOW_UP_DONE: 'bg-orange-600',
};

export function Timeline({ activities }: { activities: any[] }) {
  const viewer = useFileViewer();
  if (!activities?.length) return <Empty title="No activity yet" />;
  return (
    <ol className="relative ml-2 border-l border-ink-line pl-5 dark:border-navy-600">
      {activities.map((a) => (
        <li key={a.id} className="relative pb-4 last:pb-0">
          <span className={clsx('absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white dark:ring-navy-800', ACT_DOT[a.type] ?? 'bg-slate-300')} />
          {a.meta?.documentId ? (
            <button type="button" className="max-w-full break-words text-left text-sm text-ink underline decoration-ink-faint underline-offset-2 hover:decoration-forest" onClick={() => viewer.open({ name: a.meta.name, fileRef: `doc:${a.meta.documentId}` })}>
              {a.title}
            </button>
          ) : (
            <div className="text-sm text-ink dark:text-slate-200">{a.title}</div>
          )}
          <div className="text-[11px] text-ink-faint">
            {dateTime(a.createdAt)} · {a.user?.name ?? 'System'}
          </div>
        </li>
      ))}
    </ol>
  );
}

const DOC_KINDS: [string, string][] = [['OTHER', 'Other'], ['ID_PROOF', 'ID proof (encrypted)'], ['TICKET', 'Ticket'], ['VOUCHER', 'Voucher']];

export function DocumentsPanel({ docs, link, invalidate }: { docs: any[]; link: { enquiryId?: string; bookingId?: string; customerId?: string }; invalidate: unknown[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const viewer = useFileViewer();
  const { can, user } = useAuth();
  const [kind, setKind] = useState('OTHER');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: invalidate });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/documents/${id}`),
    onSuccess: () => {
      toast.success('Document deleted');
      refresh();
    },
    onError: toast.error,
  });
  const edit = useMutation({
    mutationFn: ({ id, ...b }: { id: string; name?: string; kind?: string }) => api.patch(`/documents/${id}`, b),
    onSuccess: (_r, v) => {
      qc.removeQueries({ queryKey: ['file-open', `doc:${v.id}`] });
      setRenaming(null);
      refresh();
    },
    onError: toast.error,
  });
  // The API enforces all of this; here it only hides buttons that would be refused.
  const mayOpen = (d: any) => !d.encrypted || can('document.read_sensitive', 'booking.operations', 'settings.manage');
  const mayChange = (d: any) => d.uploadedById === user?.id || can('settings.manage');
  const openable = (docs ?? []).filter(mayOpen);
  const open = (d: any) => viewer.open(openable.map((x) => ({ name: x.name, fileRef: `doc:${x.id}` })), openable.indexOf(d));
  const icon = 'btn-ghost btn-sm !px-2';
  return (
    <div>
      <label className="mb-2 flex items-center gap-2 text-xs font-semibold text-ink-muted">
        Upload as
        <select className="input !w-auto !py-1.5" value={kind} onChange={(e) => setKind(e.target.value)}>
          {DOC_KINDS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <FileUploadManager
        url="/documents"
        fields={{ kind, ...link }}
        hint="ID proofs are encrypted."
        onUploaded={(names) => {
          toast.success(names.length === 1 ? `${names[0]} uploaded` : `${names.length} documents uploaded`);
          refresh();
        }}
      />
      {!docs?.length ? (
        <Empty title="No documents" />
      ) : (
        <ul className="divide-y divide-ink-line dark:divide-navy-600">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-2 text-sm">
              <FileThumb fileRef={`doc:${d.id}`} name={d.name} mime={d.mimeType} disabled={!mayOpen(d)} />
              {renaming?.id === d.id ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renaming!.name.trim()) edit.mutate({ id: d.id, name: renaming!.name.trim() });
                  }}
                >
                  <input className="input !py-1.5" autoFocus maxLength={200} aria-label="File name" value={renaming!.name} onChange={(e) => setRenaming({ id: d.id, name: e.target.value })} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
                  <button className={icon} disabled={edit.isPending} aria-label="Save name">
                    <Check className="h-4 w-4" />
                  </button>
                  <button type="button" className={icon} onClick={() => setRenaming(null)} aria-label="Cancel">
                    <X className="h-4 w-4" />
                  </button>
                </form>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <button type="button" disabled={!mayOpen(d)} onClick={() => open(d)} title={d.name} className="flex max-w-full items-center gap-1.5 text-left font-medium text-ink enabled:hover:underline">
                      {d.encrypted && <Lock className="h-3.5 w-3.5 shrink-0 text-saffron-700" />} <span className="truncate">{d.name}</span>
                    </button>
                    <div className="text-[11px] text-ink-faint">
                      {d.kind.replace('_', ' ')} · {formatSize(d.sizeBytes)} · {ago(d.createdAt)}
                    </div>
                  </div>
                  <div className="flex shrink-0">
                    {mayOpen(d) && (
                      <>
                        <button className={icon} onClick={() => open(d)} aria-label={`Preview ${d.name}`}>
                          <Eye className="h-4 w-4" />
                        </button>
                        <button className={`${icon} hidden sm:inline-flex`} onClick={() => downloadFile(`/documents/${d.id}/download`).catch(toast.error)} aria-label={`Download ${d.name}`}>
                          <Download className="h-4 w-4" />
                        </button>
                      </>
                    )}
                    {mayChange(d) && (
                      <>
                        <button className={icon} onClick={() => setRenaming({ id: d.id, name: d.name })} aria-label={`Rename ${d.name}`}>
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button className={`${icon} text-danger`} disabled={del.isPending} onClick={() => confirm(`Delete "${d.name}"? This cannot be undone.`) && del.mutate(d.id)} aria-label={`Delete ${d.name}`}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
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
