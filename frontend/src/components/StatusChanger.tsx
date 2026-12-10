import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../services/api';
import { Field, Modal, Select, Textarea, useToast } from './ui';
import { LOST_REASONS } from '../utils/labels';

/** Changes an enquiry status; LOST always asks for a reason (required by the API). */
export function useStatusChange() {
  const qc = useQueryClient();
  const toast = useToast();
  const [lostFor, setLostFor] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: (v: { id: string; status: string; lostReason?: string; lostNote?: string }) => api.post(`/enquiries/${v.id}/status`, v),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['enquiry'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
      setLostFor(null);
    },
    onError: (e) => {
      toast.error(e);
      qc.invalidateQueries({ queryKey: ['pipeline'] });
    },
  });
  const change = (id: string, status: string) => (status === 'LOST' ? setLostFor(id) : m.mutate({ id, status }));
  const modal = <LostReasonModal open={!!lostFor} onClose={() => setLostFor(null)} busy={m.isPending} onSubmit={(lostReason, lostNote) => lostFor && m.mutate({ id: lostFor, status: 'LOST', lostReason, lostNote })} />;
  return { change, modal, pending: m.isPending };
}

function LostReasonModal({ open, onClose, onSubmit, busy }: { open: boolean; onClose: () => void; onSubmit: (reason: string, note?: string) => void; busy: boolean }) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Mark enquiry as lost"
      size="sm"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-danger" disabled={!reason || busy} onClick={() => onSubmit(reason, note || undefined)}>
            Mark lost
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Reason *">
          <Select value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Select a reason" options={LOST_REASONS} />
        </Field>
        <Field label="Note">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional – e.g. competitor price, postponed to next season" />
        </Field>
      </div>
    </Modal>
  );
}
