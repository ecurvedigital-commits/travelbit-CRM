import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api, downloadFile, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Card, Empty, ErrorBox, Loading, PageHeader, Pagination, useToast } from '../components/ui';
import { ago, inr } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function Customers() {
  const { can } = useAuth();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [optIn, setOptIn] = useState(false);
  const [sort, setSort] = useState('createdAt');
  const [page, setPage] = useState(1);
  const query = qs({ q, tag, optIn: optIn ? 'true' : '', sort, page, pageSize: 25 });
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['customers', query], queryFn: () => api.get(`/customers${query}`), placeholderData: (p: any) => p });
  return (
    <div>
      <PageHeader
        eyebrow="Business"
        title="Customers"
        subtitle="One profile per mobile number, with travellers, trips and lifetime value."
        actions={
          can('enquiry.export') && (
            <button className="btn-outline btn-sm" onClick={() => downloadFile(`/customers${qs({ q, tag, optIn: optIn ? 'true' : '', format: 'xlsx' })}`).catch(toast.error)}>
              <Download className="h-4 w-4" /> Excel
            </button>
          )
        }
      />
      <Card bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-line p-3 dark:border-navy-600">
          <input className="input max-w-xs" placeholder="Name, phone, email, city…" value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
          <select className="input w-auto" value={tag} onChange={(e) => (setTag(e.target.value), setPage(1))}>
            <option value="">Any tag</option>
            <option value="Repeat">Repeat</option>
            <option value="VIP">VIP</option>
            <option value="Senior">Senior</option>
          </select>
          <select className="input w-auto" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="createdAt">Newest</option>
            <option value="lifetimeValue">Lifetime value</option>
            <option value="name">Name</option>
          </select>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-forest" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} /> Marketing opt-in only
          </label>
        </div>
        <ErrorBox error={error} />
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty title="No customers" />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Contact</th>
                    <th>City</th>
                    <th>Tags</th>
                    <th className="text-right">Enquiries</th>
                    <th className="text-right">Bookings</th>
                    <th className="text-right">Lifetime value</th>
                    <th>Since</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((c: any) => (
                    <tr key={c.id}>
                      <td>
                        <Link to={`/customers/${c.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                          {c.name}
                        </Link>
                      </td>
                      <td className="text-xs">
                        {c.phone}
                        <div className="text-ink-faint">{c.email}</div>
                      </td>
                      <td className="text-xs">{c.city ?? '—'}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {c.tags.map((t: string) => (
                            <span key={t} className="tag">
                              {t}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="text-right">{c._count.enquiries}</td>
                      <td className="text-right">{c._count.bookings}</td>
                      <td className="text-right font-semibold">{inr(c.lifetimeValue)}</td>
                      <td className="text-xs text-ink-faint">{ago(c.createdAt)}</td>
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
