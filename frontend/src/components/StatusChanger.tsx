import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../services/api';
import { Field, Input, Modal, Select, Textarea, useToast } from './ui';
import { LOST_REASONS } from '../utils/labels';

/** Changes an enquiry status; LOST always asks for a reason and lets staff pick when to follow up again. */
export function useStatusChange() {
  const qc = useQueryClient();
  const toast = useToast();
  const [lostFor, setLostFor] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: (v: { id: string; status: string; lostReason?: string; lostNote?: string; lostFollowUpDays?: number; lostFollowUpAt?: string }) =>
      api.post(`/enquiries/${v.id}/status`, v),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['enquiry'] });
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
      if (vars.status === 'LOST') {
        if (vars.lostFollowUpAt) toast.success(`Marked lost – follow-up scheduled for ${new Date(vars.lostFollowUpAt).toLocaleDateString('en-IN')}`);
        else if (vars.lostFollowUpDays === 0) toast.success('Marked lost – no follow-up scheduled');
        else toast.success(`Marked lost – follow-up scheduled in ${vars.lostFollowUpDays ?? 7} days`);
      }
      setLostFor(null);
    },
    onError: (e) => {
      toast.error(e);
      qc.invalidateQueries({ queryKey: ['pipeline'] });
    },
  });
  const change = (id: string, status: string) => (status === 'LOST' ? setLostFor(id) : m.mutate({ id, status }));
  const modal = (
    <LostReasonModal
      open={!!lostFor}
      onClose={() => setLostFor(null)}
      busy={m.isPending}
      onSubmit={(lostReason, lostNote, followUp) =>
        lostFor &&
        m.mutate({
          id: lostFor,
          status: 'LOST',
          lostReason,
          lostNote,
          ...(followUp.lostFollowUpDays !== undefined ? { lostFollowUpDays: followUp.lostFollowUpDays } : {}),
          ...(followUp.lostFollowUpAt ? { lostFollowUpAt: followUp.lostFollowUpAt } : {}),
        })
      }
    />
  );
  return { change, modal, pending: m.isPending };
}

const FOLLOW_UP_OPTIONS: [string, string][] = [
  ['default', 'Default (from Settings – 1 week)'],
  ['3', 'After 3 days'],
  ['7', 'After 7 days (1 week)'],
  ['14', 'After 14 days (2 weeks)'],
  ['30', 'After 30 days (1 month)'],
  ['custom', 'Pick a custom date'],
  ['0', "Don't follow up"],
];

function LostReasonModal({
  open,
  onClose,
  onSubmit,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (reason: string, note: string | undefined, followUp: { lostFollowUpDays?: number; lostFollowUpAt?: string }) => void;
  busy: boolean;
}) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [choice, setChoice] = useState('default');
  const [customDate, setCustomDate] = useState('');

  const handleClose = () => {
    setReason('');
    setNote('');
    setChoice('default');
    setCustomDate('');
    onClose();
  };

  const canSubmit = !!reason && !busy && (choice !== 'custom' || !!customDate);

  const submit = () => {
    const followUp: { lostFollowUpDays?: number; lostFollowUpAt?: string } = {};
    if (choice === 'custom' && customDate) {
      followUp.lostFollowUpAt = `${customDate}T10:00:00+05:30`;
    } else if (choice !== 'default') {
      followUp.lostFollowUpDays = Number(choice);
    }
    onSubmit(reason, note || undefined, followUp);
  };

  const minDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Mark enquiry as lost"
      size="sm"
      footer={
        <>
          <button className="btn-ghost" onClick={handleClose}>
            Cancel
          </button>
          <button className="btn-danger" disabled={!canSubmit} onClick={submit}>
            Mark lost
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Reason *">
          <Select value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Select a reason" options={LOST_REASONS} />
        </Field>
        <Field label="Follow up again" hint="Automatically sends a follow-up message in the customer's language and creates a task.">
          <Select value={choice} onChange={(e) => setChoice(e.target.value)} options={FOLLOW_UP_OPTIONS} />
        </Field>
        {choice === 'custom' && (
          <Field label="Follow-up date *">
            <Input type="date" min={minDate} value={customDate} onChange={(e) => setCustomDate(e.target.value)} />
          </Field>
        )}
        <Field label="Note">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional – e.g. competitor price, postponed to next season" />
        </Field>
      </div>
    </Modal>
  );
}
