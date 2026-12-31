import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowLeft, CalendarClock, ExternalLink, FileText, Mail, MessageCircle, Phone, Plus, Send, Star, Trash2, Upload, Users } from 'lucide-react';
import { api } from '../services/api';
import { useFileViewer } from '../components/files/FileViewer';
import { quoteFile } from '../components/files/quoteFile';
import { useAuth } from '../contexts/AuthContext';
import { useLookups, salesUsers } from '../hooks/useLookups';
import { UploadQuotationModal } from '../components/UploadQuotationModal';
import { Card, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, Select, Tabs, Textarea, useToast } from '../components/ui';
import { EnquiryStatus, StatusPill, BookingStatus, PaymentStatus } from '../components/StatusChip';
import { SendResult, type SendResultData } from '../components/SendResult';
import { Bubble, isUnsent } from '../components/Bubble';
import { AutomationStrip, EnquiryAiCard, LeadTierBadge } from '../components/AutomationBits';
import { FollowUpFiles } from '../components/FollowUpMessage';
import { DocumentsPanel, ScheduleFollowUp, Timeline } from '../components/Panels';
import { useStatusChange } from '../components/StatusChanger';
import { ENQUIRY_STATUSES, GROUP_SIZES, HOTEL_CATEGORIES, LOST_REASONS, SOURCES, groupLabel, hotelLabel } from '../utils/labels';
import { ago, date, dateTime, humanize, inr, telLink, waLink } from '../utils/format';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tab = 'timeline' | 'messages' | 'quotations' | 'followups' | 'agents' | 'documents';

