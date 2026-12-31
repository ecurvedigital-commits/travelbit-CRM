import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileText, Plus, Upload } from 'lucide-react';
import { api, qs } from '../services/api';
import { useFileViewer } from '../components/files/FileViewer';
import { quoteFile } from '../components/files/quoteFile';
import { useAuth } from '../contexts/AuthContext';
import { UploadQuotationModal } from '../components/UploadQuotationModal';
import { Card, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Select, Tabs } from '../components/ui';
import { StatusPill } from '../components/StatusChip';
import { ago, inr } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = 'all' | 'DRAFT' | 'SENT' | 'VIEWED' | 'ACCEPTED' | 'approval';

export default function Quotations() {
  const { can } = useAuth();
  const nav = useNavigate();
  const [tab, setTab] = useState<T>('all');
  const [addOpen, setAddOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadEnquiryId, setUploadEnquiryId] = useState<string | undefined>(undefined);
  const [enquiryId, setEnquiryId] = useState('');
  const viewer = useFileViewer();
  const enquiries = useQuery<{ items: any[] }>({
    queryKey: ['enquiries', 'picker'],
    queryFn: () => api.get('/enquiries?pageSize=100'),
    enabled: addOpen,
  });
  const query = tab === 'all' ? '' : tab === 'approval' ? qs({ approval: 'PENDING' }) : qs({ status: tab });
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ['quotations', tab], queryFn: () => api.get(`/quotations${query}`) });
  const showPipelineLeads = tab === 'all' || tab === 'SENT';
  const quoteLeads = useQuery<any>({
    queryKey: ['enquiries', 'quote-sent-sync'],
    queryFn: () => api.get('/enquiries?status=QUOTE_SENT&pageSize=50'),
    enabled: showPipelineLeads,
  });
  const quotedEnquiryIds = new Set((data ?? []).map((q) => q.enquiryId).filter(Boolean));
  const pendingQuoteLeads = (quoteLeads.data?.items ?? []).filter((e: any) => !quotedEnquiryIds.has(e.id));

  return (
    <div>
      <PageHeader
        eyebrow="Sales"
        title="Quotations"
        subtitle="Create quotations from an enquiry. Customer views of the shared link are tracked."
        actions={
          can('quotation.manage') && (
            <div className="flex items-center gap-2">
              <button
                className="btn-primary btn-sm"
                onClick={() => {
                  setUploadEnquiryId(undefined);
                  setUploadOpen(true);
                }}
              >
                <Upload className="h-4 w-4" /> Upload quotation
              </button>
              <button className="btn-outline btn-sm" onClick={() => setAddOpen(true)}>
                <Plus className="h-4 w-4" /> Build quotation
              </button>
            </div>
          )
        }
      />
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
        ) : !data?.length && !pendingQuoteLeads.length ? (
          <Empty title="No quotations" hint="Open an enquiry and click “Quotation” to build one." />
        ) : (
          <div className="space-y-4">
            {!!data?.length && (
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
                          <Link to={`/quotations/${q.id}`} className="font-semibold text-forest hover:underline">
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
                          <button className="btn-ghost btn-sm !px-2" onClick={() => viewer.open(quoteFile(q))} aria-label="File">
                            <FileText className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!!pendingQuoteLeads.length && (
              <div>
                <div className="border-y border-ink-line bg-slate-50 px-4 py-2 text-xs font-bold uppercase tracking-wider text-forest">
                  Pipeline leads marked Quote Sent ({pendingQuoteLeads.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="table-base">
                    <thead>
                      <tr>
                        <th>Enquiry</th>
                        <th>Customer</th>
                        <th>Package / Destination</th>
                        <th className="text-right">Budget</th>
                        <th>Owner</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingQuoteLeads.map((e: any) => (
                        <tr key={e.id}>
                          <td className="whitespace-nowrap">
                            <Link to={`/enquiries/${e.id}`} className="font-semibold text-forest hover:underline">
                              {e.code}
                            </Link>
                            <div className="text-[11px] text-ink-faint">{ago(e.createdAt)}</div>
                          </td>
                          <td>
                            {e.customer?.name}
                            <div className="text-[11px] text-ink-faint">{e.customer?.phone || e.customer?.email}</div>
                          </td>
                          <td className="max-w-[260px] truncate">{e.package?.name ?? e.packageInterest ?? e.destination?.name ?? '—'}</td>
                          <td className="text-right font-semibold">{e.budget ? inr(e.budget) : '—'}</td>
                          <td className="text-xs">{e.assignedTo?.name ?? 'Unassigned'}</td>
                          <td className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                className="btn-outline btn-sm"
                                onClick={() => {
                                  setUploadEnquiryId(e.id);
                                  setUploadOpen(true);
                                }}
                              >
                                <Upload className="h-3.5 w-3.5" /> Upload
                              </button>
                              <Link to={`/quotations/new?enquiry=${e.id}`} className="btn-primary btn-sm">
                                Build quotation
                              </Link>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>
      <UploadQuotationModal
        open={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
          setUploadEnquiryId(undefined);
        }}
        fixedEnquiryId={uploadEnquiryId}
      />
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="New quotation"
        footer={
          <>
            <button className="btn-outline" onClick={() => setAddOpen(false)}>
              Cancel
            </button>
            <button
              className="btn-primary"
              disabled={!enquiryId}
              onClick={() => {
                setAddOpen(false);
                nav(`/quotations/new?enquiry=${enquiryId}`);
              }}
            >
              Open builder
            </button>
          </>
        }
      >
        <Field label="Select enquiry">
          <Select
            value={enquiryId}
            onChange={(e) => setEnquiryId(e.target.value)}
            placeholder="Choose an enquiry…"
            options={(enquiries.data?.items || []).map((e: any) => ({
              value: e.id,
              label: `${e.code} · ${e.customer?.name || 'Customer'} (${e.destination?.name || e.packageName || 'Trip'})`,
            }))}
          />
        </Field>
      </Modal>
    </div>
  );
}
