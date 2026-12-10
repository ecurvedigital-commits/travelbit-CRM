import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../services/api';
import { Field, Input, Modal, Select, Textarea, useToast } from './ui';
import { useLookups, opsUsers } from '../hooks/useLookups';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function CreateBookingModal({
  open,
  onClose,
  defaultStartDate = '',
}: {
  open: boolean;
  onClose: () => void;
  defaultStartDate?: string;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data: lookups } = useLookups();
  const enquiries = useQuery<any>({ queryKey: ['enquiries', 'for-booking-modal'], queryFn: () => api.get('/enquiries?pageSize=100'), enabled: open });
  const customers = useQuery<any>({ queryKey: ['customers', 'for-booking-modal'], queryFn: () => api.get('/customers?pageSize=100'), enabled: open });

  const [v, setV] = useState({
    enquiryId: '',
    customerId: '',
    title: '',
    startDate: defaultStartDate,
    endDate: defaultStartDate,
    paxCount: '2',
    totalAmount: '0',
    costAmount: '0',
    departureCity: '',
    pickupTime: '',
    pickupPoint: '',
    opsUserId: '',
    notes: '',
  });

  const onEnquiryPick = (id: string) => {
    const e = (enquiries.data?.items ?? []).find((x: any) => x.id === id);
    setV((s) => ({
      ...s,
      enquiryId: id,
      customerId: e?.customerId ?? s.customerId,
      title: e?.package?.name || e?.packageInterest || e?.destination?.name || s.title,
      paxCount: e?.paxCount ? String(e.paxCount) : s.paxCount,
      totalAmount: e?.budget ? String(e.budget) : s.totalAmount,
      departureCity: e?.departureCity ?? s.departureCity,
    }));
  };

  const m = useMutation({
    mutationFn: () =>
      api.post<any>('/bookings', {
        enquiryId: v.enquiryId || null,
        customerId: v.customerId || null,
        title: v.title,
        startDate: v.startDate,
        endDate: v.endDate,
        paxCount: Number(v.paxCount) || 1,
        totalAmount: Number(v.totalAmount) || 0,
        costAmount: Number(v.costAmount) || 0,
        departureCity: v.departureCity || null,
        pickupTime: v.pickupTime || null,
        pickupPoint: v.pickupPoint || null,
        opsUserId: v.opsUserId || null,
        notes: v.notes || null,
      }),
    onSuccess: (b) => {
      toast.success(`Booking ${b.code} created`);
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['manifest'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      onClose();
      nav(`/bookings/${b.id}`);
    },
    onError: toast.error,
  });

  const f = (k: keyof typeof v) => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value })) });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add booking"
      size="lg"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!v.title.trim() || !v.startDate || !v.endDate || (!v.enquiryId && !v.customerId) || m.isPending} onClick={() => m.mutate()}>
            {m.isPending ? 'Creating…' : 'Create booking'}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From enquiry (optional)">
          <Select
            value={v.enquiryId}
            onChange={(e) => onEnquiryPick(e.target.value)}
            placeholder="Select an enquiry…"
            options={(enquiries.data?.items ?? []).map((e: any) => [e.id, `${e.code} · ${e.customer?.name ?? 'Visitor'}`] as const)}
          />
        </Field>
        <Field label="Customer *">
          <Select
            {...f('customerId')}
            placeholder="Select customer…"
            options={(customers.data?.items ?? []).map((c: any) => [c.id, `${c.name}${c.phone ? ` (${c.phone})` : ''}`] as const)}
          />
        </Field>
        <Field label="Tour title *" className="sm:col-span-2">
          <Input {...f('title')} placeholder="e.g. Char Dham Yatra 5N/6D" />
        </Field>
        <Field label="Start date *">
          <Input type="date" {...f('startDate')} />
        </Field>
        <Field label="End date *">
          <Input type="date" {...f('endDate')} />
        </Field>
        <Field label="Confirmed total (₹) *">
          <Input type="number" min={0} {...f('totalAmount')} />
        </Field>
        <Field label="Supplier cost (₹)">
          <Input type="number" min={0} {...f('costAmount')} />
        </Field>
        <Field label="Pax count">
          <Input type="number" min={1} {...f('paxCount')} />
        </Field>
        <Field label="Operations owner">
          <Select {...f('opsUserId')} placeholder="Assign later" options={opsUsers(lookups).map((u) => [u.id, u.name] as const)} />
        </Field>
        <Field label="Departure city">
          <Input {...f('departureCity')} placeholder="e.g. Ex-Delhi" />
        </Field>
        <Field label="Pickup time">
          <Input {...f('pickupTime')} placeholder="e.g. 06:00 AM" />
        </Field>
        <Field label="Pickup point" className="sm:col-span-2">
          <Input {...f('pickupPoint')} placeholder="e.g. Haridwar railway station" />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} {...f('notes')} />
        </Field>
      </div>
    </Modal>
  );
}
