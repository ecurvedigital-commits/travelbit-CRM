import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Ban, CalendarClock, FileText, Megaphone, Pencil, Plus, Receipt, Send, Star, Ticket, Trash2, Users } from 'lucide-react';
import { api } from '../services/api';
import { useFileViewer } from '../components/files/FileViewer';
import { useAuth } from '../contexts/AuthContext';
import { useLookups, opsUsers } from '../hooks/useLookups';
import { Card, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, Select, Stars, Tabs, Textarea, useToast } from '../components/ui';
import { BookingStatus, PaymentStatus, StatusPill } from '../components/StatusChip';
import { SendResult, type SendResultData } from '../components/SendResult';
import { DocumentsPanel, ScheduleFollowUp, Timeline } from '../components/Panels';
import { AutomationStrip } from '../components/AutomationBits';
import { BroadcastModal } from '../components/BroadcastModal';
import { PAYMENT_MODES, SERVICE_TYPES, serviceLabel } from '../utils/labels';
import { date, dateTime, humanize, inr, inr2, isoDate, localDateTimeInput, telLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tab = 'services' | 'payments' | 'travellers' | 'documents' | 'timeline';
const BOOKING_STAGES = ['CONFIRMED', 'VOUCHERED', 'ON_TRIP', 'COMPLETED'] as const;
const NEXT: Record<string, string[]> = {
  CONFIRMED: ['VOUCHERED', 'ON_TRIP'],
  VOUCHERED: ['ON_TRIP', 'CONFIRMED'],
  ON_TRIP: ['COMPLETED', 'VOUCHERED'],
  COMPLETED: ['ON_TRIP', 'CONFIRMED'],
};

export default function BookingDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const viewer = useFileViewer();
  const qc = useQueryClient();
  const { data: lookups } = useLookups();
  const [tab, setTab] = useState<Tab>('services');
  const [modal, setModal] = useState<null | 'cancel' | 'edit' | 'send' | 'follow' | 'vouchers'>(null);
  const key = ['booking', id];
  const { data: b, isLoading, error } = useQuery<any>({ queryKey: key, queryFn: () => api.get(`/bookings/${id}`) });
  const inv = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['bookings'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
    qc.invalidateQueries({ queryKey: ['reports'] });
    qc.invalidateQueries({ queryKey: ['accounts'] });
    qc.invalidateQueries({ queryKey: ['enquiries'] });
  };

  const status = useMutation({ mutationFn: (s: string) => api.post(`/bookings/${id}/status`, { status: s }), onSuccess: () => (toast.success('Status updated'), inv()), onError: toast.error });
  const vouchers = useMutation({ mutationFn: () => api.post(`/bookings/${id}/vouchers`), onSuccess: () => (toast.success('Vouchers issued'), inv()), onError: toast.error });
  const review = useMutation({ mutationFn: () => api.post(`/reviews/request/${id}`), onSuccess: () => (toast.success('Feedback request prepared'), inv()), onError: toast.error });
  const ops = useMutation({ mutationFn: (opsUserId: string | null) => api.patch(`/bookings/${id}`, { opsUserId }), onSuccess: () => (toast.success('Operations owner updated'), inv()), onError: toast.error });

  if (isLoading) return <Loading />;
  if (error || !b) return <ErrorBox error={error ?? new Error('Not found')} />;
  const manage = can('booking.manage', 'booking.operations');
  const closed = ['CANCELLED', 'REFUNDED'].includes(b.status);

  return (
    <div>
      <Link to="/bookings" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-forest">
        <ArrowLeft className="h-4 w-4" /> Bookings
      </Link>
      <div className="card mb-5 p-4 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow-saffron">{b.code}</span>
              <BookingStatus status={b.status} />
              <PaymentStatus status={b.paymentStatus} />
            </div>
            <h1 className="mt-1 text-2xl font-extrabold">{b.title}</h1>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-muted">
              <Link to={`/customers/${b.customer.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                {b.customer.name}
              </Link>
              {b.customer.phone && <a href={telLink(b.customer.phone)}>{b.customer.phone}</a>}
              <span>
                {date(b.startDate)} → {date(b.endDate)}
              </span>
              <span>{b.paxCount} pax</span>
              {b.enquiry && (
                <Link to={`/enquiries/${b.enquiry.id}`} className="hover:underline">
                  {b.enquiry.code}
                </Link>
              )}
              {b.quotation && (
                <Link to={`/quotations/${b.quotation.id}`} className="hover:underline">
                  {b.quotation.code} v{b.quotation.version}
                </Link>
              )}
            </div>
            {b.status === 'CANCELLED' && (
              <div className="mt-2 text-sm text-danger">
                Cancelled {date(b.cancelledAt)} – {b.cancellationReason} (charge {inr(b.cancellationCharge)})
              </div>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Money
              label="Total"
              v={b.totalAmount}
              onEdit={can('booking.manage', 'payment.manage') && !closed ? () => setModal('edit') : undefined}
            />
            <Money label="Paid" v={Number(b.paidAmount) - Number(b.refundedAmount)} tone="text-success" />
            <Money label="Balance" v={b.balanceAmount} tone={Number(b.balanceAmount) > 0 ? 'text-danger' : ''} />
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-ink-line pt-4 dark:border-navy-600">
          {manage &&
            !closed &&
            (NEXT[b.status] ?? []).map((s) => (
              <button key={s} className="btn-forest btn-sm" disabled={status.isPending} onClick={() => status.mutate(s)}>
                Mark {humanize(s).toLowerCase()}
              </button>
            ))}
          {manage && !closed && (
            <select
              aria-label="Change booking status"
              className="input !w-auto !py-1.5 text-xs font-semibold"
              value={b.status}
              disabled={status.isPending}
              onChange={(e) => {
                if (e.target.value !== b.status) status.mutate(e.target.value);
              }}
            >
              {BOOKING_STAGES.map((st) => (
                <option key={st} value={st}>
                  Status: {humanize(st)}
                </option>
              ))}
            </select>
          )}
          {can('booking.operations') && !closed && (
            <button className="btn-outline btn-sm" onClick={() => setModal('vouchers')}>
              <Ticket className="h-4 w-4" /> Issue vouchers
            </button>
          )}
          <button className="btn-outline btn-sm" onClick={() => viewer.open({ name: `Voucher ${b.code}.pdf`, apiPath: `/bookings/${id}/voucher.pdf` })}>
            <FileText className="h-4 w-4" /> Voucher PDF
          </button>
          {manage && (
            <button className="btn-wa btn-sm" onClick={() => setModal('send')}>
              <Send className="h-4 w-4" /> Send documents
            </button>
          )}
          {can('followup.manage') && (
            <button className="btn-outline btn-sm" onClick={() => setModal('follow')}>
              <CalendarClock className="h-4 w-4" /> Follow-up
            </button>
          )}
          {manage && (
            <button className="btn-outline btn-sm" onClick={() => setModal('edit')}>
              <Pencil className="h-4 w-4" /> Edit details
            </button>
          )}
          {b.status === 'COMPLETED' && !b.review && can('booking.manage', 'booking.operations', 'review.manage') && (
            <button className="btn-outline btn-sm" onClick={() => review.mutate()}>
              <Star className="h-4 w-4" /> Request feedback
            </button>
          )}
          {can('booking.manage') && !closed && (
            <button className="btn-ghost btn-sm ml-auto text-danger" onClick={() => setModal('cancel')}>
              <Ban className="h-4 w-4" /> Cancel booking
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[1fr_320px]">
        <div className="min-w-0">
          <Tabs<Tab>
            value={tab}
            onChange={setTab}
            tabs={[
              { key: 'services', label: 'Services', count: b.services.length },
              { key: 'payments', label: 'Payments', count: b.payments.length },
              { key: 'travellers', label: 'Travellers', count: b.travellers.length },
              { key: 'documents', label: 'Documents', count: b.documents.length },
              { key: 'timeline', label: 'Timeline' },
            ]}
          />
          {tab === 'services' && <Services b={b} />}
          {tab === 'payments' && <Payments b={b} />}
          {tab === 'travellers' && <Travellers b={b} />}
          {tab === 'documents' && (
            <Card>
              <DocumentsPanel docs={b.documents} link={{ bookingId: b.id, customerId: b.customerId }} invalidate={key} />
            </Card>
          )}
          {tab === 'timeline' && (
            <Card>
              <Timeline activities={b.activities} />
            </Card>
          )}
        </div>
        <div className="space-y-5">
          <AutomationStrip url={`/bookings/${b.id}/automations`} queryKey={['booking-automations', b.id]} title="Trip automations" />
          <BookingAlertButton b={b} />
          <Card title="Trip details">
            <dl className="space-y-2 text-sm">
              <Row k="Consultant" v={b.consultant?.name} />
              <div>
                <dt className="text-xs text-ink-muted">Operations owner</dt>
                <select className="input mt-1" value={b.opsUserId ?? ''} disabled={!manage} onChange={(e) => ops.mutate(e.target.value || null)}>
                  <option value="">Unassigned</option>
                  {opsUsers(lookups).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
              <Row k="Balance due by" v={b.balanceDueDate ? date(b.balanceDueDate) : Number(b.balanceAmount) > 0 ? `${date(new Date(new Date(b.startDate).getTime() - 15 * 86_400_000))} (default: 15 days before travel)` : null} />
              <Row k="Departure city" v={b.departureCity} />
              <Row k="Pickup" v={[b.pickupTime, b.pickupPoint].filter(Boolean).join(' · ')} />
              <Row k="Emergency contact" v={[b.emergencyContactName, b.emergencyContactPhone].filter(Boolean).join(' · ')} />
              {b.notes && <Row k="Notes" v={b.notes} />}
            </dl>
          </Card>
          {b.review && (
            <Card title="Customer feedback">
              {b.review.submittedAt ? (
                <>
                  <Stars value={b.review.rating} />
                  <p className="mt-2 text-sm">{b.review.comment}</p>
                </>
              ) : (
                <div className="text-sm text-ink-muted">Requested {date(b.review.requestedAt)} – awaiting response.</div>
              )}
            </Card>
          )}
        </div>
      </div>

      {modal === 'cancel' && <CancelBooking b={b} onClose={() => setModal(null)} />}
      {modal === 'edit' && <EditBooking b={b} onClose={() => setModal(null)} />}
      {modal === 'send' && <SendDocs b={b} onClose={() => setModal(null)} />}
      {modal === 'vouchers' && (
        <VouchersModal
          b={b}
          issuing={vouchers.isPending}
          onIssue={() => vouchers.mutate()}
          onRevertStatus={manage && b.status !== 'CONFIRMED' ? () => status.mutate('CONFIRMED') : undefined}
          onSend={() => setModal('send')}
          onGoServices={() => {
            setModal(null);
            setTab('services');
          }}
          onClose={() => setModal(null)}
        />
      )}
      <ScheduleFollowUp open={modal === 'follow'} onClose={() => setModal(null)} bookingId={b.id} invalidate={key} />
    </div>
  );
}

const Money = ({ label, v, tone = '', onEdit }: { label: string; v: unknown; tone?: string; onEdit?: () => void }) => (
  <div className="rounded-xl bg-slate-50 px-3 py-2">
    <div className="flex items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wider text-ink-muted">
      <span>{label}</span>
      {onEdit && (
        <button type="button" onClick={onEdit} className="rounded p-0.5 text-forest hover:bg-mint-soft" title={`Edit ${label.toLowerCase()}`} aria-label={`Edit ${label.toLowerCase()}`}>
          <Pencil className="h-2.5 w-2.5" />
        </button>
      )}
    </div>
    <div className={`font-display text-base font-extrabold sm:text-lg ${tone || 'text-ink'}`}>{inr(Number(v))}</div>
  </div>
);
const Row = ({ k, v }: { k: string; v?: string | null }) => (
  <div>
    <dt className="text-xs text-ink-muted">{k}</dt>
    <dd>{v || '—'}</dd>
  </div>
);

function Services({ b }: { b: any }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<any | null>(null);
  const manage = can('booking.operations', 'booking.manage');
  const del = useMutation({ mutationFn: (sid: string) => api.del(`/bookings/${b.id}/services/${sid}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['booking', b.id] }), onError: toast.error });
  const requestSupplier = useMutation({
    mutationFn: (sid: string) => api.post<{ status: string; summary: string }>(`/bookings/${b.id}/services/${sid}/request-supplier`, {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
      qc.invalidateQueries({ queryKey: ['booking-automations', b.id] });
      if (r.status === 'DONE' || r.status === 'DRY_RUN') toast.success(r.summary);
      else toast.info(r.summary);
    },
    onError: toast.error,
  });
  const pending = b.services.filter((s: any) => s.status !== 'CONFIRMED' && s.status !== 'CANCELLED').length;
  return (
    <Card
      title="Services"
      bodyClass="p-0"
      actions={
        manage && (
          <button className="btn-primary btn-sm" onClick={() => setEdit({})}>
            <Plus className="h-4 w-4" /> Add service
          </button>
        )
      }
    >
      {pending > 0 && (
        <div className="px-4 pt-3">
          <Notice tone="warn">{pending} service(s) not confirmed yet. Vouchers can be issued once everything is confirmed.</Notice>
        </div>
      )}
      {!b.services.length ? (
        <Empty title="No services" hint="Add hotels, vehicle, helicopter, darshan passes, guide, houseboat…" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Day</th>
                <th>Service</th>
                <th>Supplier</th>
                <th>Confirmation</th>
                <th className="text-right">Cost</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {b.services.map((s: any) => (
                <tr key={s.id}>
                  <td className="whitespace-nowrap text-xs">
                    {s.dayNumber ? `Day ${s.dayNumber}` : '—'}
                    <div className="text-ink-faint">{s.serviceDate ? date(s.serviceDate) : ''}</div>
                  </td>
                  <td className="max-w-[260px]">
                    <div className="text-[11px] font-bold uppercase text-ink-muted">{serviceLabel(s.type)}</div>
                    <div className="truncate">{s.description}</div>
                    {(s.vehicleNo || s.driverName) && (
                      <div className="text-xs text-ink-faint">
                        {s.vehicleNo} {s.driverName} {s.driverPhone}
                      </div>
                    )}
                    {s.slotTime && <div className="text-xs text-ink-faint">Slot {s.slotTime}</div>}
                  </td>
                  <td className="text-xs">
                    {s.supplier?.name ?? '—'}
                    {s.supplierConfirmedAt ? (
                      <div className="text-emerald-700">Confirmed {date(s.supplierConfirmedAt)}</div>
                    ) : s.supplierRequestedAt ? (
                      <div className="text-amber-700">Requested {dateTime(s.supplierRequestedAt)}</div>
                    ) : null}
                    {manage && s.supplierId && s.status !== 'CONFIRMED' && s.status !== 'CANCELLED' && (
                      <button className="mt-0.5 block font-semibold text-forest hover:underline disabled:opacity-50 dark:text-mint" disabled={requestSupplier.isPending} onClick={() => requestSupplier.mutate(s.id)}>
                        {s.supplierRequestedAt ? 'Send request again' : 'Request from supplier'}
                      </button>
                    )}
                  </td>
                  <td className="text-xs">
                    {s.confirmationNo ?? '—'}
                    {s.voucherNo && <div className="text-ink-faint">Voucher {s.voucherNo}</div>}
                  </td>
                  <td className="text-right">{inr(s.costAmount)}</td>
                  <td>
                    <StatusPill status={s.status} />
                  </td>
                  <td className="whitespace-nowrap">
                    {manage && (
                      <>
                        <button className="btn-ghost btn-sm !px-2" onClick={() => setEdit(s)} aria-label="Edit">
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button className="btn-ghost btn-sm !px-2 text-danger" onClick={() => confirm('Remove this service?') && del.mutate(s.id)} aria-label="Delete">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <ServiceForm b={b} s={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function ServiceForm({ b, s, onClose }: { b: any; s: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const suppliers = useQuery<any[]>({ queryKey: ['suppliers'], queryFn: () => api.get('/suppliers'), enabled: can('supplier.read') });
  const [v, setV] = useState({
    type: s.type ?? 'HOTEL',
    description: s.description ?? '',
    supplierId: s.supplierId ?? '',
    dayNumber: s.dayNumber ?? '',
    serviceDate: isoDate(s.serviceDate),
    endDate: isoDate(s.endDate),
    location: s.location ?? '',
    confirmationNo: s.confirmationNo ?? '',
    status: s.status ?? 'PENDING',
    costAmount: s.costAmount ?? 0,
    driverName: s.driverName ?? '',
    driverPhone: s.driverPhone ?? '',
    vehicleNo: s.vehicleNo ?? '',
    slotTime: s.slotTime ?? '',
    notes: s.notes ?? '',
  });
  const nul = (x: string | number) => (x === '' ? null : x);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...v,
        supplierId: nul(v.supplierId),
        dayNumber: v.dayNumber === '' ? null : Number(v.dayNumber),
        serviceDate: nul(v.serviceDate),
        endDate: nul(v.endDate),
        location: nul(v.location),
        confirmationNo: nul(v.confirmationNo),
        costAmount: Number(v.costAmount),
        driverName: nul(v.driverName),
        driverPhone: nul(v.driverPhone),
        vehicleNo: nul(v.vehicleNo),
        slotTime: nul(v.slotTime),
        notes: nul(v.notes),
      };
      return s.id ? api.patch(`/bookings/${b.id}/services/${s.id}`, body) : api.post(`/bookings/${b.id}/services`, body);
    },
    onSuccess: () => {
      toast.success('Service saved');
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: keyof typeof v) => ({ value: v[k] as string, onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  const transport = v.type === 'TRANSPORT';
  return (
    <Modal
      open
      onClose={onClose}
      title={s.id ? 'Edit service' : 'Add service'}
      size="lg"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!v.description || save.isPending} onClick={() => save.mutate()}>
            Save
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Type">
          <Select {...f('type')} options={SERVICE_TYPES} />
        </Field>
        <Field label="Description *" className="sm:col-span-2">
          <Input {...f('description')} placeholder="e.g. Hotel Shivlok, Guptkashi – 2 rooms, 1 night" />
        </Field>
        <Field label="Supplier">
          {suppliers.data ? <Select {...f('supplierId')} placeholder="—" options={suppliers.data.map((x) => [x.id, x.name] as const)} /> : <Input disabled value="Not permitted" />}
        </Field>
        <Field label="Day #">
          <Input type="number" min={1} {...f('dayNumber')} />
        </Field>
        <Field label="Status">
          <Select {...f('status')} options={[['PENDING', 'Pending'], ['REQUESTED', 'Requested'], ['CONFIRMED', 'Confirmed'], ['CANCELLED', 'Cancelled']]} />
        </Field>
        <Field label="Service date">
          <Input type="date" {...f('serviceDate')} />
        </Field>
        <Field label="End date">
          <Input type="date" {...f('endDate')} />
        </Field>
        <Field label="Cost (₹)" hint="Creates a supplier payable when confirmed">
          <Input type="number" min={0} {...f('costAmount')} />
        </Field>
        <Field label="Location">
          <Input {...f('location')} />
        </Field>
        <Field label="Confirmation no.">
          <Input {...f('confirmationNo')} />
        </Field>
        <Field label="Slot time" hint="Helicopter / darshan slot">
          <Input {...f('slotTime')} />
        </Field>
        {transport && (
          <>
            <Field label="Vehicle no.">
              <Input {...f('vehicleNo')} />
            </Field>
            <Field label="Driver name">
              <Input {...f('driverName')} />
            </Field>
            <Field label="Driver phone">
              <Input {...f('driverPhone')} />
            </Field>
          </>
        )}
        <Field label="Notes" className="sm:col-span-3">
          <Textarea {...f('notes')} />
        </Field>
      </div>
    </Modal>
  );
}

function Payments({ b }: { b: any }) {
  const { can } = useAuth();
  const toast = useToast();
  const viewer = useFileViewer();
  const qc = useQueryClient();
  const [pay, setPay] = useState(false);
  const inv = () => qc.invalidateQueries({ queryKey: ['booking', b.id] });
  const voidP = useMutation({ mutationFn: (v: { id: string; reason: string }) => api.post(`/accounts/payments/${v.id}/void`, { reason: v.reason }), onSuccess: () => (toast.success('Payment voided'), inv()), onError: toast.error });
  const invoice = useMutation({ mutationFn: () => api.post('/accounts/invoices', { bookingId: b.id }), onSuccess: () => (toast.success('GST invoice issued'), inv()), onError: toast.error });
  const closed = ['CANCELLED', 'REFUNDED'].includes(b.status);
  return (
    <div className="space-y-5">
      <Card
        title="Payments received"
        bodyClass="p-0"
        actions={
          <>
            {can('payment.manage') && !closed && Number(b.balanceAmount) > 0 && (
              <button className="btn-primary btn-sm" onClick={() => setPay(true)}>
                <Plus className="h-4 w-4" /> Record payment
              </button>
            )}
          </>
        }
      >
        {!b.payments.length ? (
          <Empty title="No payments yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Date</th>
                  <th>Mode</th>
                  <th>Reference</th>
                  <th className="text-right">Amount</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {b.payments.map((p: any) => (
                  <tr key={p.id} className={p.isVoid ? 'opacity-50 line-through' : ''}>
                    <td className="font-semibold">{p.receiptNo}</td>
                    <td className="whitespace-nowrap text-xs">{dateTime(p.paidAt)}</td>
                    <td className="text-xs">{humanize(p.mode)}</td>
                    <td className="text-xs">{p.reference ?? '—'}</td>
                    <td className="text-right font-semibold">{inr2(p.amount)}</td>
                    <td className="whitespace-nowrap">
                      {!p.isVoid && (
                        <>
                          <button className="btn-ghost btn-sm !px-2" onClick={() => viewer.open({ name: `Receipt ${p.receiptNo ?? ''}.pdf`, apiPath: `/accounts/payments/${p.id}/receipt.pdf` })} aria-label="Receipt">
                            <Receipt className="h-4 w-4" />
                          </button>
                          {can('payment.manage') && (
                            <button
                              className="btn-ghost btn-sm text-danger"
                              onClick={() => {
                                const reason = prompt('Reason for voiding this payment (audited):');
                                if (reason && reason.trim().length >= 3) voidP.mutate({ id: p.id, reason });
                              }}
                            >
                              Void
                            </button>
                          )}
                        </>
                      )}
                      {p.isVoid && <span className="text-xs no-underline">Void: {p.voidReason}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {!!b.refunds.length && (
        <Card title="Refunds" bodyClass="p-0">
          <ul className="divide-y divide-ink-line dark:divide-navy-600">
            {b.refunds.map((r: any) => (
              <li key={r.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                <span>
                  {inr(r.amount)} <span className="text-xs text-ink-faint">· charge {inr(r.cancellationCharge)} · {r.reason}</span>
                </span>
                <StatusPill status={r.status} />
              </li>
            ))}
          </ul>
          <div className="px-4 py-2 text-xs text-ink-muted">Refunds are processed by Accounts under Accounts → Refunds.</div>
        </Card>
      )}

      <Card
        title="GST invoice"
        actions={
          can('invoice.manage') &&
          !b.invoices.some((i: any) => !i.isCancelled) && (
            <button className="btn-outline btn-sm" disabled={invoice.isPending} onClick={() => invoice.mutate()}>
              Issue invoice
            </button>
          )
        }
      >
        {!b.invoices.length ? (
          <div className="text-sm text-ink-muted">No invoice issued.</div>
        ) : (
          b.invoices.map((i: any) => (
            <div key={i.id} className="flex items-center justify-between gap-2 text-sm">
              <span className={i.isCancelled ? 'line-through opacity-60' : ''}>
                <b>{i.number}</b> · {inr2(i.total)} · {date(i.issuedAt)}
              </span>
              {!i.isCancelled && (
                <button className="btn-ghost btn-sm" onClick={() => viewer.open({ name: `Invoice ${i.number}.pdf`, apiPath: `/accounts/invoices/${i.id}/pdf` })}>
                  <FileText className="h-4 w-4" /> PDF
                </button>
              )}
            </div>
          ))
        )}
      </Card>
      {pay && <RecordPayment b={b} onClose={() => setPay(false)} />}
    </div>
  );
}

export function RecordPayment({ b, onClose }: { b: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ amount: String(b.balanceAmount ?? ''), mode: 'UPI', reference: '', paidAt: localDateTimeInput(), notes: '' });
  const m = useMutation({
    mutationFn: () => api.post('/accounts/payments', { bookingId: b.id, amount: Number(v.amount), mode: v.mode, reference: v.reference || null, paidAt: new Date(v.paidAt).toISOString(), notes: v.notes || null }),
    onSuccess: () => {
      toast.success('Payment recorded – receipt generated');
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
      qc.invalidateQueries({ queryKey: ['accounts'] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: keyof typeof v) => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Record payment · ${b.code}`}
      size="sm"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!Number(v.amount) || (v.mode !== 'CASH' && !v.reference) || m.isPending} onClick={() => m.mutate()}>
            Save payment
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="text-sm text-ink-muted">Balance due: {inr2(b.balanceAmount)}</div>
        <Field label="Amount (₹)">
          <Input type="number" min={1} step="any" {...f('amount')} />
        </Field>
        <Field label="Mode">
          <Select {...f('mode')} options={PAYMENT_MODES} />
        </Field>
        <Field label={v.mode === 'CASH' ? 'Reference (optional)' : 'Reference / UTR *'}>
          <Input {...f('reference')} />
        </Field>
        <Field label="Received on">
          <Input type="datetime-local" {...f('paidAt')} />
        </Field>
        <Field label="Notes">
          <Input {...f('notes')} />
        </Field>
      </div>
    </Modal>
  );
}

function Travellers({ b }: { b: any }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const all: any[] = b.customer.travellers;
  const [sel, setSel] = useState<string[]>(b.travellers.map((t: any) => t.travellerId));
  const save = useMutation({ mutationFn: () => api.put(`/bookings/${b.id}/travellers`, { travellerIds: sel }), onSuccess: () => (toast.success('Travellers updated'), qc.invalidateQueries({ queryKey: ['booking', b.id] })), onError: toast.error });
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Users className="h-4 w-4" /> Travellers
        </span>
      }
      actions={
        can('booking.manage', 'booking.operations') && (
          <button className="btn-forest btn-sm" disabled={save.isPending} onClick={() => save.mutate()}>
            Save selection
          </button>
        )
      }
    >
      {!all.length ? (
        <Empty
          title="No travellers saved for this customer"
          action={
            <Link to={`/customers/${b.customer.id}`} className="btn-outline btn-sm">
              Add travellers on the customer profile
            </Link>
          }
        />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {all.map((t) => (
            <label key={t.id} className="flex items-start gap-2 rounded-xl border border-ink-line p-3 text-sm dark:border-navy-600">
              <input type="checkbox" className="mt-1 accent-forest" checked={sel.includes(t.id)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, t.id] : s.filter((x) => x !== t.id)))} />
              <span>
                <b>{t.name}</b> {t.age ? `· ${t.age}y` : ''} {t.gender ? `· ${t.gender}` : ''}
                <span className="block text-xs text-ink-faint">
                  {t.idType ? `${t.idType} ••${t.idNumberLast4 ?? ''}` : 'No ID on file'} {t.mealPreference ? `· ${t.mealPreference}` : ''}
                </span>
                {t.medicalNotes && <span className="block text-xs text-danger">{t.medicalNotes}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
    </Card>
  );
}

function CancelBooking({ b, onClose }: { b: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [nonRefundable, setNR] = useState('0');
  const [override, setOverride] = useState('');
  const preview = useQuery<any>({ queryKey: ['cancel-preview', b.id, nonRefundable], queryFn: () => api.get(`/bookings/${b.id}/cancellation-preview?nonRefundable=${Number(nonRefundable) || 0}`) });
  const m = useMutation({
    mutationFn: () => api.post<any>(`/bookings/${b.id}/cancel`, { reason, nonRefundable: Number(nonRefundable) || 0, chargeOverride: override === '' ? undefined : Number(override) }),
    onSuccess: (r) => {
      toast.success(`Booking cancelled. Refundable ${inr(r.refundable)}`);
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
      onClose();
    },
    onError: toast.error,
  });
  const charge = override === '' ? preview.data?.charge : Number(override);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Cancel ${b.code}`}
      size="sm"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Keep booking
          </button>
          <button className="btn-danger" disabled={reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>
            Cancel booking
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {preview.data && (
          <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-navy-700">
            <div>
              {preview.data.daysBefore} days before departure → <b>{preview.data.chargePct}%</b> slab
            </div>
            <div>Charge: {inr(charge)}</div>
            <div>Paid so far: {inr(Number(b.paidAmount))}</div>
            <div className="font-semibold">Refundable: {inr(Math.max(0, Number(b.paidAmount) - (charge ?? 0)))}</div>
          </div>
        )}
        <Field label="Non-refundable components (₹)" hint="Helicopter tickets, darshan passes, flights – charged at actuals">
          <Input type="number" min={0} value={nonRefundable} onChange={(e) => setNR(e.target.value)} />
        </Field>
        <Field label="Override charge (₹)" hint="Optional; overrides are audited">
          <Input type="number" min={0} value={override} onChange={(e) => setOverride(e.target.value)} />
        </Field>
        <Field label="Reason *">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function EditBooking({ b, onClose }: { b: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const [v, setV] = useState({
    title: b.title,
    startDate: isoDate(b.startDate),
    endDate: isoDate(b.endDate),
    paxCount: String(b.paxCount),
    departureCity: b.departureCity ?? '',
    pickupPoint: b.pickupPoint ?? '',
    pickupTime: b.pickupTime ?? '',
    emergencyContactName: b.emergencyContactName ?? '',
    emergencyContactPhone: b.emergencyContactPhone ?? '',
    notes: b.notes ?? '',
    totalAmount: String(b.totalAmount),
    balanceDueDate: b.balanceDueDate ? isoDate(b.balanceDueDate) : '',
  });
  const n = (x: string) => x || null;
  const m = useMutation({
    mutationFn: () =>
      api.patch(`/bookings/${b.id}`, {
        title: v.title,
        startDate: v.startDate,
        endDate: v.endDate,
        paxCount: Number(v.paxCount),
        departureCity: n(v.departureCity),
        pickupPoint: n(v.pickupPoint),
        pickupTime: n(v.pickupTime),
        emergencyContactName: n(v.emergencyContactName),
        emergencyContactPhone: n(v.emergencyContactPhone),
        notes: n(v.notes),
        balanceDueDate: n(v.balanceDueDate),
        ...(can('booking.manage', 'payment.manage') && Number(v.totalAmount) !== Number(b.totalAmount) ? { totalAmount: Number(v.totalAmount) } : {}),
      }),
    onSuccess: () => {
      toast.success('Booking updated');
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['accounts'] });
      onClose();
    },
    onError: toast.error,
  });
  const f = (k: keyof typeof v) => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit booking"
      size="lg"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>
            Save
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Tour title" className="sm:col-span-2">
          <Input {...f('title')} />
        </Field>
        <Field label="Start date">
          <Input type="date" {...f('startDate')} />
        </Field>
        <Field label="End date">
          <Input type="date" {...f('endDate')} />
        </Field>
        <Field label="Pax">
          <Input type="number" min={1} {...f('paxCount')} />
        </Field>
        <Field label="Departure city">
          <Input {...f('departureCity')} />
        </Field>
        <Field label="Pickup point">
          <Input {...f('pickupPoint')} />
        </Field>
        <Field label="Pickup time">
          <Input {...f('pickupTime')} />
        </Field>
        <Field label="Emergency contact">
          <Input {...f('emergencyContactName')} />
        </Field>
        <Field label="Emergency phone">
          <Input {...f('emergencyContactPhone')} />
        </Field>
        <Field label="Balance due by" hint="Payment reminders count down to this date (default: 15 days before travel).">
          <Input type="date" {...f('balanceDueDate')} />
        </Field>
        {can('booking.manage', 'payment.manage') && (
          <Field label="Total amount (₹)" hint="Changes are audited">
            <Input type="number" {...f('totalAmount')} />
          </Field>
        )}
        <Field label="Internal notes" className="sm:col-span-2">
          <Textarea {...f('notes')} />
        </Field>
      </div>
    </Modal>
  );
}

function SendDocs({ b, onClose }: { b: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [channel, setChannel] = useState('WHATSAPP');
  const [document, setDocument] = useState('voucher');
  const [message, setMessage] = useState('');
  const [res, setRes] = useState<SendResultData | null>(null);
  const m = useMutation({
    mutationFn: () => api.post<SendResultData>(`/bookings/${b.id}/send-documents`, { channel, document, message: message || undefined }),
    onSuccess: (r) => {
      setRes(r);
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
    },
    onError: toast.error,
  });
  return (
    <Modal open onClose={onClose} title="Send documents to customer" size="sm">
      <div className="space-y-3">
        <Field label="Document">
          <Select value={document} onChange={(e) => setDocument(e.target.value)} options={[['voucher', 'Vouchers (PDF)'], ['itinerary', 'Itinerary / quotation (PDF)']]} />
        </Field>
        <Field label="Channel">
          <Select value={channel} onChange={(e) => setChannel(e.target.value)} options={[['WHATSAPP', 'WhatsApp'], ['EMAIL', 'Email']]} />
        </Field>
        <Field label="Message" hint="Leave empty to use the template">
          <Textarea value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        <button className="btn-wa w-full" disabled={m.isPending} onClick={() => m.mutate()}>
          <Send className="h-4 w-4" /> Send
        </button>
        <SendResult result={res} label="Document" />
      </div>
    </Modal>
  );
}

function VouchersModal({
  b,
  issuing,
  onIssue,
  onRevertStatus,
  onSend,
  onGoServices,
  onClose,
}: {
  b: any;
  issuing: boolean;
  onIssue: () => void;
  onRevertStatus?: () => void;
  onSend: () => void;
  onGoServices: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const viewer = useFileViewer();
  const qc = useQueryClient();
  const activeServices = (b.services ?? []).filter((s: any) => s.status !== 'CANCELLED');
  const pendingServices = activeServices.filter((s: any) => s.status !== 'CONFIRMED');
  const issuedCount = activeServices.filter((s: any) => !!s.voucherNo).length;

  const confirmAll = useMutation({
    mutationFn: async () => {
      for (const s of pendingServices) {
        await api.patch(`/bookings/${b.id}/services/${s.id}`, { status: 'CONFIRMED' });
      }
    },
    onSuccess: () => {
      toast.success('All services marked Confirmed');
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
    },
    onError: toast.error,
  });

  return (
    <Modal open onClose={onClose} title="Vouchers & Service Details" size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-navy-700">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-ink dark:text-white">{b.code}</span>
            <BookingStatus status={b.status} />
            <span className="text-ink-muted">
              {issuedCount}/{activeServices.length} service vouchers issued
            </span>
          </div>
          {onRevertStatus && (
            <button type="button" className="btn-outline btn-sm" onClick={onRevertStatus}>
              Back to Confirmed
            </button>
          )}
        </div>

        {!activeServices.length ? (
          <Notice tone="warn">
            No services added yet. Add services (Hotel, Cab, Flight, Sightseeing, etc.) in the <b>Services</b> tab first, then issue vouchers.
            <div className="mt-2">
              <button type="button" className="btn-primary btn-sm" onClick={onGoServices}>
                Open Services tab
              </button>
            </div>
          </Notice>
        ) : (
          <div className="divide-y divide-ink-line rounded-xl border border-ink-line dark:divide-navy-600 dark:border-navy-600">
            {activeServices.map((s: any) => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-mint-soft px-2 py-0.5 text-[11px] font-bold uppercase text-forest">
                      {serviceLabel(s.type)}
                    </span>
                    <span className="font-semibold text-ink dark:text-white">{s.title}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-ink-muted">
                    {s.supplier?.name ? `Supplier: ${s.supplier.name} · ` : ''}
                    {s.confirmationNo ? `Conf#: ${s.confirmationNo} · ` : ''}
                    {s.voucherNo ? <span className="font-semibold text-forest">Voucher: {s.voucherNo}</span> : 'Voucher not issued yet'}
                  </div>
                </div>
                <StatusPill status={s.status} />
              </div>
            ))}
          </div>
        )}

        {pendingServices.length > 0 && (
          <Notice tone="warn">
            {pendingServices.length} service(s) are not Confirmed yet. Confirm them before issuing vouchers.
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="btn-forest btn-sm" disabled={confirmAll.isPending} onClick={() => confirmAll.mutate()}>
                {confirmAll.isPending ? 'Confirming…' : `Confirm all (${pendingServices.length})`}
              </button>
              <button type="button" className="btn-outline btn-sm" onClick={onGoServices}>
                Manage in Services tab
              </button>
            </div>
          </Notice>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-line pt-3 dark:border-navy-600">
          <button type="button" className="btn-outline btn-sm" onClick={() => viewer.open({ name: `Voucher ${b.code}.pdf`, apiPath: `/bookings/${b.id}/voucher.pdf` })}>
            <FileText className="h-4 w-4" /> Voucher PDF
          </button>
          <button type="button" className="btn-wa btn-sm" onClick={onSend}>
            <Send className="h-4 w-4" /> Send Voucher
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={issuing || !activeServices.length || pendingServices.length > 0}
            onClick={onIssue}
          >
            <Ticket className="h-4 w-4" /> {issuing ? 'Issuing…' : issuedCount === activeServices.length && activeServices.length > 0 ? 'Re-sync Vouchers' : 'Issue Vouchers & Mark Vouchered'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function BookingAlertButton({ b }: { b: any }) {
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  if (!can('automation.manage', 'booking.operations') || ['CANCELLED', 'COMPLETED'].includes(b.status)) return null;
  return (
    <>
      <button className="btn-outline btn-sm w-full" onClick={() => setOpen(true)}>
        <Megaphone className="h-4 w-4" /> Send alert to this traveller
      </button>
      {open && <BroadcastModal filter={{ bookingIds: [b.id] }} onClose={() => setOpen(false)} />}
    </>
  );
}