export default function EnquiryDetail() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: lookups } = useLookups();
  const [tab, setTab] = useState<Tab>((sp.get('tab') as Tab) || 'timeline');
  const [editing, setEditing] = useState(false);
  const [follow, setFollow] = useState(false);
  const key = ['enquiry', id];
  const { data: e, isLoading, error } = useQuery<any>({ queryKey: key, queryFn: () => api.get(`/enquiries/${id}`) });
  const { change, modal } = useStatusChange();

  const assign = useMutation({
    mutationFn: (assignedToId: string | null) => api.post(`/enquiries/${id}/assign`, { assignedToId }),
    onSuccess: () => {
      toast.success('Owner updated');
      qc.invalidateQueries({ queryKey: key });
    },
    onError: toast.error,
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/enquiries/${id}`),
    onSuccess: () => {
      toast.success('Enquiry deleted');
      nav('/enquiries');
    },
    onError: toast.error,
  });

  if (isLoading) return <Loading />;
  if (error || !e) return <ErrorBox error={error ?? new Error('Not found')} />;
  const c = e.customer;
  const phone = c?.whatsapp || c?.phone;

  return (
    <div>
      <Link to="/enquiries" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-forest">
        <ArrowLeft className="h-4 w-4" /> Enquiries
      </Link>

      {/* header */}
      <div className="card mb-5 p-4 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow-saffron">{e.code}</span>
              <EnquiryStatus status={e.status} />
              {e.priority !== 'MEDIUM' && <StatusPill status={e.priority} />}
              <LeadTierBadge tier={e.leadTier} score={e.leadScore} reason={e.leadScoreReason} />
              {e.mergeCount > 0 && <span className="tag">Merged ×{e.mergeCount}</span>}
            </div>
            <h1 className="mt-1 truncate text-2xl font-extrabold">{c?.name ?? 'Unknown customer'}</h1>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-muted">
              {c?.phone && <span>{c.phone}</span>}
              {c?.email && <span>{c.email}</span>}
              {c?.city && <span>{c.city}</span>}
              <span>
                Created {ago(e.createdAt)} via {SOURCES[e.source] ?? e.source}
              </span>
            </div>
            {e.status === 'LOST' && e.lostReason && (
              <div className="mt-2 text-sm text-danger">
                Lost: {LOST_REASONS.find(([k]) => k === e.lostReason)?.[1]} {e.lostNote ? `– ${e.lostNote}` : ''}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {c?.phone && (
              <a href={telLink(c.phone)} className="btn-outline">
                <Phone className="h-4 w-4" /> Call
              </a>
            )}
            {phone && (
              <a href={waLink(phone)} target="_blank" rel="noreferrer" className="btn-wa">
                <MessageCircle className="h-4 w-4" /> WhatsApp
              </a>
            )}
            {can('followup.manage') && (
              <button className="btn-outline" onClick={() => setFollow(true)}>
                <CalendarClock className="h-4 w-4" /> Follow-up
              </button>
            )}
            {can('quotation.manage') && (
              <Link to={`/quotations/new?enquiry=${e.id}`} className="btn-primary">
                <Plus className="h-4 w-4" /> Quotation
              </Link>
            )}
          </div>
        </div>
        <div className="mt-4 grid gap-3 border-t border-ink-line pt-4 sm:grid-cols-3 dark:border-navy-600">
          <Field label="Stage">
            <select className="input" value={e.status} disabled={!can('enquiry.update')} onChange={(ev) => change(e.id, ev.target.value)}>
              {ENQUIRY_STATUSES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Owner">
            <select className="input" value={e.assignedToId ?? ''} disabled={!can('enquiry.assign')} onChange={(ev) => assign.mutate(ev.target.value || null)}>
              <option value="">Unassigned</option>
              {salesUsers(lookups).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Next follow-up">
            <div className={clsx('input flex items-center', e.nextFollowUpAt && new Date(e.nextFollowUpAt) < new Date() && 'text-danger')}>{e.nextFollowUpAt ? dateTime(e.nextFollowUpAt) : 'Not scheduled'}</div>
          </Field>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[360px_1fr]">
        {/* left column */}
        <div className="space-y-5">
          <EnquiryAiCard e={e} queryKey={key} />
          <AutomationStrip url={`/enquiries/${e.id}/automations`} queryKey={['enquiry-automations', e.id]} title="Follow-ups running" />
          <Card title="Requirement" actions={can('enquiry.update') && <button className="text-xs font-semibold text-forest hover:underline dark:text-mint" onClick={() => setEditing(true)}>Edit</button>}>
            <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-sm">
              <Dt>Destination</Dt>
              <dd>{e.destination?.name ?? '—'}</dd>
              <Dt>Package</Dt>
              <dd>
                {e.package ? (
                  <Link to={`/packages/${e.package.id}`} className="text-forest hover:underline dark:text-mint">
                    {e.package.name}
                  </Link>
                ) : (
                  e.packageInterest ?? '—'
                )}
                {e.package && e.packageInterest && e.packageInterest !== e.package.name && <div className="text-xs text-ink-faint">Asked: {e.packageInterest}</div>}
              </dd>
              <Dt>Travel date</Dt>
              <dd>
                {e.travelDateText ?? (e.travelDate ? date(e.travelDate) : '—')}
                {e.travelMonth && <span className="ml-1 text-xs text-ink-faint">({e.travelMonth})</span>}
              </dd>
              <Dt>Duration</Dt>
              <dd>{e.durationText ?? '—'}</dd>
              <Dt>Travellers</Dt>
              <dd>
                {e.paxCount ? `${e.paxCount} pax` : '—'} {e.groupSize && <span className="text-xs text-ink-faint">· {groupLabel(e.groupSize)}</span>}
                {(e.adults || e.children || e.seniors) && (
                  <div className="text-xs text-ink-faint">
                    {e.adults ?? 0} adults · {e.children ?? 0} children · {e.seniors ?? 0} seniors
                  </div>
                )}
              </dd>
              <Dt>Departure</Dt>
              <dd>{e.departureCity ?? '—'}</dd>
              <Dt>Hotel</Dt>
              <dd>{e.hotelCategory ? hotelLabel(e.hotelCategory) : e.packageTypePref ?? '—'}</dd>
              <Dt>Budget</Dt>
              <dd>{e.budget ? inr(e.budget) : '—'}</dd>
            </dl>
            {e.specialRequirements && <div className="mt-3 whitespace-pre-wrap rounded-xl bg-saffron-50 p-3 text-sm text-ink dark:bg-navy-700 dark:text-slate-200">{e.specialRequirements}</div>}
          </Card>

          <Card title="Source & attribution">
            <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-sm">
              <Dt>Source</Dt>
              <dd>{SOURCES[e.source] ?? e.source}</dd>
              <Dt>Form</Dt>
              <dd>{e.formName ?? '—'}</dd>
              <Dt>Page</Dt>
              <dd className="break-all">
                {e.sourcePageUrl ? (
                  <a href={e.sourcePageUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-forest hover:underline dark:text-mint">
                    {e.sourcePageUrl.replace(/^https?:\/\//, '')} <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  '—'
                )}
              </dd>
              {e.referrer && (
                <>
                  <Dt>Referrer</Dt>
                  <dd className="break-all">{e.referrer}</dd>
                </>
              )}
              {['utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent', 'gclid', 'fbclid'].map((k) =>
                e[k] ? (
                  <Row key={k} k={k.replace('utm', 'UTM ').replace('gclid', 'GCLID').replace('fbclid', 'FBCLID')} v={e[k]} />
                ) : null,
              )}
              {e.campaign && <Row k="Campaign" v={e.campaign.name} />}
              <Dt>Consent</Dt>
              <dd>{e.consentMarketing ? 'Opted in to offers' : 'No marketing consent'}</dd>
            </dl>
          </Card>

          {c && (
            <Card title="Customer" actions={<Link to={`/customers/${c.id}`} className="text-xs font-semibold text-forest hover:underline dark:text-mint">Profile</Link>}>
              <div className="text-sm">
                <div className="flex flex-wrap gap-1">
                  {c.tags?.map((t: string) => (
                    <span key={t} className="tag">
                      {t}
                    </span>
                  ))}
                </div>
                <div className="mt-2 text-ink-muted">Lifetime value: {inr(c.lifetimeValue)}</div>
                <div className="mt-2 text-xs font-bold uppercase tracking-wider text-ink-faint">Travellers ({c.travellers?.length ?? 0})</div>
                <ul className="mt-1 space-y-0.5">
                  {c.travellers?.map((t: any) => (
                    <li key={t.id}>
                      {t.name} {t.age ? <span className="text-ink-faint">· {t.age}y</span> : null} {t.idNumberLast4 && <span className="text-ink-faint">· ID ••{t.idNumberLast4}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            </Card>
          )}

          {!!e.bookings?.length && (
            <Card title="Bookings">
              {e.bookings.map((b: any) => (
                <Link key={b.id} to={`/bookings/${b.id}`} className="flex items-center justify-between gap-2 rounded-xl p-2 text-sm hover:bg-mint-soft">
                  <span>
                    <b>{b.code}</b> · {inr(b.totalAmount)}
                  </span>
                  <span className="flex gap-1">
                    <BookingStatus status={b.status} />
                    <PaymentStatus status={b.paymentStatus} />
                  </span>
                </Link>
              ))}
            </Card>
          )}

          {can('enquiry.delete') && (
            <button className="btn-ghost btn-sm text-danger" onClick={() => confirm('Delete this enquiry? It can be restored by an administrator from the database only.') && remove.mutate()}>
              <Trash2 className="h-4 w-4" /> Delete enquiry
            </button>
          )}
        </div>

        {/* main */}
        <div className="min-w-0">
          <Tabs<Tab>
            value={tab}
            onChange={setTab}
            tabs={[
              { key: 'timeline', label: 'Timeline', count: e.activities.length },
              { key: 'messages', label: 'Messages', count: e.conversations.reduce((s: number, cv: any) => s + cv.messages.length, 0) },
              { key: 'quotations', label: 'Quotations', count: e.quotations.length },
              { key: 'followups', label: 'Follow-ups', count: e.followUps.filter((f: any) => f.status === 'PENDING').length },
              ...(can('agent.share') ? [{ key: 'agents' as Tab, label: 'Partner quotes', count: e.agentQuotes.length }] : []),
              { key: 'documents', label: 'Documents', count: e.documents.length },
            ]}
          />
          {tab === 'timeline' && <TimelineTab e={e} />}
          {tab === 'messages' && <MessagesTab e={e} />}
          {tab === 'quotations' && <QuotationsTab e={e} />}
          {tab === 'followups' && <FollowUpsTab e={e} onNew={() => setFollow(true)} />}
          {tab === 'agents' && <AgentsTab e={e} />}
          {tab === 'documents' && (
            <Card>
              <DocumentsPanel docs={e.documents} link={{ enquiryId: e.id, customerId: e.customerId ?? undefined }} invalidate={key} />
            </Card>
          )}
        </div>
      </div>

      {modal}
      <ScheduleFollowUp open={follow} onClose={() => setFollow(false)} enquiryId={e.id} invalidate={key} />
      {editing && <EditRequirement e={e} onClose={() => setEditing(false)} />}
    </div>
  );
}

const Dt = ({ children }: { children: React.ReactNode }) => <dt className="text-ink-muted">{children}</dt>;
const Row = ({ k, v }: { k: string; v: string }) => (
  <>
    <Dt>{k}</Dt>
    <dd className="break-all">{v}</dd>
  </>
);

function TimelineTab({ e }: { e: any }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [call, setCall] = useState({ outcome: 'CONNECTED', notes: '' });
  const inv = () => qc.invalidateQueries({ queryKey: ['enquiry', e.id] });
  const addNote = useMutation({ mutationFn: () => api.post(`/enquiries/${e.id}/notes`, { body: note }), onSuccess: () => (setNote(''), inv()), onError: toast.error });
  const logCall = useMutation({
    mutationFn: () => api.post(`/enquiries/${e.id}/call-log`, { outcome: call.outcome, notes: call.notes || undefined }),
    onSuccess: () => {
      toast.success('Call logged');
      setCall({ outcome: 'CONNECTED', notes: '' });
      inv();
    },
    onError: toast.error,
  });
  return (
    <div className="space-y-5">
      {can('enquiry.update') && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="Add note">
            <Textarea value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="Customer wants VIP darshan at Kedarnath; prefers Innova…" />
            <button className="btn-forest btn-sm mt-2" disabled={!note.trim() || addNote.isPending} onClick={() => addNote.mutate()}>
              Save note
            </button>
          </Card>
          <Card title="Log a call">
            <div className="flex flex-wrap gap-1">
              {['CONNECTED', 'NO_ANSWER', 'BUSY', 'SWITCHED_OFF', 'WRONG_NUMBER', 'CALL_BACK'].map((o) => (
                <button key={o} className={clsx('chip !py-1', call.outcome === o ? 'bg-forest text-white' : 'bg-slate-100 text-ink-body dark:bg-navy-700')} onClick={() => setCall((c) => ({ ...c, outcome: o }))}>
                  {humanize(o)}
                </button>
              ))}
            </div>
            <Input className="mt-2" placeholder="Notes (optional)" value={call.notes} onChange={(ev) => setCall((c) => ({ ...c, notes: ev.target.value }))} />
            <button className="btn-forest btn-sm mt-2" disabled={logCall.isPending} onClick={() => logCall.mutate()}>
              Log call
            </button>
          </Card>
        </div>
      )}
      <Card title="Activity">
        <Timeline activities={e.activities} />
      </Card>
    </div>
  );
}

function MessagesTab({ e }: { e: any }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [channel, setChannel] = useState<'WHATSAPP' | 'EMAIL'>('WHATSAPP');
  const [templateKey, setTemplateKey] = useState('');
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [result, setResult] = useState<SendResultData | null>(null);
  const templates = useQuery<any[]>({ queryKey: ['templates'], queryFn: () => api.get('/inbox/templates'), enabled: can('inbox.use') });
  const send = useMutation({
    mutationFn: () => api.post<SendResultData>(`/enquiries/${e.id}/message`, { channel, templateKey: templateKey || undefined, text: text || undefined, subject: subject || undefined }),
    onSuccess: (r) => {
      setResult(r);
      if (r.sent) {
        setText('');
        setTemplateKey('');
      }
      qc.invalidateQueries({ queryKey: ['enquiry', e.id] });
    },
    onError: toast.error,
  });
  const delMsg = useMutation({
    mutationFn: (id: string) => api.del(`/inbox/messages/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['enquiry', e.id] });
      toast.success('Unsent message deleted');
    },
    onError: toast.error,
  });
  const delUnsent = useMutation({
    mutationFn: () => api.del<{ deleted: number }>(`/inbox/customers/${e.customerId}/unsent`),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['enquiry', e.id] });
      toast.success(`${r.deleted} unsent message(s) deleted`);
    },
    onError: toast.error,
  });
  const messages = e.conversations
    .flatMap((cv: any) => cv.messages)
    .filter((m: any) => m.channel !== 'NOTE')
    .sort((a: any, b: any) => +new Date(a.createdAt) - +new Date(b.createdAt));
  const tpls = (templates.data ?? []).filter((t) => t.channel === channel);
  return (
    <div className="space-y-5">
      <Card
        title="Conversation"
        bodyClass="p-0"
        actions={
          can('inbox.use') && e.customerId && messages.some((m: any) => isUnsent(m)) ? (
            <button type="button" className="btn-ghost btn-sm text-red-700" disabled={delUnsent.isPending} onClick={() => confirm('Delete all unsent messages with this customer?') && delUnsent.mutate()}>
              <Trash2 className="h-3.5 w-3.5" /> Delete all unsent ({messages.filter((m: any) => isUnsent(m)).length})
            </button>
          ) : undefined
        }
      >
        {!messages.length ? (
          <Empty title="No messages yet" hint="WhatsApp messages, emails and call logs with this customer appear here." />
        ) : (
          <div className="scroll-thin max-h-[480px] space-y-2 overflow-y-auto bg-[#F4F1EA] p-4 dark:bg-navy-900">
            {messages.map((m: any) => <Bubble key={m.id} m={m} contact={e.customer} latestEmail={m.id === messages.filter((x: any) => x.channel === 'EMAIL').at(-1)?.id} onDelete={can('inbox.use') ? (id) => delMsg.mutate(id) : undefined} />)}
          </div>
        )}
      </Card>
      {can('inbox.use') && (
        <Card title="Send a message">
          <div className="mb-3 flex gap-2">
            <button className={clsx('btn-sm', channel === 'WHATSAPP' ? 'btn-wa' : 'btn-outline')} onClick={() => setChannel('WHATSAPP')}>
              <MessageCircle className="h-4 w-4" /> WhatsApp
            </button>
            <button className={clsx('btn-sm', channel === 'EMAIL' ? 'btn-forest' : 'btn-outline')} onClick={() => setChannel('EMAIL')}>
              <Mail className="h-4 w-4" /> Email
            </button>
          </div>
          <div className="grid gap-3">
            <Select value={templateKey} onChange={(ev) => setTemplateKey(ev.target.value)} placeholder="Free text (no template)" options={tpls.map((t) => [t.key, t.name] as const)} />
            {templateKey && <div className="whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-xs text-ink-muted dark:bg-navy-700">{tpls.find((t) => t.key === templateKey)?.body}</div>}
            {channel === 'EMAIL' && <Input placeholder="Subject" value={subject} onChange={(ev) => setSubject(ev.target.value)} />}
            <Textarea rows={4} placeholder={templateKey ? 'Optional – override the template text' : 'Type your message…'} value={text} onChange={(ev) => setText(ev.target.value)} />
            <div>
              <button className={channel === 'WHATSAPP' ? 'btn-wa' : 'btn-forest'} disabled={send.isPending || (!text.trim() && !templateKey)} onClick={() => send.mutate()}>
                <Send className="h-4 w-4" /> {send.isPending ? 'Sending…' : 'Send'}
              </button>
            </div>
            <SendResult result={result} label={channel === 'WHATSAPP' ? 'WhatsApp message' : 'Email'} />
          </div>
        </Card>
      )}
    </div>
  );
}

