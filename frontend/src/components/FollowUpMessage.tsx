/** Message + files of a follow-up, and "send automatically at that time". Used wherever a follow-up is added or edited. */
import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Paperclip, X } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useFileViewer } from './files/FileViewer';
import { Field, Modal, Textarea, useToast } from './ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface FollowUpFile {
  name: string;
  url: string;
}
export interface FollowUpDraft {
  message: string;
  autoSend: boolean;
  files: File[];
  kept: FollowUpFile[];
}
export const EMPTY_DRAFT: FollowUpDraft = { message: '', autoSend: false, files: [], kept: [] };
const MAX_FILES = 5;

export const canAutoSend = (type: string) => type === 'WHATSAPP' || type === 'EMAIL';
/** Something to send is missing although automatic sending is on. */
export const draftIncomplete = (d: FollowUpDraft, type: string) => canAutoSend(type) && d.autoSend && !d.message.trim() && !d.files.length && !d.kept.length;

/** Follow-up fields plus message and files as a form the API accepts. */
export function followUpForm(fields: Record<string, string | undefined | null>, d: FollowUpDraft, type: string) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v) fd.append(k, v);
  if (canAutoSend(type)) {
    fd.append('message', d.message.trim());
    fd.append('autoSend', String(d.autoSend));
  }
  for (const f of d.files) fd.append('files', f);
  return fd;
}

export function FollowUpFiles({ id, files }: { id: string; files?: unknown }) {
  const viewer = useFileViewer();
  if (!Array.isArray(files) || !files.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {(files as FollowUpFile[]).map((f, i, all) => (
        <button key={f.url} type="button" onClick={() => viewer.open(all.map((x, n) => ({ name: x.name, fileRef: `followup:${id}:${n}` })), i)} className="inline-flex max-w-full items-center gap-1 rounded-full border border-ink-line px-2 py-0.5 text-xs text-ink-body hover:bg-mint-soft">
          <Paperclip className="h-3 w-3 shrink-0" /> <span className="truncate">{f.name}</span>
        </button>
      ))}
    </div>
  );
}

export function FollowUpMessageFields({ type, value, onChange }: { type: string; value: FollowUpDraft; onChange: (d: FollowUpDraft) => void }) {
  const { can } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const viewer = useFileViewer();
  const sendable = canAutoSend(type) && can('inbox.use');
  const count = value.files.length + value.kept.length;
  const chip = (key: string, name: string, remove: () => void, local?: File) => (
    <span key={key} className="inline-flex max-w-full items-center gap-1 rounded-full border border-ink-line px-2 py-0.5 text-xs">
      <Paperclip className="h-3 w-3 shrink-0" />
      {local ? (
        <button type="button" className="truncate hover:underline" onClick={() => viewer.open({ name, local })}>
          {name}
        </button>
      ) : (
        <span className="truncate">{name}</span>
      )}
      <button type="button" onClick={remove} aria-label={`Remove ${name}`} className="rounded p-0.5 hover:bg-mint-soft">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
  return (
    <>
      {sendable && (
        <>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="accent-forest" checked={value.autoSend} onChange={(e) => onChange({ ...value, autoSend: e.target.checked })} />
            Send to the customer automatically at this time
          </label>
          <Field label="Message to the customer">
            <Textarea rows={3} maxLength={4000} value={value.message} onChange={(e) => onChange({ ...value, message: e.target.value })} placeholder="Namaste ji, …" />
          </Field>
          {value.autoSend && type === 'WHATSAPP' && (
            <p className="text-xs text-ink-muted">
              If the customer has not written in the last 24 hours, WhatsApp allows only an approved template: that goes first, and this message and the files follow when they reply. Without a template it goes by email.
            </p>
          )}
        </>
      )}
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="btn-outline btn-sm" disabled={count >= MAX_FILES} onClick={() => input.current?.click()}>
            <Paperclip className="h-3.5 w-3.5" /> Attach files
          </button>
          {value.kept.map((f) => chip(f.url, f.name, () => onChange({ ...value, kept: value.kept.filter((x) => x.url !== f.url) })))}
          {value.files.map((f, i) => chip(`${i}-${f.name}`, f.name, () => onChange({ ...value, files: value.files.filter((_, n) => n !== i) }), f))}
        </div>
        <input
          ref={input}
          type="file"
          multiple
          className="hidden"
          aria-label="Attach files"
          onChange={(e) => {
            onChange({ ...value, files: [...value.files, ...Array.from(e.target.files ?? [])].slice(0, MAX_FILES - value.kept.length) });
            e.target.value = '';
          }}
        />
        <p className="mt-1 text-[11px] text-ink-faint">Up to {MAX_FILES} files, 18 MB together.</p>
      </div>
    </>
  );
}

/** Edit the message / files of an open follow-up (also those the CRM created from a customer's message). */
export function EditFollowUpMessage({ f, onClose }: { f: any; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<FollowUpDraft>({ message: f.message ?? '', autoSend: f.autoSend, files: [], kept: Array.isArray(f.attachments) ? f.attachments : [] });
  const save = useMutation({
    mutationFn: () => api.patch(`/follow-ups/${f.id}`, followUpForm({ keepFiles: JSON.stringify(draft.kept.map((x) => x.url)) }, draft, f.type)),
    onSuccess: () => {
      toast.success('Follow-up saved');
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
      title="Message & files"
      footer={
        <button className="btn-primary" disabled={save.isPending || draftIncomplete(draft, f.type)} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
      }
    >
      <div className="space-y-3">
        <FollowUpMessageFields type={f.type} value={draft} onChange={setDraft} />
      </div>
    </Modal>
  );
}
