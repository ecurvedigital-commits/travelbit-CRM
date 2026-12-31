/**
 * Chat workspace behind the sidebar's "Connected Channels".
 * Tabs: All · WhatsApp · Instagram · Facebook · Gmail · Phone. Left: the customers for the tab
 * (people who chatted on it, plus leads that came from it). Right: one customer's whole history
 * across channels, with a composer that replies on WhatsApp / email, or logs a call or a note.
 */
import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowLeft, Clock, ExternalLink, Mail, MessageCircle, Paperclip, Phone, Plus, RefreshCw, Reply, Send, Settings, Sparkles, StickyNote, Upload, UserRound, X } from 'lucide-react';
import { api, qs } from '../services/api';
import { useFileViewer } from '../components/files/FileViewer';
import { useAuth } from '../contexts/AuthContext';
import { Avatar, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, Textarea, useToast } from '../components/ui';
import { FacebookIcon, GmailIcon, InstagramIcon, PhoneLeadsIcon, WhatsAppIcon } from '../components/ChannelIcons';
import { SendResult, type SendResultData } from '../components/SendResult';
import { EnquiryStatus } from '../components/StatusChip';
import { Bubble, isUnsent } from '../components/Bubble';
import { emailSubject } from '../components/EmailCard';
import { ago, customerDisplayName, isPlaceholderName, renderVars, telLink, unfilledVars, waLink } from '../utils/format';
import { messageText } from '../utils/messageText';
import { SOURCES } from '../utils/labels';
import { CHANNEL_TABS, chatLink, conversationChannelToTab, sourceToTab, tabByKey, type ChannelTab, type ReplyVia, type StatusKey } from '../utils/channels';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Line = { key: string; label: string; status: string };
type InboxStatus = Partial<Record<StatusKey, { status: string }>> & { whatsappLines?: Line[]; emailAccounts?: Line[]; emailFrom?: Line | null };

export default function Inbox() {
  const { id, customerId } = useParams();
  // Old links (/inbox/<conversationId>, e.g. in notifications) open the customer's chat.
  if (id) return <LegacyConversation id={id} />;
  return <Workspace customerId={customerId} />;
}

function LegacyConversation({ id }: { id: string }) {
  const nav = useNavigate();
  const { data, error } = useQuery<any>({ queryKey: ['inbox', 'legacy', id], queryFn: () => api.get(`/inbox/conversations/${id}`) });
  useEffect(() => {
    if (data) nav(chatLink(data.customer.id, conversationChannelToTab(data.channel)), { replace: true });
  }, [data, nav]);
  return error ? <ErrorBox error={error} /> : <Loading />;
}

