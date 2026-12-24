/** Weather / route / strike alert to travellers: preview the recipients first, then queue the sends. */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Megaphone } from 'lucide-react';
import { api } from '../services/api';
import { useLookups } from '../hooks/useLookups';
import { Field, Input, Modal, Notice, Select, Textarea, useToast } from './ui';
import { date } from '../utils/format';

export interface BroadcastFilter {
  bookingIds?: string[];
  destinationId?: string;
  packageId?: string;
  startFrom?: string;
  startTo?: string;
  onTripOnly?: boolean;
}
interface Recipient { bookingId: string; code: string; title: string; startDate: string; customer: string; reachableBy: string[] }
interface Result { preview: boolean; count?: number; queued?: number; sample: string | null; recipients: Recipient[] }

export function BroadcastModal({ filter: fixed, onClose }: { filter?: BroadcastFilter; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data: lookups } = useLookups();
  const [filter, setFilter] = useState<BroadcastFilter>(fixed ?? { onTripOnly: true });
  const [message, setMessage] = useState('');
  const [channels, setChannels] = useState<('WHATSAPP' | 'EMAIL')[]>(['WHATSAPP', 'EMAIL']);
  const [urgent, setUrgent] = useState(false);
  const [preview, setPreview] = useState<Result | null>(null);
  const body = (p: boolean) => ({ filter, message: message.trim(), channels, urgent, preview: p });
  const run = useMutation({
    mutationFn: (p: boolean) => api.post<Result>('/automations/broadcast', body(p)),
    onSuccess: (r) => {
      if (r.preview) setPreview(r);
      else {
        toast.success(`Alert queued for ${r.queued} booking(s) – delivery shows in each booking's timeline`);
        qc.invalidateQueries({ queryKey: ['automation'] });
        onClose();
      }
    },
    onError: toast.error,
  });
  const change = (f: BroadcastFilter) => {
    setFilter(f);
    setPreview(null);
  };
  const destinations = (lookups?.destinations ?? []).map((d) => [d.id, d.name] as const);
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={
        <span className="flex items-center gap-2">
          <Megaphone className="h-4 w-4" /> Traveller alert
        </span>
      }
      footer={
        <>
          <button className="btn-outline btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-outline btn-sm" disabled={run.isPending || message.trim().length < 5} onClick={() => run.mutate(true)}>
            Preview recipients
          </button>
          <button
            className="btn-primary btn-sm"
            disabled={run.isPending || !preview || !preview.recipients.length || message.trim().length < 5}
            onClick={() => confirm(`Send this alert to ${preview?.recipients.length} booking(s)?`) && run.mutate(false)}
          >
            Send alert
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!fixed && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Destination">
              <Select value={filter.destinationId ?? ''} onChange={(e) => change({ ...filter, destinationId: e.target.value || undefined })} placeholder="Any destination" options={destinations} />
            </Field>
            <label className="flex items-center gap-2 pt-6 text-sm">
              <input type="checkbox" checked={!!filter.onTripOnly} onChange={(e) => change({ ...filter, onTripOnly: e.target.checked })} /> Only travellers on a trip now
            </label>
            {!filter.onTripOnly && (
              <>
                <Field label="Trips starting from">
                  <Input type="date" value={filter.startFrom ?? ''} onChange={(e) => change({ ...filter, startFrom: e.target.value || undefined })} />
                </Field>
                <Field label="…until">
                  <Input type="date" value={filter.startTo ?? ''} onChange={(e) => change({ ...filter, startTo: e.target.value || undefined })} />
                </Field>
              </>
            )}
          </div>
        )}
        <Field label="Alert" hint="Plain facts and what to do, e.g. “Landslide near Sonprayag – the road opens at 2 pm; your driver will call you.”">
          <Textarea
            rows={4}
            maxLength={800}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              setPreview(null);
            }}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          {(['WHATSAPP', 'EMAIL'] as const).map((c) => (
            <label key={c} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={channels.includes(c)}
                onChange={(e) => {
                  setChannels(e.target.checked ? [...channels, c] : channels.filter((x) => x !== c));
                  setPreview(null);
                }}
              />
              {c === 'WHATSAPP' ? 'WhatsApp' : 'Email'}
            </label>
          ))}
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> Urgent (send even in quiet hours)
          </label>
        </div>
        {preview && (
          <div className="space-y-2">
            {!preview.recipients.length ? (
              <Notice tone="warn">No live bookings match this filter.</Notice>
            ) : (
              <>
                {preview.sample && (
                  <div>
                    <span className="label">Message preview</span>
                    <div className="whitespace-pre-wrap rounded-xl bg-[#DCF8C6] p-3 text-sm">{preview.sample}</div>
                  </div>
                )}
                <span className="label">{preview.recipients.length} booking(s)</span>
                <ul className="max-h-48 divide-y divide-ink-line overflow-y-auto rounded-xl border border-ink-line text-xs">
                  {preview.recipients.map((r) => (
                    <li key={r.bookingId} className="flex items-center justify-between gap-2 px-3 py-1.5">
                      <span className="min-w-0 truncate">
                        <b>{r.code}</b> {r.customer} · {r.title}
                      </span>
                      <span className="shrink-0 text-ink-muted">
                        {date(r.startDate)} · {r.reachableBy.length ? r.reachableBy.join(', ').toLowerCase() : <span className="text-danger">no contact</span>}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] text-ink-faint">WhatsApp outside the 24-hour window uses the approved alert template; customers without contact details are skipped and logged.</p>
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