function QuotationsTab({ e }: { e: any }) {
  const { can } = useAuth();
  const viewer = useFileViewer();
  const nav = useNavigate();
  const [cmp, setCmp] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  return (
    <Card
      title="Quotations"
      bodyClass="p-0"
      actions={
        <>
          {cmp.length >= 2 && (
            <button className="btn-outline btn-sm" onClick={() => setCompareOpen(true)}>
              Compare {cmp.length}
            </button>
          )}
          {can('quotation.manage') && (
            <>
              <button className="btn-outline btn-sm" onClick={() => setUploadOpen(true)}>
                <Upload className="h-4 w-4" /> Upload file
              </button>
              <Link to={`/quotations/new?enquiry=${e.id}`} className="btn-primary btn-sm">
                <Plus className="h-4 w-4" /> Build quotation
              </Link>
            </>
          )}
        </>
      }
    >
      {!e.quotations.length ? (
        <Empty title="No quotations yet" hint="Build one from a package or from scratch — GST and margin are calculated live." />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th className="w-8"></th>
                <th>Quotation</th>
                <th>Title</th>
                <th className="text-right">Total</th>
                <th className="text-right">Margin</th>
                <th>Status</th>
                <th>Approval</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {e.quotations.map((q: any) => (
                <tr key={q.id}>
                  <td>
                    <input type="checkbox" className="accent-forest" checked={cmp.includes(q.id)} onChange={(ev) => setCmp((s) => (ev.target.checked ? [...s, q.id].slice(-4) : s.filter((x) => x !== q.id)))} aria-label="Compare" />
                  </td>
                  <td className="whitespace-nowrap">
                    <Link to={`/quotations/${q.id}`} className="font-semibold text-forest hover:underline dark:text-mint">
                      {q.code} v{q.version}
                    </Link>
                    <div className="text-[11px] text-ink-faint">
                      {q.createdBy?.name} · {ago(q.createdAt)}
                    </div>
                  </td>
                  <td className="max-w-[220px] truncate">{q.title}</td>
                  <td className="text-right font-semibold">{inr(q.grandTotal)}</td>
                  <td className="text-right text-xs">{inr(q.marginAmount)}</td>
                  <td>
                    <StatusPill status={q.status} />
                    {q.viewCount > 0 && <div className="text-[10px] text-ink-faint">viewed {q.viewCount}×</div>}
                  </td>
                  <td>{q.approvalStatus !== 'NOT_REQUIRED' && <StatusPill status={q.approvalStatus} />}</td>
                  <td className="whitespace-nowrap">
                    <button className="btn-ghost btn-sm !px-2" onClick={() => viewer.open(quoteFile(q))} aria-label="File">
                      <FileText className="h-4 w-4" />
                    </button>
                    <button className="btn-ghost btn-sm" onClick={() => nav(`/quotations/${q.id}`)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {compareOpen && <CompareQuotes ids={cmp} onClose={() => setCompareOpen(false)} />}
      <UploadQuotationModal open={uploadOpen} onClose={() => setUploadOpen(false)} fixedEnquiryId={e.id} />
    </Card>
  );
}

function CompareQuotes({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { data } = useQuery<any[]>({ queryKey: ['compare', ids], queryFn: () => api.get(`/quotations/compare?ids=${ids.join(',')}`) });
  const rows: [string, (q: any) => React.ReactNode][] = [
    ['Title', (q) => q.title],
    ['Hotel', (q) => hotelLabel(q.hotelCategory)],
    ['Travellers', (q) => `${q.adults} adults, ${q.children} children`],
    ['Line items', (q) => q.items.length],
    ['Sell subtotal', (q) => inr(q.subtotalSell)],
    ['Discount', (q) => inr(q.discountAmount)],
    ['GST', (q) => inr(q.gstAmount)],
    ['TCS', (q) => inr(q.tcsAmount)],
    ['Grand total', (q) => <b>{inr(q.grandTotal)}</b>],
    ['Margin', (q) => inr(q.marginAmount)],
    ['Status', (q) => <StatusPill status={q.status} />],
  ];
  return (
    <Modal open onClose={onClose} title="Compare quotations" size="xl">
      {!data ? (
        <Loading />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th></th>
                {data.map((q) => (
                  <th key={q.id}>
                    {q.code} v{q.version}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, fn]) => (
                <tr key={label}>
                  <td className="font-semibold text-ink-muted">{label}</td>
                  {data.map((q) => (
                    <td key={q.id}>{fn(q)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function FollowUpsTab({ e, onNew }: { e: any; onNew: () => void }) {
  return (
    <Card title="Follow-ups" bodyClass="p-0" actions={<button className="btn-primary btn-sm" onClick={onNew}><Plus className="h-4 w-4" /> Schedule</button>}>
      {!e.followUps.length ? (
        <Empty title="No follow-ups" hint="Schedule the next call so this lead never goes cold." />
      ) : (
        <ul className="divide-y divide-ink-line dark:divide-navy-600">
          {e.followUps.map((f: any) => (
            <li key={f.id} className="flex items-start justify-between gap-2 px-4 py-3 text-sm">
              <div>
                <div className="font-semibold">
                  {humanize(f.type)} · {dateTime(f.dueAt)}
                </div>
                {f.notes && <div className="text-xs text-ink-muted">{f.notes}</div>}
                {f.message && <div className="mt-1 whitespace-pre-wrap break-words text-xs">“{f.message}”</div>}
                <FollowUpFiles id={f.id} files={f.attachments} />
                {f.status === 'PENDING' && f.autoSend && !f.sendError && <div className="text-xs font-semibold text-success">Will be sent automatically</div>}
                {f.status === 'PENDING' && f.sendError && <div className="text-xs font-semibold text-danger">Not sent: {f.sendError}</div>}
                {f.outcome && <div className="text-xs text-success">Outcome: {f.outcome}</div>}
                <div className="text-[11px] text-ink-faint">
                  {f.assignedTo?.name} {f.rescheduleCount ? `· rescheduled ${f.rescheduleCount}×` : ''}
                </div>
              </div>
              <StatusPill status={f.status === 'PENDING' && new Date(f.dueAt) < new Date() ? 'OVERDUE' : f.status} />
            </li>
          ))}
        </ul>
      )}
      <div className="border-t border-ink-line px-4 py-2 text-xs dark:border-navy-600">
        <Link to="/follow-ups" className="font-semibold text-forest hover:underline dark:text-mint">
          Complete or reschedule from Follow-ups →
        </Link>
      </div>
    </Card>
  );
}

function AgentsTab({ e }: { e: any }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const [pick, setPick] = useState<string[]>([]);
  const [markup, setMarkup] = useState(10);
  const agents = useQuery<any[]>({ queryKey: ['agents'], queryFn: () => api.get('/marketplace/agents') });
  const data = useQuery<any>({ queryKey: ['agent-quotes', e.id], queryFn: () => api.get(`/marketplace/enquiries/${e.id}/agent-quotes`) });
  const inv = () => {
    qc.invalidateQueries({ queryKey: ['agent-quotes', e.id] });
    qc.invalidateQueries({ queryKey: ['enquiry', e.id] });
  };
  const share = useMutation({ mutationFn: () => api.post(`/marketplace/enquiries/${e.id}/share`, { partnerAgentIds: pick }), onSuccess: () => (toast.success('Shared with partner agents (customer details hidden)'), setPick([]), inv()), onError: toast.error });
  const withdraw = useMutation({ mutationFn: (agentId: string) => api.post(`/marketplace/enquiries/${e.id}/share/${agentId}/withdraw`), onSuccess: inv, onError: toast.error });
  const rate = useMutation({ mutationFn: (v: { id: string; rating: number }) => api.post(`/marketplace/agent-quotes/${v.id}/rate`, { rating: v.rating }), onSuccess: inv, onError: toast.error });
  const select = useMutation({
    mutationFn: (id: string) => api.post<{ id: string }>(`/marketplace/agent-quotes/${id}/select`, { markupPct: markup }),
    onSuccess: (q) => {
      toast.success('Draft quotation created from the selected agent quote');
      inv();
      nav(`/quotations/${q.id}`);
    },
    onError: toast.error,
  });
  const active = (data.data?.shares ?? []).filter((s: any) => s.status !== 'WITHDRAWN');
  const slots = 3 - active.length;
  const available = (agents.data ?? []).filter((a) => a.isActive && !active.some((s: any) => s.partnerAgentId === a.id));
  const quotes: any[] = data.data?.quotes ?? [];
  const cheapest = quotes.length ? Math.min(...quotes.map((q) => Number(q.totalAmount))) : 0;

  return (
    <div className="space-y-5">
      <Notice tone="info">Partner agents see the requirement only — never the customer’s name, phone or email. Share with up to 3 agents and compare their quotes.</Notice>
      <Card title={`Shared with (${active.length}/3)`}>
        {!active.length && <div className="mb-3 text-sm text-ink-muted">Not shared yet.</div>}
        <ul className="mb-3 space-y-1">
          {active.map((s: any) => (
            <li key={s.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-sm dark:bg-navy-700">
              <span>
                <b>{s.partnerAgent.companyName}</b> <span className="text-ink-faint">· {s.partnerAgent.city}</span>
              </span>
              <span className="flex items-center gap-2">
                <StatusPill status={s.status} />
                <button className="text-xs text-danger hover:underline" onClick={() => withdraw.mutate(s.partnerAgentId)}>
                  Withdraw
                </button>
              </span>
            </li>
          ))}
        </ul>
        {slots > 0 && (
          <>
            <div className="mb-2 flex flex-wrap gap-2">
              {available.map((a) => (
                <label key={a.id} className={clsx('flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm', pick.includes(a.id) ? 'border-saffron bg-saffron-50 dark:bg-navy-700' : 'border-ink-line dark:border-navy-600')}>
                  <input type="checkbox" className="accent-forest" checked={pick.includes(a.id)} disabled={!pick.includes(a.id) && pick.length >= slots} onChange={(ev) => setPick((p) => (ev.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))} />
                  <span>
                    {a.companyName}
                    <span className="block text-[11px] text-ink-faint">
                      {a.city} {a.stats.avgRating ? `· ★ ${a.stats.avgRating}` : ''} · win {a.stats.winRate}%
                    </span>
                  </span>
                </label>
              ))}
              {!available.length && <span className="text-sm text-ink-muted">No other active agents. Add agents under Partner agents.</span>}
            </div>
            <button className="btn-forest btn-sm" disabled={!pick.length || share.isPending} onClick={() => share.mutate()}>
              <Users className="h-4 w-4" /> Share requirement
            </button>
          </>
        )}
      </Card>

      <Card
        title="Agent quotes"
        bodyClass="p-0"
        actions={
          <label className="flex items-center gap-1 text-xs">
            Our margin
            <input type="number" className="input !w-20 !py-1" min={0} max={100} value={markup} onChange={(ev) => setMarkup(Number(ev.target.value))} />%
          </label>
        }
      >
        {!quotes.length ? (
          <Empty title="No quotes received yet" />
        ) : (
          <div className="grid gap-3 p-4 lg:grid-cols-3">
            {quotes.map((q) => (
              <div key={q.id} className={clsx('rounded-2xl border p-4', Number(q.totalAmount) === cheapest ? 'border-saffron' : 'border-ink-line dark:border-navy-600')}>
                <div className="flex items-start justify-between">
                  <div>
                    <div className="font-bold">{q.partnerAgent.companyName}</div>
                    <div className="text-xs text-ink-faint">{ago(q.submittedAt)}</div>
                  </div>
                  <StatusPill status={q.status} />
                </div>
                <div className="mt-2 font-display text-2xl font-extrabold">{inr(q.totalAmount)}</div>
                {Number(q.totalAmount) === cheapest && <span className="tag">Lowest</span>}
                <div className="mt-1 text-xs text-ink-muted">
                  With {markup}% margin + GST ≈ {inr(Number(q.totalAmount) * (1 + markup / 100) * 1.05)}
                </div>
                <dl className="mt-3 space-y-1 text-xs">
                  <div>
                    <span className="text-ink-faint">Hotel:</span> {hotelLabel(q.hotelCategory)}
                  </div>
                  <div>
                    <span className="text-ink-faint">Vehicle:</span> {q.vehicle ?? '—'}
                  </div>
                  {q.validUntil && (
                    <div>
                      <span className="text-ink-faint">Valid till:</span> {date(q.validUntil)}
                    </div>
                  )}
                </dl>
                {!!q.inclusions.length && <div className="mt-2 text-xs"><b>Includes:</b> {q.inclusions.join(', ')}</div>}
                {!!q.exclusions.length && <div className="mt-1 text-xs text-ink-muted"><b>Excludes:</b> {q.exclusions.join(', ')}</div>}
                {q.itinerary && <details className="mt-2 text-xs"><summary className="cursor-pointer font-semibold">Itinerary</summary><div className="mt-1 whitespace-pre-wrap">{q.itinerary}</div></details>}
                {q.notes && <div className="mt-2 text-xs italic text-ink-muted">{q.notes}</div>}
                <div className="mt-3 flex items-center justify-between">
                  <span className="inline-flex">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button key={n} onClick={() => rate.mutate({ id: q.id, rating: n })} aria-label={`Rate ${n}`}>
                        <Star className={clsx('h-4 w-4', n <= (q.rating ?? 0) ? 'fill-saffron text-saffron' : 'text-slate-300')} />
                      </button>
                    ))}
                  </span>
                  {q.status === 'SUBMITTED' && (
                    <button className="btn-primary btn-sm" disabled={select.isPending} onClick={() => select.mutate(q.id)}>
                      Select
                    </button>
                  )}
                  {q.quotation && (
                    <Link to={`/quotations/${q.quotation.id}`} className="text-xs font-semibold text-forest underline dark:text-mint">
                      {q.quotation.code} v{q.quotation.version}
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function EditRequirement({ e, onClose }: { e: any; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const { data: lookups } = useLookups();
  const [v, setV] = useState({
    destinationId: e.destinationId ?? '',
    packageId: e.packageId ?? '',
    packageInterest: e.packageInterest ?? '',
    travelDateText: e.travelDateText ?? '',
    groupSize: e.groupSize ?? '',
    paxCount: e.paxCount ?? '',
    adults: e.adults ?? '',
    children: e.children ?? '',
    seniors: e.seniors ?? '',
    departureCity: e.departureCity ?? '',
    hotelCategory: e.hotelCategory ?? '',
    budget: e.budget ?? '',
    specialRequirements: e.specialRequirements ?? '',
    priority: e.priority,
  });
  const pkgs = useQuery<any[]>({ queryKey: ['packages', 'dest', v.destinationId], queryFn: () => api.get(`/catalogue/packages?active=true${v.destinationId ? `&destinationId=${v.destinationId}` : ''}`), enabled: !!lookups });
  const num = (x: unknown) => (x === '' || x === null ? undefined : Number(x));
  const save = useMutation({
    mutationFn: (goQuote?: boolean) =>
      api
        .patch(`/enquiries/${e.id}`, {
          destinationId: v.destinationId || undefined,
          packageId: v.packageId || undefined,
          packageInterest: v.packageInterest || undefined,
          travelDateText: v.travelDateText,
          groupSize: v.groupSize || undefined,
          paxCount: num(v.paxCount),
          adults: num(v.adults),
          children: num(v.children),
          seniors: num(v.seniors),
          departureCity: v.departureCity || undefined,
          hotelCategory: v.hotelCategory || undefined,
          budget: num(v.budget),
          specialRequirements: v.specialRequirements || undefined,
          priority: v.priority,
        })
        .then(() => !!goQuote),
    onSuccess: (goQuote) => {
      toast.success('Requirement updated');
      qc.invalidateQueries({ queryKey: ['enquiry', e.id] });
      qc.invalidateQueries({ queryKey: ['prefill', e.id] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      onClose();
      if (goQuote) nav(`/quotations/new?enquiry=${e.id}`);
    },
    onError: toast.error,
  });
  const f = (k: keyof typeof v) => ({ value: v[k] as string, onChange: (ev: { target: { value: string } }) => setV((s) => ({ ...s, [k]: ev.target.value })) });
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit requirement"
      size="lg"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-outline" disabled={save.isPending} onClick={() => save.mutate(false)}>
            Save
          </button>
          <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(true)}>
            Save &amp; Create Quotation
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Destination">
          <Select {...f('destinationId')} placeholder="—" options={(lookups?.destinations ?? []).map((d) => [d.id, d.name] as const)} />
        </Field>
        <Field label="Package (catalogue)">
          <Select {...f('packageId')} placeholder="Custom / not matched" options={(pkgs.data ?? []).map((p) => [p.id, p.name] as const)} />
        </Field>
        <Field label="Requirement text" className="sm:col-span-2">
          <Input {...f('packageInterest')} />
        </Field>
        <Field label="Travel date">
          <Input {...f('travelDateText')} />
        </Field>
        <Field label="Group">
          <Select {...f('groupSize')} placeholder="—" options={GROUP_SIZES} />
        </Field>
        <div className="grid grid-cols-4 gap-2 sm:col-span-2">
          <Field label="Pax">
            <Input type="number" {...f('paxCount')} />
          </Field>
          <Field label="Adults">
            <Input type="number" {...f('adults')} />
          </Field>
          <Field label="Children">
            <Input type="number" {...f('children')} />
          </Field>
          <Field label="Seniors">
            <Input type="number" {...f('seniors')} />
          </Field>
        </div>
        <Field label="Departure city">
          <Input list="dep-cities" {...f('departureCity')} />
          <datalist id="dep-cities">
            {(lookups?.departureCities ?? []).map((d) => (
              <option key={d.id} value={d.name} />
            ))}
          </datalist>
        </Field>
        <Field label="Hotel category">
          <Select {...f('hotelCategory')} placeholder="—" options={HOTEL_CATEGORIES} />
        </Field>
        <Field label="Budget (₹)">
          <Input type="number" {...f('budget')} />
        </Field>
        <Field label="Priority">
          <Select {...f('priority')} options={[['LOW', 'Low'], ['MEDIUM', 'Medium'], ['HIGH', 'High'], ['URGENT', 'Urgent']]} />
        </Field>
        <Field label="Special requirements" className="sm:col-span-2">
          <Textarea {...f('specialRequirements')} />
        </Field>
      </div>
    </Modal>
  );
}
