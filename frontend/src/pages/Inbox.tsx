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
import { ArrowLeft, ExternalLink, Mail, MessageCircle, Phone, Send, StickyNote, UserRound } from 'lucide-react';
import { api, qs } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Avatar, Empty, ErrorBox, Loading, Notice, PageHeader, useToast } from '../components/ui';
import { GmailIcon, PhoneLeadsIcon, WhatsAppIcon } from '../components/ChannelIcons';
import { SendResult, type SendResultData } from '../components/SendResult';
import { EnquiryStatus } from '../components/StatusChip';
import { Bubble } from '../components/Bubble';
import { ago, renderVars, telLink, waLink } from '../utils/format';
import { SOURCES } from '../utils/labels';
import { CHANNEL_TABS, chatLink, conversationChannelToTab, sourceToTab, tabByKey, type ChannelTab, type ReplyVia, type StatusKey } from '../utils/channels';

/* eslint-disable @typescript-eslint/no-explicit-any */
type InboxStatus = Partial<Record<StatusKey, { status: string }>>;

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
  const { can } = useAuth();
  const [sp] = useSearchParams();
  const tab = tabByKey(sp.get('tab'));
  const [q, setQ] = useState('');
  const query = useDeferredValue(q.trim());
  const [unread, setUnread] = useState(false);

  const status = useQuery<InboxStatus>({ queryKey: ['inbox', 'status'], queryFn: () => api.get('/inbox/status'), staleTime: 60_000 });
  const isOn = (k?: StatusKey) => !!k && status.data?.[k]?.status === 'CONNECTED';
  const contacts = useQuery<any>({
    queryKey: ['inbox', 'contacts', tab.key, query, unread],
    queryFn: () => api.get(`/inbox/contacts${qs({ tab: tab.key, q: query, unread: unread ? 'true' : '' })}`),
    refetchInterval: 30_000,
    placeholderData: (p: any) => p,
  });
  const goTab = (key: string) => nav(customerId ? chatLink(customerId, key as ChannelTab['key']) : `/inbox?tab=${key}`);

  return (
    <div>
      <PageHeader
        eyebrow="Chat"
        title={
          <span className="flex items-center gap-2">
            {tab.icon('h-6 w-6')} {tab.label}
          </span>
        }
        subtitle={tab.subtitle}
        actions={
          can('settings.system') ? (
            <Link to="/settings?tab=integrations" className="btn-outline btn-sm">
              Configure channels
            </Link>
          ) : undefined
        }
      />

      {/* Channel tabs */}
      <div className="scroll-thin mb-3 flex gap-1.5 overflow-x-auto pb-1">
        {CHANNEL_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => goTab(t.key)}
            className={clsx(
              'inline-flex shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition',
              tab.key === t.key ? 'border-forest bg-forest text-white shadow-sm' : 'border-ink-line bg-white text-ink-body hover:bg-mint-soft dark:bg-navy-800',
            )}
          >
            <span className={clsx('grid h-5 w-5 place-items-center rounded-md', tab.key === t.key && 'bg-white')}>{t.icon('h-3.5 w-3.5')}</span>
            {t.label}
            {t.status && <span className={clsx('h-2 w-2 rounded-full', isOn(t.status) ? 'bg-emerald-400' : 'bg-slate-300')} title={isOn(t.status) ? 'Connected' : 'Not connected'} />}
          </button>
        ))}
      </div>

      {status.data && <ChannelNotice tab={tab} on={isOn(tab.status)} canConfigure={can('settings.system')} />}

      <div className="card grid h-[calc(100vh-290px)] min-h-[520px] overflow-hidden lg:grid-cols-[340px_1fr]">
        <aside className={clsx('flex min-h-0 flex-col border-r border-ink-line', customerId && 'hidden lg:flex')}>
          <div className="space-y-2 border-b border-ink-line p-3">
            <input className="input" placeholder="Search name, phone or email…" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span>{contacts.data ? `${contacts.data.items.length} ${contacts.data.items.length === 1 ? 'customer' : 'customers'}` : ' '}</span>
              <button className={clsx('chip !py-1 transition', unread ? 'bg-wa text-white shadow-sm' : 'bg-slate-100 text-ink-body hover:bg-mint-soft')} onClick={() => setUnread((u) => !u)}>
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
        <section className={clsx('min-h-0', !customerId && 'hidden lg:block')}>
          {customerId ? (
            <Thread customerId={customerId} tab={tab} status={status.data} />
          ) : (
            <Empty title="Select a customer to start chatting" hint={`Pick someone from the ${tab.label} list on the left.`} />
          )}
        </section>
      </div>
    </div>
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
    tone = 'info';
    body = (
      <>
        {tab.label} leads arrive through lead forms{!on && <> (Meta Lead Ads is <b>not connected</b>, so only leads entered manually or tagged {tab.label} show here)</>}. {tab.label} direct messages are not connected, so reply on <b>WhatsApp, email or phone</b>. Everything is saved in this chat.
        {!on && connect}
      </>
    );
  } else if (tab.key === 'phone' && !on) {
    tone = 'info';
    body = <>Call tracking (IVR) is not connected, so calls aren't logged automatically. Use <b>Call now</b>, then log the outcome below.</>;
  }
  if (!body) return null;
  return (
    <div className="mb-3">
      <Notice tone={tone}>{body}</Notice>
    </div>
  );
}

