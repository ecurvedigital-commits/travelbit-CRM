import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download, Megaphone, Plus } from 'lucide-react';
import { api, downloadFile, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { CreateBookingModal } from '../components/CreateBookingModal';
import { BroadcastModal } from '../components/BroadcastModal';
import { Card, Empty, ErrorBox, Loading, PageHeader, Pagination, useToast } from '../components/ui';
import { BookingStatus, PaymentStatus } from '../components/StatusChip';
import { date, inr } from '../utils/format';
import { BOOKING_STATUS_COLORS, PAYMENT_STATUS_COLORS } from '../utils/labels';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function Bookings() {
  const { can } = useAuth();
  const toast = useToast();
  const [f, setF] = useState({ q: '', status: '', paymentStatus: '', from: '', to: '', outstanding: '' });
  const [page, setPage] = useState(1);
  const [addOpen, setAddOpen] = useState(false);
  const [alertOpen, setAlertOpen] = useState(false);
  const query = qs({ ...f, page, pageSize: 25 });
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['bookings', query], queryFn: () => api.get(`/bookings${query}`), placeholderData: (p: any) => p });
  const bookedLeads = useQuery<any>({
    queryKey: ['enquiries', 'booked-sync'],
    queryFn: () => api.get('/enquiries?status=BOOKED&pageSize=50'),
    enabled: !f.status && !f.q,
  });
  const bookedEnquiryIds = new Set((data?.items ?? []).map((b: any) => b.enquiryId).filter(Boolean));
  const pendingBookedLeads = (bookedLeads.data?.items ?? []).filter((e: any) => !bookedEnquiryIds.has(e.id));
  const upd = (k: keyof typeof f, v: string) => {
    setF((s) => ({ ...s, [k]: v }));
    setPage(1);
  };
  return (
    <div>
      {alertOpen && <BroadcastModal onClose={() => setAlertOpen(false)} />}
      <PageHeader
        eyebrow="Operations"
        title="Bookings"
        subtitle="Confirmed trips, services, vouchers and balances."
        actions={
          <div className="flex items-center gap-2">
            {can('automation.manage', 'booking.operations') && (
              <button className="btn-outline btn-sm" onClick={() => setAlertOpen(true)} title="Weather, route or strike alert to travellers">
                <Megaphone className="h-4 w-4" /> Traveller alert
              </button>
            )}
            {can('booking.manage') && (
              <button className="btn-primary btn-sm" onClick={() => setAddOpen(true)}>
                <Plus className="h-4 w-4" /> New booking
              </button>
            )}
            <button className="btn-outline btn-sm" onClick={() => downloadFile(`/bookings${qs({ ...f, format: 'xlsx' })}`).catch(toast.error)}>
              <Download className="h-4 w-4" /> Excel
            </button>
          </div>
        }
      />
      <Card bodyClass="p-0">
        <div className="flex flex-wrap gap-2 border-b border-ink-line p-3 dark:border-navy-600">
          <input className="input max-w-xs" placeholder="Booking ID, customer, phone, tour…" value={f.q} onChange={(e) => upd('q', e.target.value)} />
          <select className="input w-auto" value={f.status} onChange={(e) => upd('status', e.target.value)}>
            <option value="">Any status</option>
            {Object.keys(BOOKING_STATUS_COLORS).map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </select>
          <select className="input w-auto" value={f.paymentStatus} onChange={(e) => upd('paymentStatus', e.target.value)}>
            <option value="">Any payment</option>
            {Object.keys(PAYMENT_STATUS_COLORS).map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-xs text-ink-muted">
            Departs
            <input type="date" className="input w-auto" value={f.from} onChange={(e) => upd('from', e.target.value)} />–
            <input type="date" className="input w-auto" value={f.to} onChange={(e) => upd('to', e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-forest" checked={f.outstanding === 'true'} onChange={(e) => upd('outstanding', e.target.checked ? 'true' : '')} /> Balance due
          </label>
        </div>
        <ErrorBox error={error} />
        {isLoading ? (
          <Loading />
        ) : !data?.items.length && !pendingBookedLeads.length ? (
          <Empty title="No bookings" hint="Bookings are created by converting a sent quotation." />
        ) : (
          <>
            {!!data?.items.length && (
              <>
                <div className="overflow-x-auto">
                  <table className="table-base">
                <thead>
                  <tr>
                    <th>Booking</th>
                    <th>Customer</th>
                    <th>Tour</th>
                    <th>Dates</th>
                    <th className="text-right">Pax</th>
                    <th className="text-right">Total</th>
                    <th className="text-right">Balance</th>
                    <th>Status</th>
                    <th>Ops</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((b: any) => (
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
                      <td className="max-w-[240px] truncate">{b.title}</td>
                      <td className="whitespace-nowrap text-xs">
                        {date(b.startDate)} → {date(b.endDate)}
                      </td>
                      <td className="text-right">{b.paxCount}</td>
                      <td className="text-right font-semibold">{inr(b.totalAmount)}</td>
                      <td className={`text-right ${Number(b.balanceAmount) > 0 ? 'font-semibold text-danger' : 'text-ink-faint'}`}>{inr(b.balanceAmount)}</td>
                      <td>
                        <div className="flex flex-col gap-1">
                          <BookingStatus status={b.status} />
                          <PaymentStatus status={b.paymentStatus} />
                        </div>
                      </td>
                      <td className="text-xs">{b.opsUser?.name ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
              </>
            )}
            {!!pendingBookedLeads.length && (
              <div>
                <div className="border-y border-ink-line bg-slate-50 px-4 py-2 text-xs font-bold uppercase tracking-wider text-forest">
                  Pipeline leads marked Booked ({pendingBookedLeads.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="table-base">
                    <thead>
                      <tr>
                        <th>Enquiry</th>
                        <th>Customer</th>
                        <th>Package / Destination</th>
                        <th className="text-right">Confirmed / Budget</th>
                        <th>Owner</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingBookedLeads.map((e: any) => (
                        <tr key={e.id}>
                          <td className="whitespace-nowrap">
                            <Link to={`/enquiries/${e.id}`} className="font-semibold text-forest hover:underline">
                              {e.code}
                            </Link>
                          </td>
                          <td>
                            {e.customer?.name}
                            <div className="text-[11px] text-ink-faint">{e.customer?.phone || e.customer?.email}</div>
                          </td>
                          <td className="max-w-[260px] truncate">{e.package?.name ?? e.packageInterest ?? e.destination?.name ?? '—'}</td>
                          <td className="text-right font-semibold">{e.budget ? inr(e.budget) : '—'}</td>
                          <td className="text-xs">{e.assignedTo?.name ?? 'Unassigned'}</td>
                          <td className="text-right">
                            <Link to={`/quotations/new?enquiry=${e.id}`} className="btn-primary btn-sm">
                              Create quotation &amp; booking
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </Card>
      <CreateBookingModal open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  );
}