function Workspace({ customerId }: { customerId?: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const [sp] = useSearchParams();
  const tab = tabByKey(sp.get('tab'));
  const [q, setQ] = useState('');
  const query = useDeferredValue(q.trim());
  const [unread, setUnread] = useState(false);
  const [pickedAccount, setAccountFilter] = useState<string | null>(null);
  const [phoneModal, setPhoneModal] = useState(false);
  const [importModal, setImportModal] = useState(false);

  useEffect(() => {
    setAccountFilter(null);
  }, [tab.key]);

  const status = useQuery<InboxStatus>({ queryKey: ['inbox', 'status'], queryFn: () => api.get('/inbox/status'), staleTime: 60_000 });
  // Gmail opens on the official info@ mailbox; "All email accounts" shows the rest
  const accountFilter = pickedAccount ?? (tab.key === 'gmail' ? (status.data?.emailFrom?.key ?? '') : '');
  const isOn = (k?: StatusKey) => !!k && status.data?.[k]?.status === 'CONNECTED';
  const contacts = useQuery<any>({
    queryKey: ['inbox', 'contacts', tab.key, query, unread, accountFilter],
    queryFn: () => api.get(`/inbox/contacts${qs({ tab: tab.key, q: query, unread: unread ? 'true' : '', account: accountFilter })}`),
    refetchInterval: 10_000,
    placeholderData: (p: any) => p,
  });
  const sync = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; detail: string }>('/inbox/sync', {
        channel: tab.key,
        account: accountFilter || undefined,
      }),
    onSuccess: (r) => {
      if (r.ok) toast.success(r.detail);
      else toast.info(r.detail);
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
    },
    onError: toast.error,
  });
  const goTab = (key: string) => nav(customerId ? chatLink(customerId, key as ChannelTab['key']) : `/inbox?tab=${key}`);
  const switchableLines = tab.key === 'gmail' ? status.data?.emailAccounts : tab.key === 'whatsapp' ? status.data?.whatsappLines : undefined;
  const canSyncTab = tab.key === 'gmail' || tab.key === 'facebook' || tab.key === 'instagram' || tab.key === 'whatsapp';

  return (
    <div className="flex h-full min-h-0 flex-col bg-white dark:bg-navy-900">
      {/* Slim single-row channel & action toolbar */}
      <div className="flex shrink-0 items-center gap-2 border-b border-ink-line bg-white px-2.5 py-1.5 dark:bg-navy-900">
        <div className="scroll-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {CHANNEL_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => goTab(t.key)}
              className={clsx(
                'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition',
                tab.key === t.key ? 'border-forest bg-forest text-white shadow-sm' : 'border-ink-line bg-white text-ink-body hover:bg-mint-soft dark:bg-navy-800',
              )}
            >
              <span className={clsx('grid h-4 w-4 place-items-center rounded-md', tab.key === t.key && 'bg-white text-forest')}>{t.icon('h-3.5 w-3.5')}</span>
              <span>{t.label}</span>
              {t.status && <span className={clsx('h-1.5 w-1.5 rounded-full', isOn(t.status) ? 'bg-emerald-400' : 'bg-slate-300')} title={isOn(t.status) ? 'Connected' : 'Not connected'} />}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {switchableLines && switchableLines.length > 0 && (
            <select
              className="input hidden !w-auto max-w-[180px] !py-1 text-xs font-medium md:block"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              aria-label="Switch account"
            >
              <option value="">All {tab.key === 'gmail' ? 'email accounts' : 'WhatsApp lines'}</option>
              {switchableLines.map((l) => (
                <option key={l.key} value={l.key}>
                  {l.label} ({l.status === 'CONNECTED' ? 'Online' : 'Offline'})
                </option>
              ))}
            </select>
          )}
          {canSyncTab && (
            <button type="button" className="btn-outline btn-sm !px-2" disabled={sync.isPending} onClick={() => sync.mutate()} title="Sync old data">
              <RefreshCw className={`h-3.5 w-3.5 ${sync.isPending ? 'animate-spin' : ''}`} />
              <span className="hidden xl:inline">{sync.isPending ? 'Syncing…' : 'Sync'}</span>
            </button>
          )}
          {tab.key === 'whatsapp' && (
            <button type="button" className="btn-outline btn-sm !px-2" onClick={() => setImportModal(true)} title="Import old WhatsApp chat">
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Import</span>
            </button>
          )}
          {tab.key === 'phone' && (
            <button type="button" className="btn-primary btn-sm !px-2.5" onClick={() => setPhoneModal(true)}>
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Add Phone Lead</span>
            </button>
          )}
          {can('settings.system') && (
            <Link to="/settings?tab=integrations" className="btn-outline btn-sm !px-2" title="Configure channels" aria-label="Configure channels">
              <Settings className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline">Configure</span>
            </Link>
          )}
        </div>
      </div>

      {status.data && <ChannelNotice tab={tab} on={isOn(tab.status)} canConfigure={can('settings.system')} />}

      <div className="grid min-h-0 flex-1 overflow-hidden lg:grid-cols-[290px_minmax(0,1fr)] xl:grid-cols-[310px_minmax(0,1fr)]">
        <aside className={clsx('flex min-h-0 min-w-0 flex-col border-r border-ink-line bg-white dark:bg-navy-900', customerId && 'hidden lg:flex')}>
          <div className="space-y-1.5 border-b border-ink-line px-2.5 py-2">
            <input className="input !py-1.5 text-sm" placeholder="Search name, phone or email…" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span>{contacts.data ? `${contacts.data.items.length} ${contacts.data.items.length === 1 ? 'customer' : 'customers'}` : ' '}</span>
              <button className={clsx('chip !py-0.5 transition', unread ? 'bg-wa text-white shadow-sm' : 'bg-slate-100 text-ink-body hover:bg-mint-soft')} onClick={() => setUnread((u) => !u)}>
                Unread only
              </button>
            </div>
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
            <ErrorBox error={contacts.error} />
            {contacts.isLoading ? (
              <Loading />
            ) : !contacts.data?.items.length ? (
              <Empty
                title={query || unread ? 'No matches' : `No ${tab.key === 'all' ? '' : tab.label + ' '}chats yet`}
                hint={query || unread ? 'Try another search.' : tab.key === 'all' ? 'Conversations appear here once you message a customer or one messages you.' : `Leads from ${tab.label} and anyone you chat with there will appear here.`}
              />
            ) : (
              contacts.data.items.map((it: any) => <ContactRow key={it.customer.id} it={it} active={customerId === it.customer.id} showSource={tab.key === 'all'} onOpen={() => nav(chatLink(it.customer.id, tab.key))} />)
            )}
          </div>
        </aside>
        <section className={clsx('min-h-0 min-w-0 overflow-hidden', !customerId && 'hidden lg:block')}>
          {customerId ? (
            <Thread customerId={customerId} tab={tab} status={status.data} preferredAccount={accountFilter} />
          ) : (
            <Empty title="Select a customer to start chatting" hint={`Pick someone from the ${tab.label} list on the left.`} />
          )}
        </section>
      </div>
      <ImportWhatsAppModal
        open={importModal}
        lines={status.data?.whatsappLines ?? []}
        onClose={() => setImportModal(false)}
        onDone={(cid) => {
          setImportModal(false);
          nav(chatLink(cid, 'whatsapp'));
        }}
      />
      <AddPhoneLeadModal
        open={phoneModal}
        onClose={() => setPhoneModal(false)}
        onCreated={(cid) => {
          setPhoneModal(false);
          nav(chatLink(cid, 'phone'));
        }}
      />
    </div>
  );
}

interface ImportPreview {
  total: number;
  from: string | null;
  to: string | null;
  senders: { name: string; count: number }[];
  guess: { businessSender: string | null; customerName: string | null; phone: string | null };
  sample: { at: string; sender: string; text: string }[];
}

