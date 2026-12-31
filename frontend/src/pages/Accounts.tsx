import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Plus, Receipt } from 'lucide-react';
import { api, downloadFile, qs } from '../services/api';
import { useFileViewer } from '../components/files/FileViewer';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Field, Input, Kpi, Loading, Modal, PageHeader, Pagination, Select, Tabs, useToast } from '../components/ui';
import { PaymentStatus, StatusPill } from '../components/StatusChip';
import { date, dateTime, humanize, inr, inr2, isoDate, localDateTimeInput } from '../utils/format';
import { PAYMENT_MODES } from '../utils/labels';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tab = 'collections' | 'outstanding' | 'refunds' | 'payables';

export default function Accounts() {
  const { can } = useAuth();
  const tabs: { key: Tab; label: string }[] = [
    ...(can('payment.read') ? [{ key: 'collections' as Tab, label: 'Collections' }, { key: 'outstanding' as Tab, label: 'Outstanding' }] : []),
    ...(can('refund.manage', 'payment.read') ? [{ key: 'refunds' as Tab, label: 'Refunds' }] : []),
    ...(can('payable.manage', 'supplier.read') ? [{ key: 'payables' as Tab, label: 'Supplier payables' }] : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0]?.key ?? 'collections');
  const [payOpen, setPayOpen] = useState(false);
  return (
    <div>
      <PageHeader
        eyebrow="Business"
        title="Accounts"
        subtitle="Collections, balances, refunds and supplier payments — every change is audited."
        actions={
          can('payment.manage') && (
            <button className="btn-primary btn-sm" onClick={() => setPayOpen(true)}>
              <Plus className="h-4 w-4" /> Record payment
            </button>
          )
        }
      />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'collections' && <Collections />}
      {tab === 'outstanding' && <Outstanding />}
      {tab === 'refunds' && <Refunds />}
      {tab === 'payables' && <Payables />}
      <RecordPaymentModal open={payOpen} onClose={() => setPayOpen(false)} />
    </div>
  );
}

function RecordPaymentModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const bookings = useQuery<any>({ queryKey: ['bookings', 'for-payment'], queryFn: () => api.get('/bookings?pageSize=100'), enabled: open });
  const [bookingId, setBookingId] = useState('');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('UPI');
  const [reference, setReference] = useState('');
  const [paidAt, setPaidAt] = useState(localDateTimeInput(new Date()));
  const [notes, setNotes] = useState('');

  const m = useMutation({
    mutationFn: () =>
      api.post('/accounts/payments', {
        bookingId,
        amount: Number(amount),
        mode,
        reference: reference || undefined,
        paidAt: new Date(paidAt).toISOString(),
        notes: notes || undefined,
      }),
    onSuccess: () => {
      toast.success('Payment recorded');
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      setBookingId('');
      setAmount('');
      setReference('');
      setNotes('');
      onClose();
    },
    onError: toast.error,
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Record payment"
      size="sm"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!bookingId || !(Number(amount) > 0) || m.isPending} onClick={() => m.mutate()}>
            {m.isPending ? 'Saving…' : 'Save payment'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Booking *">
          <Select
            value={bookingId}
            onChange={(e) => setBookingId(e.target.value)}
            placeholder="Select booking…"
            options={(bookings.data?.items ?? []).map((b: any) => [b.id, `${b.code} · ${b.customer?.name} (Bal ${inr(b.balanceAmount)})`] as const)}
          />
        </Field>
        <Field label="Amount (₹) *">
          <Input type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 15000" />
        </Field>
        <Field label="Mode">
          <Select value={mode} onChange={(e) => setMode(e.target.value)} options={PAYMENT_MODES} />
        </Field>
        <Field label="Reference / UTR">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UPI / NEFT / cheque ref" />
        </Field>
        <Field label="Paid at">
          <Input type="datetime-local" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
        </Field>
        <Field label="Notes">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
    </Modal>
  );
}

