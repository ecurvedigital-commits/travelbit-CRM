import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, Link } from 'react-router-dom';
import { api, ApiError } from '../services/api';
import { useLookups, salesUsers } from '../hooks/useLookups';
import { useAuth } from '../contexts/AuthContext';
import { Field, Input, Modal, Notice, Select, Textarea, useToast } from './ui';
import { GROUP_SIZES, HOTEL_CATEGORIES, SOURCES } from '../utils/labels';

const schema = z
  .object({
    name: z.string().trim().min(2, 'Enter the customer name'),
    phone: z.string().trim().optional(),
    email: z.string().trim().email('Invalid email').optional().or(z.literal('')),
    city: z.string().optional(),
    source: z.string().min(1),
    destinationId: z.string().optional(),
    packageInterest: z.string().optional(),
    travelDateText: z.string().optional(),
    groupSize: z.string().optional(),
    paxCount: z.string().optional(),
    departureCity: z.string().optional(),
    hotelCategory: z.string().optional(),
    budget: z.string().optional(),
    specialRequirements: z.string().optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
    assignedToId: z.string().optional(),
    consentMarketing: z.boolean(),
  })
  .refine((v) => (v.phone && v.phone.replace(/\D/g, '').length >= 10) || v.email, { message: 'Enter a valid 10-digit mobile number or an email', path: ['phone'] });
type Form = z.infer<typeof schema>;

interface Dup {
  customer: { id: string; name: string } | null;
  openEnquiries: { id: string; code: string; status: string; packageInterest: string | null }[];
}

export function QuickAddEnquiry({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: lookups } = useLookups();
  const { user, can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [dup, setDup] = useState<Dup | null>(null);
  const { register, handleSubmit, watch, reset, formState } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { source: 'CALL', priority: 'MEDIUM', consentMarketing: false },
  });
  const phone = watch('phone');

  // live duplicate check by phone
  useEffect(() => {
    const digits = (phone || '').replace(/\D/g, '');
    if (digits.length < 10) return setDup(null);
    const t = setTimeout(() => {
      api
        .get<Dup>(`/enquiries/check-duplicate?phone=${encodeURIComponent(phone!)}`)
        .then((d) => setDup(d.customer ? d : null))
        .catch(() => setDup(null));
    }, 400);
    return () => clearTimeout(t);
  }, [phone]);

  const m = useMutation({
    mutationFn: (v: Form & { force?: boolean }) =>
      api.post<{ id: string; code: string }>('/enquiries', {
        ...v,
        email: v.email || undefined,
        phone: v.phone || undefined,
        destinationId: v.destinationId || undefined,
        groupSize: v.groupSize || undefined,
        hotelCategory: v.hotelCategory || undefined,
        assignedToId: v.assignedToId || undefined,
        paxCount: v.paxCount ? Number(v.paxCount) : undefined,
        budget: v.budget ? Number(v.budget) : undefined,
      }),
    onSuccess: (e) => {
      toast.success(`Enquiry ${e.code} created`);
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      reset();
      setDup(null);
      onClose();
      nav(`/enquiries/${e.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) return; // shown inline
      toast.error(e);
    },
  });
  const conflict = m.error instanceof ApiError && m.error.status === 409;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New enquiry"
      size="lg"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          {conflict || dup?.openEnquiries.length ? (
            <button className="btn-outline" disabled={m.isPending} onClick={handleSubmit((v) => m.mutate({ ...v, force: true }))}>
              Create anyway
            </button>
          ) : null}
          <button className="btn-primary" disabled={m.isPending} onClick={handleSubmit((v) => m.mutate(v))}>
            {m.isPending ? 'Saving…' : 'Create enquiry'}
          </button>
        </>
      }
    >
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => e.preventDefault()}>
        <Field label="Customer name *" error={formState.errors.name?.message}>
          <Input {...register('name')} autoFocus placeholder="e.g. Rakesh Sharma" />
        </Field>
        <Field label="Mobile / WhatsApp *" error={formState.errors.phone?.message} hint="10-digit Indian mobile, or +country code">
          <Input {...register('phone')} inputMode="tel" placeholder="98XXXXXXXX" />
        </Field>
        {dup && (
          <div className="sm:col-span-2">
            <Notice tone={dup.openEnquiries.length ? 'warn' : 'info'}>
              Existing customer <b>{dup.customer?.name}</b>.
              {dup.openEnquiries.length ? (
                <>
                  {' '}
                  Open enquiries:{' '}
                  {dup.openEnquiries.map((e) => (
                    <Link key={e.id} to={`/enquiries/${e.id}`} className="mr-2 font-semibold underline" onClick={onClose}>
                      {e.code}
                    </Link>
                  ))}
                  — consider updating the open enquiry instead.
                </>
              ) : (
                ' A new enquiry will be linked to this customer.'
              )}
            </Notice>
          </div>
        )}
        <Field label="Email" error={formState.errors.email?.message}>
          <Input {...register('email')} type="email" placeholder="optional" />
        </Field>
        <Field label="City">
          <Input {...register('city')} />
        </Field>
        <Field label="Source">
          <Select {...register('source')} options={Object.entries(SOURCES).filter(([k]) => !['WEBSITE_FORM', 'WHATSAPP_CLICK', 'META_LEAD_AD'].includes(k))} />
        </Field>
        <Field label="Destination">
          <Select {...register('destinationId')} placeholder="Select…" options={(lookups?.destinations ?? []).map((d) => [d.id, d.name] as const)} />
        </Field>
        <Field label="Package / requirement" className="sm:col-span-2">
          <Input {...register('packageInterest')} placeholder="e.g. Char Dham Yatra by helicopter, 5N/6D" />
        </Field>
        <Field label="Travel date" hint='Free text is fine – "May 2026", "15 June"'>
          <Input {...register('travelDateText')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Group">
            <Select {...register('groupSize')} placeholder="—" options={GROUP_SIZES} />
          </Field>
          <Field label="Pax">
            <Input {...register('paxCount')} type="number" min={1} />
          </Field>
        </div>
        <Field label="Departure city">
          <Select {...register('departureCity')} placeholder="—" options={(lookups?.departureCities ?? []).map((d) => [d.name, d.name] as const)} />
        </Field>
        <Field label="Hotel category">
          <Select {...register('hotelCategory')} placeholder="—" options={HOTEL_CATEGORIES} />
        </Field>
        <Field label="Budget (₹, total)">
          <Input {...register('budget')} type="number" min={0} />
        </Field>
        <Field label="Priority">
          <Select {...register('priority')} options={[['LOW', 'Low'], ['MEDIUM', 'Medium'], ['HIGH', 'High'], ['URGENT', 'Urgent']]} />
        </Field>
        {can('enquiry.assign') && user?.role !== 'CONSULTANT' && (
          <Field label="Assign to" hint="Leave empty for automatic assignment">
            <Select {...register('assignedToId')} placeholder="Auto-assign" options={salesUsers(lookups).map((u) => [u.id, u.name] as const)} />
          </Field>
        )}
        <Field label="Special requirements" className="sm:col-span-2">
          <Textarea {...register('specialRequirements')} placeholder="Seniors, wheelchair, VIP darshan, helicopter, food preference…" />
        </Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" {...register('consentMarketing')} className="h-4 w-4 accent-forest" /> Customer agreed to receive offers on WhatsApp / email
        </label>
        {conflict && (
          <div className="sm:col-span-2">
            <Notice tone="warn">{(m.error as Error).message}. Use “Create anyway” only if this is a separate trip.</Notice>
          </div>
        )}
      </form>
    </Modal>
  );
}
