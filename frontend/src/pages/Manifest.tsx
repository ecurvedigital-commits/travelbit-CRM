import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileText, Plus } from 'lucide-react';
import { api } from '../services/api';
import { useFileViewer } from '../components/files/FileViewer';
import { useAuth } from '../contexts/AuthContext';
import { CreateBookingModal } from '../components/CreateBookingModal';
import { Card, Empty, ErrorBox, Loading, PageHeader } from '../components/ui';
import { BookingStatus } from '../components/StatusChip';
import { isoDate, telLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function Manifest() {
  const { can } = useAuth();
  const viewer = useFileViewer();
  const [day, setDay] = useState(isoDate(new Date()));
  const [addOpen, setAddOpen] = useState(false);
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['manifest', day], queryFn: () => api.get(`/bookings/manifest?date=${day}`) });
  const pax = (data?.items ?? []).reduce((s: number, b: any) => s + b.paxCount, 0);
  return (
    <div>
      <PageHeader
        eyebrow="Operations"
        title="Departure manifest"
        subtitle="Everyone starting a trip on the selected date, with pickup, vehicle and driver."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" className="input w-auto" value={day} onChange={(e) => setDay(e.target.value)} />
            {can('booking.manage') && (
              <button className="btn-primary btn-sm" onClick={() => setAddOpen(true)}>
                <Plus className="h-4 w-4" /> Add departure
              </button>
            )}
            <button className="btn-outline btn-sm" onClick={() => viewer.open({ name: `Manifest ${day}.pdf`, apiPath: `/bookings/manifest?date=${day}&format=pdf` })}>
              <FileText className="h-4 w-4" /> PDF
            </button>
          </div>
        }
      />
      <ErrorBox error={error} />
      <Card title={`${data?.items.length ?? 0} departures · ${pax} travellers`} bodyClass="p-0">
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty title="No departures on this date" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Pickup</th>
                  <th>Booking</th>
                  <th>Lead traveller</th>
                  <th className="text-right">Pax</th>
                  <th>Vehicle / driver</th>
                  <th>Ops</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((b: any) => {
                  const t = b.services[0];
                  return (
                    <tr key={b.id}>
                      <td className="whitespace-nowrap">
                        <b>{b.pickupTime ?? '—'}</b>
                        <div className="text-xs text-ink-muted">{b.pickupPoint ?? b.departureCity ?? '—'}</div>
                      </td>
                      <td>
                        <Link to={`/bookings/${b.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                          {b.code}
                        </Link>
                        <div className="max-w-[220px] truncate text-xs text-ink-muted">{b.title}</div>
                      </td>
                      <td>
                        {b.customer.name}
                        {b.customer.phone && (
                          <a href={telLink(b.customer.phone)} className="block text-xs text-forest dark:text-mint">
                            {b.customer.phone}
                          </a>
                        )}
                      </td>
                      <td className="text-right">{b.paxCount}</td>
                      <td className="text-xs">
                        {t ? (
                          <>
                            {t.vehicleNo ?? t.description}
                            <div className="text-ink-muted">
                              {t.driverName ?? 'Driver not assigned'} {t.driverPhone ?? ''}
                            </div>
                          </>
                        ) : (
                          <span className="text-danger">No transport added</span>
                        )}
                      </td>
                      <td className="text-xs">{b.opsUser?.name ?? '—'}</td>
                      <td>
                        <BookingStatus status={b.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <CreateBookingModal key={day} open={addOpen} onClose={() => setAddOpen(false)} defaultStartDate={day} />
    </div>
  );
}