function Collections() {
  const toast = useToast();
  const viewer = useFileViewer();
  const [from, setFrom] = useState(isoDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1)));
  const [to, setTo] = useState(isoDate(new Date()));
  const [mode, setMode] = useState('');
  const [page, setPage] = useState(1);
  const query = qs({ from, to, mode, page, pageSize: 50 });
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['accounts', 'payments', query], queryFn: () => api.get(`/accounts/payments${query}`) });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input type="date" className="input w-auto" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="text-ink-faint">to</span>
        <input type="date" className="input w-auto" value={to} onChange={(e) => setTo(e.target.value)} />
        <select className="input w-auto" value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="">All modes</option>
          {PAYMENT_MODES.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <button className="btn-outline btn-sm ml-auto" onClick={() => downloadFile(`/accounts/payments${qs({ from, to, mode, format: 'xlsx' })}`).catch(toast.error)}>
          <Download className="h-4 w-4" /> Excel
        </button>
      </div>
      {data && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Collected" value={inr(data.totalAmount)} tone="success" />
          {data.byMode.slice(0, 3).map((m: any) => (
            <Kpi key={m.mode} label={humanize(m.mode)} value={inr(m.amount)} />
          ))}
        </div>
      )}
      <Card bodyClass="p-0">
        <ErrorBox error={error} />
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty title="No payments in this period" />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Date</th>
                    <th>Booking</th>
                    <th>Customer</th>
                    <th>Mode</th>
                    <th>Reference</th>
                    <th className="text-right">Amount</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((p: any) => (
                    <tr key={p.id}>
                      <td className="font-semibold">{p.receiptNo}</td>
                      <td className="whitespace-nowrap text-xs">{dateTime(p.paidAt)}</td>
                      <td>
                        <Link to={`/bookings/${p.booking.id}`} className="text-forest hover:underline dark:text-mint">
                          {p.booking.code}
                        </Link>
                      </td>
                      <td>{p.booking.customer.name}</td>
                      <td className="text-xs">{humanize(p.mode)}</td>
                      <td className="text-xs">{p.reference ?? '—'}</td>
                      <td className="text-right font-semibold">{inr2(p.amount)}</td>
                      <td>
                        <button className="btn-ghost btn-sm !px-2" onClick={() => viewer.open({ name: `Receipt ${p.receiptNo ?? ''}.pdf`, apiPath: `/accounts/payments/${p.id}/receipt.pdf` })} aria-label="Receipt">
                          <Receipt className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

function Outstanding() {
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['accounts', 'outstanding'], queryFn: () => api.get('/bookings?outstanding=true&pageSize=200') });
  const total = (data?.items ?? []).reduce((s: number, b: any) => s + Number(b.balanceAmount), 0);
  return (
    <Card title={`Balance due · ${inr(total)}`} bodyClass="p-0">
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.items.length ? (
        <Empty title="Nothing outstanding" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Booking</th>
                <th>Customer</th>
                <th>Departure</th>
                <th className="text-right">Total</th>
                <th className="text-right">Paid</th>
                <th className="text-right">Balance</th>
                <th>Payment</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((b: any) => {
                const days = Math.ceil((new Date(b.startDate).getTime() - Date.now()) / 86_400_000);
                return (
                  <tr key={b.id}>
                    <td>
                      <Link to={`/bookings/${b.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                        {b.code}
                      </Link>
                    </td>
                    <td>
                      {b.customer.name}
                      <div className="text-[11px] text-ink-faint">{b.customer.phone}</div>
                    </td>
                    <td className={`whitespace-nowrap text-xs ${days <= 15 ? 'font-semibold text-danger' : ''}`}>
                      {date(b.startDate)} <span className="text-ink-faint">({days >= 0 ? `in ${days}d` : 'started'})</span>
                    </td>
                    <td className="text-right">{inr(b.totalAmount)}</td>
                    <td className="text-right">{inr(b.paidAmount)}</td>
                    <td className="text-right font-semibold text-danger">{inr(b.balanceAmount)}</td>
                    <td>
                      <PaymentStatus status={b.paymentStatus} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Refunds() {
  const { can } = useAuth();
  const [status, setStatus] = useState('PENDING');
  const [proc, setProc] = useState<any>(null);
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['accounts', 'refunds', status], queryFn: () => api.get(`/accounts/refunds${qs({ status })}`) });
  return (
    <Card
      bodyClass="p-0"
      title="Refunds"
      actions={
        <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="PENDING">Pending</option>
          <option value="PROCESSED">Processed</option>
          <option value="REJECTED">Rejected</option>
          <option value="">All</option>
        </select>
      }
    >
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <Empty title="No refunds" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Booking</th>
                <th>Customer</th>
                <th>Reason</th>
                <th className="text-right">Charge</th>
                <th className="text-right">Refund</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/bookings/${r.booking.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                      {r.booking.code}
                    </Link>
                  </td>
                  <td>{r.booking.customer.name}</td>
                  <td className="max-w-[240px] truncate text-xs">{r.reason}</td>
                  <td className="text-right">{inr(r.cancellationCharge)}</td>
                  <td className="text-right font-semibold">{inr(r.amount)}</td>
                  <td>
                    <StatusPill status={r.status} />
                    {r.reference && <div className="text-[10px] text-ink-faint">{r.reference}</div>}
                  </td>
                  <td>
                    {r.status === 'PENDING' && can('refund.manage') && (
                      <button className="btn-forest btn-sm" onClick={() => setProc(r)}>
                        Process
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {proc && <ProcessRefund r={proc} onClose={() => setProc(null)} />}
    </Card>
  );
}

function ProcessRefund({ r, onClose }: { r: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ amount: String(r.amount), mode: 'BANK_TRANSFER', reference: '' });
  const m = useMutation({
    mutationFn: (status: 'PROCESSED' | 'REJECTED') => api.post(`/accounts/refunds/${r.id}/process`, status === 'PROCESSED' ? { status, amount: Number(v.amount), mode: v.mode, reference: v.reference } : { status }),
    onSuccess: () => {
      toast.success('Refund updated');
      qc.invalidateQueries({ queryKey: ['accounts'] });
      onClose();
    },
    onError: toast.error,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Refund for ${r.booking.code}`}
      size="sm"
      footer={
        <>
          <button className="btn-ghost text-danger" onClick={() => m.mutate('REJECTED')}>
            Reject
          </button>
          <button className="btn-primary" disabled={!v.reference || m.isPending} onClick={() => m.mutate('PROCESSED')}>
            Mark processed
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Amount (₹)">
          <Input type="number" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />
        </Field>
        <Field label="Mode">
          <Select value={v.mode} onChange={(e) => setV({ ...v, mode: e.target.value })} options={PAYMENT_MODES} />
        </Field>
        <Field label="Reference / UTR *">
          <Input value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

function Payables() {
  const { can } = useAuth();
  const [status, setStatus] = useState('');
  const [pay, setPay] = useState<any>(null);
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['accounts', 'payables', status], queryFn: () => api.get(`/accounts/payables${qs({ status })}`) });
  return (
    <Card
      bodyClass="p-0"
      title={`Supplier payables${data ? ` · outstanding ${inr(data.outstanding)}` : ''}`}
      actions={
        <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Open</option>
          <option value="PAID">Paid</option>
          <option value="OPEN,PARTIALLY_PAID,PAID">All</option>
        </select>
      }
    >
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : !data?.items.length ? (
        <Empty title="No payables" hint="Payables are created when a booking service with a supplier and cost is confirmed." />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Booking / service</th>
                <th>Due</th>
                <th className="text-right">Amount</th>
                <th className="text-right">Paid</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((p: any) => (
                <tr key={p.id}>
                  <td>
                    {p.supplier.name}
                    <div className="text-[10px] text-ink-faint">{humanize(p.supplier.type)}</div>
                  </td>
                  <td className="max-w-[260px]">
                    {p.booking && (
                      <Link to={`/bookings/${p.booking.id}`} className="text-forest hover:underline dark:text-mint">
                        {p.booking.code}
                      </Link>
                    )}
                    <div className="truncate text-xs text-ink-muted">{p.bookingService?.description}</div>
                  </td>
                  <td className="whitespace-nowrap text-xs">{date(p.dueDate)}</td>
                  <td className="text-right">{inr(p.amount)}</td>
                  <td className="text-right">{inr(p.paidAmount)}</td>
                  <td>
                    <StatusPill status={p.status} />
                  </td>
                  <td>
                    {p.status !== 'PAID' && can('payable.manage') && (
                      <button className="btn-forest btn-sm" onClick={() => setPay(p)}>
                        Pay
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pay && <PaySupplier p={pay} onClose={() => setPay(null)} />}
    </Card>
  );
}

function PaySupplier({ p, onClose }: { p: any; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ amount: String(Number(p.amount) - Number(p.paidAmount)), reference: '', paidAt: localDateTimeInput() });
  const m = useMutation({
    mutationFn: () => api.post(`/accounts/payables/${p.id}/pay`, { amount: Number(v.amount), reference: v.reference, paidAt: new Date(v.paidAt).toISOString() }),
    onSuccess: () => {
      toast.success('Supplier payment recorded');
      qc.invalidateQueries({ queryKey: ['accounts'] });
      onClose();
    },
    onError: toast.error,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Pay ${p.supplier.name}`}
      size="sm"
      footer={
        <button className="btn-primary" disabled={!v.reference || !Number(v.amount) || m.isPending} onClick={() => m.mutate()}>
          Record payment
        </button>
      }
    >
      <div className="space-y-3">
        <Field label="Amount (₹)">
          <Input type="number" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />
        </Field>
        <Field label="Reference / UTR *">
          <Input value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} />
        </Field>
        <Field label="Paid on">
          <Input type="datetime-local" value={v.paidAt} onChange={(e) => setV({ ...v, paidAt: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}
