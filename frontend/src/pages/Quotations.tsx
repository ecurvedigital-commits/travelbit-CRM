import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { api, openFile, qs } from '../services/api';
import { Card, Empty, ErrorBox, Loading, PageHeader, Tabs, useToast } from '../components/ui';
import { StatusPill } from '../components/StatusChip';
import { ago, inr } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = 'all' | 'DRAFT' | 'SENT' | 'VIEWED' | 'ACCEPTED' | 'approval';

export default function Quotations() {
  const [tab, setTab] = useState<T>('all');
  const toast = useToast();
  const query = tab === 'all' ? '' : tab === 'approval' ? qs({ approval: 'PENDING' }) : qs({ status: tab });
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['quotations', tab], queryFn: () => api.get(`/quotations${query}`) });
  return (
    <div>
      <PageHeader eyebrow="Sales" title="Quotations" subtitle="Create quotations from an enquiry. Customer views of the shared link are tracked." />
      <Tabs<T>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'all', label: 'All' },
          { key: 'DRAFT', label: 'Drafts' },
          { key: 'SENT', label: 'Sent' },
          { key: 'VIEWED', label: 'Viewed' },
          { key: 'ACCEPTED', label: 'Accepted' },
          { key: 'approval', label: 'Awaiting approval' },
        ]}
      />
      <Card bodyClass="p-0">
        <ErrorBox error={error} />
        {isLoading ? (
          <Loading />
        ) : !data?.length ? (
          <Empty title="No quotations" hint="Open an enquiry and click “Quotation” to build one." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Quotation</th>
                  <th>Customer</th>
                  <th>Title</th>
                  <th className="text-right">Total</th>
                  <th>Status</th>
                  <th>Approval</th>
                  <th>By</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {data.map((q) => (
                  <tr key={q.id}>
                    <td className="whitespace-nowrap">
                      <Link to={`/quotations/${q.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                        {q.code} v{q.version}
                      </Link>
                      <div className="text-[11px] text-ink-faint">{ago(q.createdAt)}</div>
                    </td>
                    <td>
                      {q.enquiry?.customer?.name}
                      <div className="text-[11px] text-ink-faint">{q.enquiry?.code}</div>
                    </td>
                    <td className="max-w-[260px] truncate">{q.title}</td>
                    <td className="text-right font-semibold">{inr(q.grandTotal)}</td>
                    <td>
                      <StatusPill status={q.status} />
                    </td>
                    <td>{q.approvalStatus !== 'NOT_REQUIRED' && <StatusPill status={q.approvalStatus} />}</td>
                    <td className="text-xs">{q.createdBy?.name}</td>
                    <td>
                      <button className="btn-ghost btn-sm !px-2" onClick={() => openFile(`/quotations/${q.id}/pdf`).catch(toast.error)} aria-label="PDF">
                        <FileText className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