/** Old phone chats into the CRM: WhatsApp → chat → ⋮ → More → Export chat → upload the file here. */
function ImportWhatsAppModal({
  open,
  lines,
  onClose,
  onDone,
}: {
  open: boolean;
  lines: { key: string; label: string }[];
  onClose: () => void;
  onDone: (customerId: string) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [business, setBusiness] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [line, setLine] = useState('');
  const reset = () => {
    setFile(null);
    setPreview(null);
    setBusiness('');
    setPhone('');
    setName('');
  };
  const form = () => {
    const fd = new FormData();
    if (file) fd.append('file', file);
    return fd;
  };
  const read = useMutation({
    mutationFn: () => api.post<ImportPreview>('/inbox/import-whatsapp/preview', form()),
    onSuccess: (p) => {
      setPreview(p);
      setBusiness(p.guess.businessSender ?? '');
      setPhone(p.guess.phone ?? '');
      setName(p.guess.customerName ?? '');
    },
    onError: toast.error,
  });
  const save = useMutation({
    mutationFn: () => {
      const fd = form();
      fd.append('phone', phone);
      fd.append('businessSender', business);
      if (name.trim()) fd.append('customerName', name.trim());
      if (line) fd.append('line', line);
      return api.post<{ imported: number; skipped: number; customerId: string }>('/inbox/import-whatsapp', fd);
    },
    onSuccess: (r) => {
      toast.success(r.imported ? `${r.imported} messages imported${r.skipped ? ` (${r.skipped} were already there)` : ''}` : 'These messages were already imported');
      qc.invalidateQueries({ queryKey: ['inbox'] });
      reset();
      onDone(r.customerId);
    },
    onError: toast.error,
  });
  const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

  return (
    <Modal
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      title="Import old WhatsApp chat"
      footer={
        <>
          <button type="button" className="btn-outline btn-sm" onClick={() => (reset(), onClose())}>
            Cancel
          </button>
          {!preview ? (
            <button type="button" className="btn-primary btn-sm" disabled={!file || read.isPending} onClick={() => read.mutate()}>
              {read.isPending ? 'Reading…' : 'Read file'}
            </button>
          ) : (
            <button type="button" className="btn-primary btn-sm" disabled={!business || !phone.trim() || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Importing…' : `Import ${preview.total} messages`}
            </button>
          )}
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <Notice tone="info">
          On the phone: open the chat → <b>⋮ → More → Export chat</b> (iPhone: contact name → <b>Export chat</b>) → choose <b>Without media</b> → save or send the file to
          yourself, then upload it here. One chat per file. Importing the same file again does not create duplicates.
        </Notice>
        <Field label="Exported chat file (.txt or .zip)">
          <input
            type="file"
            accept=".txt,.zip,text/plain,application/zip"
            className="block w-full text-sm"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setPreview(null);
            }}
          />
        </Field>
        {preview && (
          <>
            <p className="text-xs text-ink-muted">
              {preview.total} messages · {day(preview.from)} – {day(preview.to)}
            </p>
            <Field label="Which sender is TravelBit (your side)?">
              <select className="input" value={business} onChange={(e) => setBusiness(e.target.value)}>
                <option value="">Choose…</option>
                {preview.senders.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name} ({s.count} messages)
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Customer WhatsApp number">
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98XXXXXXXX" inputMode="tel" />
              </Field>
              <Field label="Customer name (if new)">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rahul Sharma" />
              </Field>
            </div>
            {lines.length > 1 && (
              <Field label="Which of our WhatsApp numbers was this chat on?">
                <select className="input" value={line} onChange={(e) => setLine(e.target.value)}>
                  <option value="">Not sure</option>
                  {lines.map((l) => (
                    <option key={l.key} value={l.key}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <div className="rounded-lg border border-ink-line bg-slate-50 p-2.5 text-xs">
              {preview.sample.map((m, i) => (
                <div key={i} className="truncate">
                  <b className={m.sender === business ? 'text-forest' : ''}>{m.sender}:</b> {m.text}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function AddPhoneLeadModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (customerId: string) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pkg, setPkg] = useState('');
  const [note, setNote] = useState('');

  const save = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; customerId: string; code: string }>('/inbox/phone-lead', {
        name,
        phone,
        packageInterest: pkg || undefined,
        note: note || undefined,
      }),
    onSuccess: (r) => {
      toast.success(`Phone lead ${r.code} added`);
      setName('');
      setPhone('');
      setPkg('');
      setNote('');
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      onCreated(r.customerId);
    },
    onError: toast.error,
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Phone Lead"
      footer={
        <>
          <button type="button" className="btn-outline btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary btn-sm" disabled={!name.trim() || !phone.trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save Phone Lead'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Customer name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rajesh Kumar" autoFocus />
        </Field>
        <Field label="Phone number">
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="e.g. +91 98XXXXXXXX" inputMode="tel" />
        </Field>
        <Field label="Package / requirement (optional)">
          <Input value={pkg} onChange={(e) => setPkg(e.target.value)} placeholder="e.g. Char Dham Yatra 5N/6D" />
        </Field>
        <Field label="Call note (optional)">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Summary of the call…" />
        </Field>
      </div>
    </Modal>
  );
}

function ChannelNotice({ tab, on, canConfigure }: { tab: ChannelTab; on: boolean; canConfigure: boolean }) {
  const connect = canConfigure ? (
    <>
      {' '}
      <Link to="/settings?tab=integrations" className="font-semibold underline">
        Connect it in Settings → Integrations
      </Link>
      .
    </>
  ) : null;
  let body: ReactNode = null;
  let tone: 'info' | 'warn' = 'warn';
  if (tab.key === 'whatsapp' && !on)
    body = (
      <>
        WhatsApp Cloud API is <b>not connected</b>. You can still chat: each message is saved here and a button opens WhatsApp so you can send it yourself. Incoming WhatsApp messages only appear once it is connected.{connect}
      </>
    );
  else if (tab.key === 'gmail' && !on)
    body = (
      <>
        Email (SMTP) is <b>not connected</b>. Emails are saved here and open your email app to send.{connect}
      </>
    );
  else if (tab.key === 'instagram' || tab.key === 'facebook') {
    const dms = tab.key === 'instagram' ? 'Instagram DMs' : 'Messenger chats';
    tone = on ? 'info' : 'warn';
    body = on ? (
      <>
        {dms} and {tab.label} lead-ad leads arrive here. Meta allows replies here only within <b>24 hours</b> of the customer’s last message; after that, follow up on WhatsApp, email or phone.
      </>
    ) : (
      <>
        {tab.label} is <b>not connected</b>, so {dms} do not arrive yet; leads tagged {tab.label} still show here, and you can reach them on WhatsApp, email or phone.{connect}
      </>
    );
  } else if (tab.key === 'phone') {
    tone = 'info';
    body = <>Calls are made from your phone: use <b>Call now</b>, then log the outcome below so the team can see it.</>;
  }
  if (!body) return null;
  return (
    <div className={clsx('shrink-0 border-b px-3 py-1 text-[11px] leading-snug', tone === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-sky-200 bg-sky-50 text-sky-900')}>
      {body}
    </div>
  );
}

function ContactRow({ it, active, showSource, onOpen }: { it: any; active: boolean; showSource: boolean; onOpen: () => void }) {
  const m = it.lastMessage;
  const e = it.enquiry;
  const srcTab = tabByKey(sourceToTab(e?.source));
  const label = customerDisplayName(it.customer);
  return (
    <button onClick={onOpen} className={clsx('flex w-full items-start gap-2.5 border-b border-ink-line/60 px-2.5 py-2 text-left transition-colors hover:bg-mint-soft', active && 'bg-mint/60', it.unread > 0 && !active && 'bg-emerald-50/40')}>
      <Avatar name={label} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className={clsx('truncate text-ink', it.unread > 0 ? 'font-bold' : 'font-semibold')}>{label}</span>
          <span className={clsx('shrink-0 text-[10px]', it.unread > 0 ? 'font-bold text-wa' : 'text-ink-faint')}>{it.lastActivityAt ? ago(it.lastActivityAt) : ''}</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-ink-muted">
          {m ? (
            <>
              <MessageChannelIcon channel={m.channel} />
              <span className="truncate">
                {m.direction === 'OUTBOUND' ? 'You: ' : ''}
                {messageText(m.body)}
              </span>
            </>
          ) : (
            <span className="truncate font-medium text-saffron-700">New lead · not contacted yet</span>
          )}
        </div>
        {e && (
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-faint">
            {showSource && srcTab.key !== 'all' && <span title={SOURCES[e.source]}>{srcTab.icon('h-3 w-3')}</span>}
            <span>{e.code}</span>
            <span className="truncate">· {e.packageInterest ?? SOURCES[e.source]}</span>
          </div>
        )}
      </div>
      {it.unread > 0 && <span className="animate-pulse rounded-full bg-wa px-1.5 text-[10px] font-bold text-white">{it.unread}</span>}
    </button>
  );
}

function MessageChannelIcon({ channel }: { channel: string }) {
  if (channel === 'WHATSAPP') return <WhatsAppIcon className="h-3.5 w-3.5 shrink-0" />;
  if (channel === 'MESSENGER') return <FacebookIcon className="h-3.5 w-3.5 shrink-0" />;
  if (channel === 'INSTAGRAM') return <InstagramIcon className="h-3.5 w-3.5 shrink-0" />;
  if (channel === 'EMAIL') return <GmailIcon className="h-3.5 w-3.5 shrink-0" />;
  return <PhoneLeadsIcon className="h-3.5 w-3.5 shrink-0" />;
}

const VIA: { key: ReplyVia; label: string; icon: ReactNode; button: string; placeholder: string }[] = [
  { key: 'WHATSAPP', label: 'WhatsApp', icon: <MessageCircle className="h-3.5 w-3.5" />, button: 'Send WhatsApp', placeholder: 'Type a WhatsApp message…' },
  { key: 'MESSENGER', label: 'Messenger', icon: <FacebookIcon className="h-3.5 w-3.5" />, button: 'Send', placeholder: 'Reply on Facebook Messenger…' },
  { key: 'INSTAGRAM', label: 'Instagram', icon: <InstagramIcon className="h-3.5 w-3.5" />, button: 'Send', placeholder: 'Reply on Instagram…' },
  { key: 'EMAIL', label: 'Email', icon: <Mail className="h-3.5 w-3.5" />, button: 'Send email', placeholder: 'Write an email…' },
  { key: 'CALL', label: 'Call log', icon: <Phone className="h-3.5 w-3.5" />, button: 'Log call', placeholder: 'What happened on the call?' },
  { key: 'NOTE', label: 'Internal note', icon: <StickyNote className="h-3.5 w-3.5" />, button: 'Add note', placeholder: 'Note for the team (the customer never sees this)…' },
];
const CALL_OUTCOMES = ['Spoke to customer – ', 'No answer', 'Busy / call rejected', 'Asked to call back later', 'Switched off / not reachable', 'Wrong number'];

type ThreadCustomer = { phone?: string | null; whatsapp?: string | null; email?: string | null; conversations?: { channel: string; account?: string | null }[] };
const hasDm = (c: ThreadCustomer | undefined, ch: 'MESSENGER' | 'INSTAGRAM') => !!c?.conversations?.some((cv) => cv.channel === ch);

function pickVia(preferred: ReplyVia, c: ThreadCustomer | undefined): ReplyVia {
  const hasPhone = !!(c?.whatsapp || c?.phone);
  const ok = (v: ReplyVia) => (v === 'WHATSAPP' || v === 'CALL' ? hasPhone : v === 'EMAIL' ? !!c?.email : v === 'MESSENGER' || v === 'INSTAGRAM' ? hasDm(c, v) : true);
  return ([preferred, 'WHATSAPP', 'MESSENGER', 'INSTAGRAM', 'EMAIL', 'NOTE'] as ReplyVia[]).find(ok) ?? 'NOTE';
}

/** Lines to send from for a channel, and the default: the chat's own line, else the first connected one. */
function linesFor(via: ReplyVia, status: InboxStatus | undefined, c: ThreadCustomer | undefined) {
  const lines = (via === 'WHATSAPP' ? status?.whatsappLines : via === 'EMAIL' && status?.emailFrom ? [status.emailFrom] : undefined) ?? [];
  const own = c?.conversations?.find((cv) => cv.channel === via)?.account;
  const def = lines.find((l) => l.key === own && l.status === 'CONNECTED') ?? lines.find((l) => l.status === 'CONNECTED') ?? lines[0];
  return { lines, def: def?.key ?? '' };
}

function Thread({ customerId, tab, status, preferredAccount }: { customerId: string; tab: ChannelTab; status?: InboxStatus; preferredAccount?: string }) {
  const toast = useToast();
  const viewer = useFileViewer();
  const qc = useQueryClient();
  const end = useRef<HTMLDivElement>(null);
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['inbox', 'thread', 'customer', customerId], queryFn: () => api.get(`/inbox/customers/${customerId}/thread`), refetchInterval: 5_000 });
  const templates = useQuery<any[]>({ queryKey: ['templates'], queryFn: () => api.get('/inbox/templates') });
  const c = data?.customer;
  const [via, setVia] = useState<ReplyVia>(tab.reply);
  const [text, setText] = useState('');
  const [subjectEdit, setSubject] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [result, setResult] = useState<SendResultData | null>(null);
  const [account, setAccount] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // New customer or tab → sensible default ("Reply via" follows the tab, if the customer can be reached that way).
  useEffect(() => {
    setVia(pickVia(tab.reply, c));
    setResult(null);
    setFile(null);
    setSubject(null);
    setComposing(false);
  }, [customerId, tab.reply, c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const lineInfo = linesFor(via, status, c);
  const effectiveDefault = preferredAccount && lineInfo.lines.some((l) => l.key === preferredAccount) ? preferredAccount : lineInfo.def;
  useEffect(() => {
    setAccount(effectiveDefault);
  }, [via, effectiveDefault, c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
    qc.invalidateQueries({ queryKey: ['inbox', 'unread'] });
  }, [data?.messages?.length, qc]);

  // Like Gmail: a reply keeps the subject of the latest email, with one "Re:"
  const lastEmail = data?.messages?.filter((m: any) => m.channel === 'EMAIL').at(-1);
  const lastSubject: string = lastEmail ? emailSubject(lastEmail) : '';
  const subject = subjectEdit ?? (lastSubject ? `Re: ${lastSubject.replace(/^(\s*re\s*:\s*)+/i, '')}`.slice(0, 200) : '');

  const send = useMutation({
    mutationFn: () => {
      if (file) {
        const fd = new FormData();
        fd.append('customerId', customerId);
        fd.append('channel', via);
        fd.append('text', text.trim());
        if (via === 'EMAIL' && subject) fd.append('subject', subject);
        if (via === 'WHATSAPP' && account) fd.append('account', account);
        fd.append('file', file);
        return api.post<SendResultData>('/inbox/start', fd);
      }
      return api.post<SendResultData>('/inbox/start', {
        customerId,
        channel: via,
        text: text.trim(),
        subject: via === 'EMAIL' ? subject || undefined : undefined,
        account: via === 'WHATSAPP' && account ? account : undefined,
      });
    },
    onSuccess: (r) => {
      setResult(r);
      setText('');
      setFile(null);
      setSubject(null);
      setComposing(false);
      if (fileRef.current) fileRef.current.value = '';
      qc.invalidateQueries({ queryKey: ['inbox'] });
      if (r.sent) toast.success(via === 'EMAIL' ? 'Email sent' : via === 'MESSENGER' ? 'Messenger reply sent' : via === 'INSTAGRAM' ? 'Instagram reply sent' : 'WhatsApp message sent');
      else if (r.status === 'LOGGED') toast.success(via === 'CALL' ? 'Call logged' : 'Note added');
    },
    onError: toast.error,
  });

  const delMsg = useMutation({
    mutationFn: (id: string) => api.del(`/inbox/messages/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inbox'] });
      toast.success('Unsent message deleted');
    },
    onError: toast.error,
  });
  const delUnsent = useMutation({
    mutationFn: () => api.del<{ deleted: number }>(`/inbox/customers/${customerId}/unsent`),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['inbox'] });
      toast.success(`${r.deleted} unsent message(s) deleted`);
    },
    onError: toast.error,
  });

  // AI copilot: drafts only – the consultant edits and sends.
  const ai = useQuery<{ available: boolean; features?: { copilotEnabled?: boolean; attachmentParseEnabled?: boolean } }>({ queryKey: ['automation', 'ai'], queryFn: () => api.get('/automations/ai/status'), staleTime: 300_000 });
  const [suggestions, setSuggestions] = useState<{ replies: { tone: string; text: string }[]; intent?: string; missingInfo?: string[] } | null>(null);
  useEffect(() => {
    setSuggestions(null);
  }, [customerId]);
  const suggest = useMutation({
    mutationFn: () => api.post<{ ok: boolean; reason?: string; replies?: { tone: string; text: string }[]; intent?: string; missingInfo?: string[] }>(`/inbox/customers/${customerId}/ai-replies`, {}),
    onSuccess: (r) => (r.ok && r.replies ? setSuggestions({ replies: r.replies, intent: r.intent, missingInfo: r.missingInfo }) : toast.info(r.reason || 'No suggestion available')),
    onError: toast.error,
  });
  const [parsed, setParsed] = useState<any>(null);
  const parse = useMutation({
    mutationFn: (id: string) => api.post<any>(`/inbox/messages/${id}/ai-parse`, {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['inbox', 'thread'] });
      if (!r.ok) toast.info(r.reason || 'Could not read the file');
      else setParsed(r);
    },
    onError: toast.error,
  });

  if (isLoading) return <Loading />;
  if (error || !c) return <ErrorBox error={error} />;

  const phone = c.whatsapp || c.phone;
  const v = VIA.find((x) => x.key === via)!;
  const offline =
    (via === 'WHATSAPP' && status?.whatsapp?.status !== 'CONNECTED') ||
    (via === 'EMAIL' && status?.email?.status !== 'CONNECTED') ||
    (via === 'MESSENGER' && status?.messenger?.status !== 'CONNECTED') ||
    (via === 'INSTAGRAM' && status?.instagram?.status !== 'CONNECTED');
  const tpls = (templates.data ?? []).filter((t) => t.channel === (via === 'MESSENGER' || via === 'INSTAGRAM' ? 'WHATSAPP' : via));
  const disabledReason = (k: ReplyVia) =>
    (k === 'WHATSAPP' || k === 'CALL') && !phone ? 'No phone number saved' : k === 'EMAIL' && !c.email ? 'No email address saved' : null;
  const vias = VIA.filter((x) => (x.key === 'MESSENGER' || x.key === 'INSTAGRAM' ? hasDm(c, x.key) : true));
  const sentLabel = via === 'EMAIL' ? 'Email' : via === 'MESSENGER' ? 'Messenger reply' : via === 'INSTAGRAM' ? 'Instagram reply' : 'WhatsApp message';
  const missing = unfilledVars(text);
  const templatePicker = (className: string) =>
    !!tpls.length && (
      <select className={className} aria-label="Insert template" value="" onChange={(e) => setText(renderVars(tpls.find((t) => t.key === e.target.value)?.body ?? '', { customerName: c.name.split(' ')[0], ...(data.vars ?? {}) }))}>
        <option value="">Insert template…</option>
        {tpls.map((t) => (
          <option key={t.key} value={t.key}>
            {t.name}
          </option>
        ))}
      </select>
    );
  const mailOpen = via === 'EMAIL' && composing;
  const submit = () => (text.trim() || file) && !missing.length && !send.isPending && send.mutate();
  const unsentCount = data.messages.filter((m: any) => isUnsent(m)).length;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-ink-line bg-white px-3 py-1.5 dark:bg-navy-900">
        <Link to={`/inbox?tab=${tab.key}`} className="lg:hidden" aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <Avatar name={customerDisplayName(c)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-ink">{customerDisplayName(c)}</span>
            {!!c.enquiries.length && (
              <div className="scroll-thin hidden min-w-0 items-center gap-1 overflow-x-auto md:flex">
                {c.enquiries.map((e: any) => (
                  <Link key={e.id} to={`/enquiries/${e.id}`} className="flex shrink-0 items-center gap-1 rounded-full border border-ink-line px-1.5 py-0 text-[11px] hover:bg-mint-soft" title={e.packageInterest ?? ''}>
                    {tabByKey(sourceToTab(e.source)).key !== 'all' && tabByKey(sourceToTab(e.source)).icon('h-3 w-3')}
                    {e.code} <EnquiryStatus status={e.status} />
                  </Link>
                ))}
              </div>
            )}
          </div>
          <div className="truncate text-[11px] text-ink-muted">{[isPlaceholderName(c.name) ? null : c.phone, c.email, c.city].filter(Boolean).join(' · ') || 'No contact details'}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {c.phone && (
            <a href={telLink(c.phone)} className="btn-outline btn-sm !px-2" onClick={() => setVia('CALL')} title="Starts the call on this device, then log the outcome below">
              <Phone className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Call</span>
            </a>
          )}
          {phone && (
            <a href={waLink(phone)} target="_blank" rel="noreferrer" className="btn-ghost btn-sm !px-2 text-wa-from" title="Open in WhatsApp (not logged)">
              <ExternalLink className="h-4 w-4" />
            </a>
          )}
          <Link to={`/customers/${c.id}`} className="btn-ghost btn-sm !px-2" title="Customer profile">
            <UserRound className="h-4 w-4" />
          </Link>
        </div>
      </header>

      {unsentCount > 0 && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-900">
          <span>{unsentCount} message(s) here were not sent.</span>
          <button type="button" className="font-semibold text-red-700 underline" disabled={delUnsent.isPending} onClick={() => confirm(`Delete all ${unsentCount} unsent message(s) with ${c.name}?`) && delUnsent.mutate()}>
            Delete all unsent
          </button>
        </div>
      )}
      <div className={clsx('scroll-thin min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2.5 sm:px-4 dark:bg-navy-900', via === 'EMAIL' ? 'bg-white' : 'bg-[#F4F1EA]')}>
        {data.messages.length ? (
          data.messages.map((m: any) => <Bubble key={m.id} m={m} contact={c} latestEmail={m.id === lastEmail?.id} onDelete={(id) => delMsg.mutate(id)} onAiParse={ai.data?.available && ai.data.features?.attachmentParseEnabled !== false ? (id) => parse.mutate(id) : undefined} aiBusy={parse.isPending && parse.variables === m.id} />)
        ) : (
          <Empty title={`No messages with ${customerDisplayName(c).split(' ')[0]} yet`} hint="Start the conversation below. Everything you send or log is saved here for the whole team." />
        )}
        <div ref={end} />
      </div>

      <footer className="shrink-0 space-y-1 border-t border-ink-line bg-white px-3 py-1.5 dark:bg-navy-900">
        <SendResult result={result} label={sentLabel} />
        <ServiceWindowBadge via={via} window={data.serviceWindow?.[via]} />
        {suggestions && (
          <div className="rounded-xl border border-saffron-100 bg-saffron-50/60 p-2">
            <div className="mb-1 flex items-center justify-between text-[11px] font-semibold text-saffron-700">
              <span className="flex items-center gap-1">
                <Sparkles className="h-3 w-3" /> AI suggestions{suggestions.intent ? ` · ${suggestions.intent}` : ''} – click to edit, nothing is sent automatically
              </span>
              <button type="button" onClick={() => setSuggestions(null)} aria-label="Close suggestions">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-col gap-1">
              {suggestions.replies.map((s, i) => (
                <button key={i} type="button" className="rounded-lg bg-white px-2.5 py-1.5 text-left text-xs hover:bg-mint-soft" onClick={() => (setText(s.text), setComposing(true))}>
                  <span className="mr-1 font-semibold capitalize text-ink-muted">{s.tone}:</span>
                  {s.text}
                </button>
              ))}
            </div>
            {!!suggestions.missingInfo?.length && <div className="mt-1 text-[11px] text-ink-muted">Still to ask: {suggestions.missingInfo.join(', ')}</div>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">Reply via</span>
          {vias.map((x) => {
            const reason = disabledReason(x.key);
            return (
              <button
                key={x.key}
                type="button"
                disabled={!!reason}
                title={reason ?? undefined}
                onClick={() => {
                  setVia(x.key);
                  setResult(null);
                }}
                className={clsx(
                  'inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-semibold transition',
                  via === x.key ? (x.key === 'WHATSAPP' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : x.key === 'NOTE' ? 'border-amber-400 bg-amber-50 text-amber-900' : 'border-forest bg-mint-soft text-forest') : 'border-ink-line bg-white text-ink-body hover:bg-mint-soft dark:bg-navy-800',
                  reason && 'cursor-not-allowed opacity-40',
                )}
              >
                {x.icon} {x.label}
              </button>
            );
          })}
          {via !== 'EMAIL' && templatePicker('input ml-auto !w-auto max-w-[200px] !py-1 text-xs')}
        </div>
        {lineInfo.lines.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-ink-muted">
            <span className="font-semibold uppercase tracking-wider text-ink-faint">From</span>
            <select className="input !w-auto !py-1 text-xs" value={account} onChange={(e) => setAccount(e.target.value)}>
              {lineInfo.lines.map((l) => (
                <option key={l.key} value={l.key}>
                  {l.label}
                  {l.status === 'CONNECTED' ? '' : ' (not connected)'}
                </option>
              ))}
            </select>
          </label>
        )}
        {offline && (
          <div className="text-[11px] text-amber-700">
            {via === 'WHATSAPP'
              ? 'WhatsApp API offline: the message is saved and you get a button to send it from WhatsApp.'
              : via === 'EMAIL'
                ? 'The official email is not connected: the email is saved here and opens your email app to send.'
                : `${via === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} is not connected: the reply is saved and you get a link to the Meta inbox to send it.`}
          </div>
        )}
        {via === 'CALL' && (
          <div className="flex flex-wrap gap-1">
            {CALL_OUTCOMES.map((o) => (
              <button key={o} type="button" className="chip !py-0.5 bg-slate-100 text-ink-body hover:bg-mint-soft" onClick={() => setText(o)}>
                {o.replace(' – ', '')}
              </button>
            ))}
          </div>
        )}
        {!!missing.length && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
            Replace {missing.map((m) => `{{${m}}}`).join(', ')} with the real details before sending.
          </div>
        )}
        {file && (
          <div className="flex items-center gap-2 rounded-xl border border-forest/20 bg-mint-soft px-3 py-1.5 text-xs text-forest">
            <Paperclip className="h-3.5 w-3.5 shrink-0" />
            <button type="button" className="min-w-0 flex-1 truncate text-left font-medium hover:underline" title="Preview" onClick={() => viewer.open({ name: file.name, local: file })}>
              {file.name}
            </button>
            <span className="shrink-0 text-[11px] text-ink-muted">{(file.size / 1024).toFixed(0)} KB</span>
            <button
              type="button"
              onClick={() => {
                setFile(null);
                if (fileRef.current) fileRef.current.value = '';
              }}
              className="rounded p-0.5 hover:bg-white/60"
              aria-label="Remove attachment"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <input ref={fileRef} type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {via === 'EMAIL' ? (
          mailOpen ? (
            <div className="overflow-hidden rounded-2xl border border-[#dadce0] bg-white text-[#202124] shadow-md [font-family:Roboto,Arial,sans-serif]">
              <div className="flex items-center gap-2 border-b border-[#eceff1] px-4 py-1.5 text-sm">
                <span className="w-14 shrink-0 text-[#5f6368]">From</span>
                <span className="min-w-0 flex-1 truncate">{status?.emailFrom?.label ?? 'No email account connected'}</span>
                <button type="button" className="rounded p-0.5 text-[#5f6368] hover:bg-[#f1f3f4]" onClick={() => setComposing(false)} aria-label="Close" title="Close (your text is kept)">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex items-center gap-2 border-b border-[#eceff1] px-4 py-1.5 text-sm">
                <span className="w-14 shrink-0 text-[#5f6368]">To</span>
                <span className="min-w-0 flex-1 truncate">
                  {c.name} <span className="text-[#5f6368]">&lt;{c.email}&gt;</span>
                </span>
              </div>
              <label className="flex items-center gap-2 border-b border-[#eceff1] px-4 py-1.5 text-sm">
                <span className="w-14 shrink-0 text-[#5f6368]">Subject</span>
                <input className="min-w-0 flex-1 bg-transparent outline-none" maxLength={200} placeholder="TravelBit Holidays" value={subject} onChange={(e) => setSubject(e.target.value)} />
              </label>
              <textarea
                autoFocus
                className="block w-full resize-y border-0 bg-transparent px-4 py-2 text-sm leading-normal outline-none [font-family:Arial,Helvetica,sans-serif] focus:ring-0"
                rows={4}
                aria-label="Email text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
                }}
              />
              <div className="flex items-center gap-1 px-3 pb-3 pt-1">
                <button
                  type="button"
                  className="mr-1 rounded-full bg-[#0b57d0] px-6 py-2 text-sm font-medium text-white hover:bg-[#0842a0] disabled:opacity-50"
                  disabled={(!text.trim() && !file) || !!missing.length || send.isPending}
                  onClick={submit}
                  title="Send (Ctrl + Enter)"
                >
                  {send.isPending ? 'Sending…' : 'Send'}
                </button>
                <button type="button" className="rounded-full p-2 text-[#444746] hover:bg-[#f1f3f4]" onClick={() => fileRef.current?.click()} title="Attach a file (up to 25 MB)" aria-label="Attach file">
                  <Paperclip className="h-4 w-4" />
                </button>
                {ai.data?.available && ai.data.features?.copilotEnabled !== false && (
                  <button type="button" className="rounded-full p-2 text-[#444746] hover:bg-[#f1f3f4]" disabled={suggest.isPending} onClick={() => suggest.mutate()} title="Suggest a reply with AI" aria-label="Suggest a reply with AI">
                    <Sparkles className={clsx('h-4 w-4', suggest.isPending && 'animate-pulse')} />
                  </button>
                )}
                {templatePicker('ml-auto min-w-0 max-w-[45%] cursor-pointer rounded-full border-0 bg-transparent px-2 py-1.5 text-xs text-[#444746] outline-none hover:bg-[#f1f3f4]')}
              </div>
            </div>
          ) : (
            <button type="button" className="inline-flex items-center gap-2 rounded-full border border-[#747775] bg-white px-5 py-2 text-sm font-medium text-[#444746] hover:bg-[#f1f3f4]" onClick={() => setComposing(true)}>
              <Reply className="h-4 w-4" /> {text.trim() ? 'Continue draft' : lastEmail ? 'Reply' : 'Compose'}
            </button>
          )
        ) : (
        <div className="flex gap-2">
          <button
            type="button"
            className="btn-outline shrink-0 self-end !px-3"
            onClick={() => fileRef.current?.click()}
            title="Attach any image, video, audio, PDF or document (up to 25 MB)"
            aria-label="Attach file"
          >
            <Paperclip className="h-4 w-4" />
          </button>
          <textarea
            className={clsx('input min-h-[40px] !py-2', via === 'NOTE' && '!bg-amber-50/60')}
            rows={1}
            placeholder={v.placeholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
            }}
          />
          {ai.data?.available && ai.data.features?.copilotEnabled !== false && via !== 'CALL' && via !== 'NOTE' && (
            <button type="button" className="btn-outline shrink-0 self-end !px-3 text-saffron-700" disabled={suggest.isPending} onClick={() => suggest.mutate()} title="Suggest a reply with AI" aria-label="Suggest a reply with AI">
              <Sparkles className={clsx('h-4 w-4', suggest.isPending && 'animate-pulse')} />
            </button>
          )}
          <button className={clsx('shrink-0 self-end', via === 'WHATSAPP' ? 'btn-wa' : 'btn-forest')} disabled={(!text.trim() && !file) || !!missing.length || send.isPending} onClick={submit} title="Send (Ctrl + Enter)">
            <Send className="h-4 w-4" /> <span className="hidden sm:inline">{send.isPending ? 'Sending…' : v.button}</span>
          </button>
        </div>
        )}
      </footer>
      <Modal open={!!parsed} onClose={() => setParsed(null)} title="Read with AI">
        {parsed && (
          <div className="space-y-3 text-sm">
            <Notice tone="warn">AI can misread. Nothing is saved to payments or travellers until someone approves it under Automations → Approvals.</Notice>
            <div>
              <b className="capitalize">{String(parsed.docType).replace(/_/g, ' ').toLowerCase()}</b> – {parsed.summary}
            </div>
            {parsed.transcript && <div className="whitespace-pre-wrap rounded-lg bg-slate-50 p-2 text-xs">{parsed.transcript}</div>}
            {parsed.suggestion && (
              <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs">
                {Object.entries(parsed.suggestion)
                  .filter(([k, v]) => v != null && !['messageId', 'customerId', 'bookingId'].includes(k))
                  .map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="font-semibold text-ink-muted">{k}</dt>
                      <dd>{String(v)}</dd>
                    </div>
                  ))}
              </dl>
            )}
            {parsed.approvalId && (
              <Link to="/automations" className="btn-primary btn-sm inline-flex">
                Review the suggestion
              </Link>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

/** Meta's 24-hour customer-service window: outside it WhatsApp needs an approved template; IG/Messenger cannot be messaged. */
function ServiceWindowBadge({ via, window: w }: { via: ReplyVia; window?: { open: boolean; expiresAt: string | null; lastInboundAt: string | null } }) {
  if (!w || !['WHATSAPP', 'INSTAGRAM', 'MESSENGER'].includes(via)) return null;
  if (w.open && w.expiresAt) {
    const hrs = Math.max(0, (new Date(w.expiresAt).getTime() - Date.now()) / 3_600_000);
    return (
      <div className={clsx('flex items-center gap-1 text-[11px]', hrs < 3 ? 'text-amber-700' : 'text-emerald-700')}>
        <Clock className="h-3 w-3" /> Reply window open – {hrs < 1 ? `${Math.round(hrs * 60)} min` : `${Math.floor(hrs)} h`} left for free-form messages.
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1 text-[11px] text-red-700">
      <Clock className="h-3 w-3" />
      {via === 'WHATSAPP' ? '24-hour window closed – free text may be rejected by WhatsApp; use an approved template.' : `24-hour window closed – ${via === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} only allows replies after the customer writes again.`}
    </div>
  );
}