function ContactRow({ it, active, showSource, onOpen }: { it: any; active: boolean; showSource: boolean; onOpen: () => void }) {
  const m = it.lastMessage;
  const e = it.enquiry;
  const srcTab = tabByKey(sourceToTab(e?.source));
  return (
    <button onClick={onOpen} className={clsx('flex w-full items-start gap-3 border-b border-ink-line/60 px-3 py-3 text-left transition-colors hover:bg-mint-soft', active && 'bg-mint/60')}>
      <Avatar name={it.customer.name} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold text-ink">{it.customer.name}</span>
          <span className="shrink-0 text-[10px] text-ink-faint">{it.lastActivityAt ? ago(it.lastActivityAt) : ''}</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-ink-muted">
          {m ? (
            <>
              <MessageChannelIcon channel={m.channel} />
              <span className="truncate">
                {m.direction === 'OUTBOUND' ? 'You: ' : ''}
                {m.body}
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
  if (channel === 'EMAIL') return <GmailIcon className="h-3.5 w-3.5 shrink-0" />;
  return <PhoneLeadsIcon className="h-3.5 w-3.5 shrink-0" />;
}

const VIA: { key: ReplyVia; label: string; icon: ReactNode; button: string; placeholder: string }[] = [
  { key: 'WHATSAPP', label: 'WhatsApp', icon: <MessageCircle className="h-3.5 w-3.5" />, button: 'Send WhatsApp', placeholder: 'Type a WhatsApp message…' },
  { key: 'EMAIL', label: 'Email', icon: <Mail className="h-3.5 w-3.5" />, button: 'Send email', placeholder: 'Write an email…' },
  { key: 'CALL', label: 'Call log', icon: <Phone className="h-3.5 w-3.5" />, button: 'Log call', placeholder: 'What happened on the call?' },
  { key: 'NOTE', label: 'Internal note', icon: <StickyNote className="h-3.5 w-3.5" />, button: 'Add note', placeholder: 'Note for the team (the customer never sees this)…' },
];
const CALL_OUTCOMES = ['Spoke to customer – ', 'No answer', 'Busy / call rejected', 'Asked to call back later', 'Switched off / not reachable', 'Wrong number'];

function pickVia(preferred: ReplyVia, c: { phone?: string | null; whatsapp?: string | null; email?: string | null } | undefined): ReplyVia {
  const hasPhone = !!(c?.whatsapp || c?.phone);
  const ok = (v: ReplyVia) => (v === 'WHATSAPP' || v === 'CALL' ? hasPhone : v === 'EMAIL' ? !!c?.email : true);
  return ([preferred, 'WHATSAPP', 'EMAIL', 'NOTE'] as ReplyVia[]).find(ok) ?? 'NOTE';
}

function Thread({ customerId, tab, status }: { customerId: string; tab: ChannelTab; status?: InboxStatus }) {
  const toast = useToast();
  const qc = useQueryClient();
  const end = useRef<HTMLDivElement>(null);
  const { data, isLoading, error } = useQuery<any>({ queryKey: ['inbox', 'thread', 'customer', customerId], queryFn: () => api.get(`/inbox/customers/${customerId}/thread`), refetchInterval: 20_000 });
  const templates = useQuery<any[]>({ queryKey: ['templates'], queryFn: () => api.get('/inbox/templates') });
  const c = data?.customer;
  const [via, setVia] = useState<ReplyVia>(tab.reply);
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [result, setResult] = useState<SendResultData | null>(null);

  // New customer or tab → sensible default ("Reply via" follows the tab, if the customer can be reached that way).
  useEffect(() => {
    setVia(pickVia(tab.reply, c));
    setResult(null);
  }, [customerId, tab.reply, c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
    qc.invalidateQueries({ queryKey: ['inbox', 'unread'] });
  }, [data?.messages?.length, qc]);

  const send = useMutation({
    mutationFn: () => api.post<SendResultData>('/inbox/start', { customerId, channel: via, text: text.trim(), subject: via === 'EMAIL' ? subject || undefined : undefined }),
    onSuccess: (r) => {
      setResult(r);
      setText('');
      qc.invalidateQueries({ queryKey: ['inbox'] });
      if (r.sent) toast.success(via === 'EMAIL' ? 'Email sent' : 'WhatsApp message sent');
      else if (r.status === 'LOGGED') toast.success(via === 'CALL' ? 'Call logged' : 'Note added');
    },
    onError: toast.error,
  });

  if (isLoading) return <Loading />;
  if (error || !c) return <ErrorBox error={error} />;

  const phone = c.whatsapp || c.phone;
  const v = VIA.find((x) => x.key === via)!;
  const offline = (via === 'WHATSAPP' && status?.whatsapp?.status !== 'CONNECTED') || (via === 'EMAIL' && status?.email?.status !== 'CONNECTED');
  const tpls = (templates.data ?? []).filter((t) => t.channel === via);
  const disabledReason = (k: ReplyVia) => ((k === 'WHATSAPP' || k === 'CALL') && !phone ? 'No phone number saved' : k === 'EMAIL' && !c.email ? 'No email address saved' : null);
  const submit = () => text.trim() && !send.isPending && send.mutate();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-ink-line px-4 py-3">
        <Link to={`/inbox?tab=${tab.key}`} className="lg:hidden" aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <Avatar name={c.name} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-ink">{c.name}</div>
          <div className="truncate text-xs text-ink-muted">{[c.phone, c.email, c.city].filter(Boolean).join(' · ') || 'No contact details'}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {c.phone && (
            <a href={telLink(c.phone)} className="btn-outline btn-sm" onClick={() => setVia('CALL')} title="Starts the call on this device, then log the outcome below">
              <Phone className="h-3.5 w-3.5" /> Call now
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
        {!!c.enquiries.length && (
          <div className="flex w-full flex-wrap gap-1">
            {c.enquiries.map((e: any) => (
              <Link key={e.id} to={`/enquiries/${e.id}`} className="flex items-center gap-1 rounded-full border border-ink-line px-2 py-0.5 text-xs hover:bg-mint-soft" title={e.packageInterest ?? ''}>
                {tabByKey(sourceToTab(e.source)).key !== 'all' && tabByKey(sourceToTab(e.source)).icon('h-3 w-3')}
                {e.code} <EnquiryStatus status={e.status} />
              </Link>
            ))}
          </div>
        )}
      </header>

      <div className="scroll-thin min-h-0 flex-1 space-y-2 overflow-y-auto bg-[#F4F1EA] p-4 dark:bg-navy-900">
        {data.messages.length ? (
          data.messages.map((m: any) => <Bubble key={m.id} m={m} />)
        ) : (
          <Empty title={`No messages with ${c.name.split(' ')[0]} yet`} hint="Start the conversation below. Everything you send or log is saved here for the whole team." />
        )}
        <div ref={end} />
      </div>

      <footer className="space-y-2 border-t border-ink-line p-3">
        <SendResult result={result} label={via === 'EMAIL' ? 'Email' : 'WhatsApp message'} />
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">Reply via</span>
          {VIA.map((x) => {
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
                  'inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-semibold transition',
                  via === x.key ? (x.key === 'WHATSAPP' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : x.key === 'NOTE' ? 'border-amber-400 bg-amber-50 text-amber-900' : 'border-forest bg-mint-soft text-forest') : 'border-ink-line bg-white text-ink-body hover:bg-mint-soft dark:bg-navy-800',
                  reason && 'cursor-not-allowed opacity-40',
                )}
              >
                {x.icon} {x.label}
              </button>
            );
          })}
        </div>
        {offline && <div className="text-[11px] text-amber-700">{via === 'WHATSAPP' ? 'WhatsApp API offline: the message is saved and you get a button to send it from WhatsApp.' : 'Email offline: the email is saved and opens your email app to send.'}</div>}
        {via === 'CALL' && (
          <div className="flex flex-wrap gap-1">
            {CALL_OUTCOMES.map((o) => (
              <button key={o} type="button" className="chip !py-0.5 bg-slate-100 text-ink-body hover:bg-mint-soft" onClick={() => setText(o)}>
                {o.replace(' – ', '')}
              </button>
            ))}
          </div>
        )}
        {!!tpls.length && (
          <select className="input" value="" onChange={(e) => setText(renderVars(tpls.find((t) => t.key === e.target.value)?.body ?? '', c.name))}>
            <option value="">Insert template…</option>
            {tpls.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        {via === 'EMAIL' && <input className="input" placeholder="Subject (default: TravelBit Holidays)" value={subject} onChange={(e) => setSubject(e.target.value)} />}
        <div className="flex gap-2">
          <textarea
            className={clsx('input min-h-[44px]', via === 'NOTE' && '!bg-amber-50/60')}
            rows={2}
            placeholder={v.placeholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
            }}
          />
          <button className={clsx('shrink-0 self-end', via === 'WHATSAPP' ? 'btn-wa' : 'btn-forest')} disabled={!text.trim() || send.isPending} onClick={submit}>
            <Send className="h-4 w-4" /> <span className="hidden sm:inline">{send.isPending ? 'Saving…' : v.button}</span>
          </button>
        </div>
        <div className="text-[10px] text-ink-faint">Ctrl + Enter to send.</div>
      </footer>
    </div>
  );
}
