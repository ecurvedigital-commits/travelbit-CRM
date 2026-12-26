/**
 * Claude CRM assistant – a chat popup in the corner of every page; the page behind it stays usable.
 * It looks things up as the signed-in user; every change it prepares appears as a card
 * that does nothing until the user presses Confirm.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bot, Check, History, Loader2, Plus, Send, Trash2, X } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from './ui';

interface Item { role: 'user' | 'assistant'; text: string; tools?: string[] }
interface Action { id: string; tool: string; summary: string; input: Record<string, unknown>; status: 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'FAILED'; error: string | null; result: unknown; createdAt: string }
interface Live { running: boolean; text: string; reply: string; tools: string[]; error: string | null; stage?: string | null }
interface Chat { id: string; title: string; items: Item[]; actions: Action[] }

const TOOL_LABEL: Record<string, string> = {
  search_crm: 'searched the CRM',
  list_enquiries: 'listed enquiries',
  get_enquiry: 'opened an enquiry',
  get_customer_conversation: 'read the conversation',
  list_customers: 'searched customers',
  get_customer: 'opened a customer',
  list_bookings: 'listed bookings',
  get_booking: 'opened a booking',
  list_follow_ups: 'checked follow-ups',
  list_quotations: 'listed quotations',
  get_quotation: 'opened a quotation',
  list_packages: 'checked packages',
  get_lookups: 'loaded reference data',
  dashboard_summary: 'read the dashboard',
  run_report: 'ran a report',
};
const SUGGESTIONS = ['What are my follow-ups today?', 'Show my new HOT leads', 'Which bookings have a balance due this week?', 'Draft a WhatsApp reply to my latest enquiry'];
const STORE = 'tb-assistant-chat';

export function AssistantPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [chatId, setChatId] = useState<string | null>(() => localStorage.getItem(STORE));
  const [text, setText] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [optimistic, setOptimistic] = useState<string | null>(null);
  /** the turn being answered; kept on screen until the finished chat has been reloaded */
  const [turn, setTurn] = useState<(Live & { chatId: string }) | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const status = useQuery<{ available: boolean; model: string | null; reason: string | null }>({ queryKey: ['assistant', 'status'], queryFn: () => api.get('/assistant/status'), enabled: open, staleTime: 60_000 });
  const chats = useQuery<{ id: string; title: string; updatedAt: string }[]>({ queryKey: ['assistant', 'chats'], queryFn: () => api.get('/assistant/chats'), enabled: open && showHistory });
  const chat = useQuery<Chat>({
    queryKey: ['assistant', 'chat', chatId],
    queryFn: () => api.get(`/assistant/chats/${chatId}`),
    enabled: open && !!chatId,
    retry: false,
  });
  useEffect(() => {
    if (chat.error) {
      localStorage.removeItem(STORE);
      setChatId(null);
    }
  }, [chat.error]);
  useEffect(() => {
    if (chatId) localStorage.setItem(STORE, chatId);
  }, [chatId]);

  // The answer is written on the server and followed here, so refreshing the page or losing the connection does not lose it.
  const live = useQuery<Live>({
    queryKey: ['assistant', 'live', chatId],
    queryFn: () => api.get(`/assistant/chats/${chatId}/live`),
    enabled: open && !!chatId,
    staleTime: 0,
    retry: 1,
    refetchInterval: (q) => (!q.state.error && q.state.data?.running ? 1000 : false),
  });
  // If /live returns 404 (deleted/stale chat), stop the spinner cleanly instead of hanging forever.
  useEffect(() => {
    if (!live.error || !chatId) return;
    const statusCode = (live.error as { status?: number })?.status;
    if (statusCode === 404) {
      const asked = turn?.text;
      localStorage.removeItem(STORE);
      setChatId(null);
      setTurn(null);
      if (asked) setText((t) => t || asked);
      toast.error('This chat was not found on the server – started a new chat');
      return;
    }
    if (turn?.chatId === chatId) {
      const asked = turn.text;
      setTurn(null);
      if (asked) setText((t) => t || asked);
      toast.error('Lost connection to the assistant – please check and try again');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.error, chatId]);
  useEffect(() => {
    const l = live.data;
    if (!l || !chatId) return;
    if (l.running) return setTurn({ ...l, chatId });
    if (turn?.chatId !== chatId) return;
    let stale = false;
    const { text: asked } = turn;
    void (async () => {
      await qc.invalidateQueries({ queryKey: ['assistant', 'chat', chatId] });
      if (stale) return;
      const saved = qc.getQueryData<Chat>(['assistant', 'chat', chatId])?.items.filter((i) => i.role === 'user').at(-1)?.text === asked;
      if (!saved && !l.error) {
        setText((t) => t || asked);
        toast.error('The answer was interrupted – please send it again');
      }
      setTurn(null);
      void qc.invalidateQueries({ queryKey: ['assistant', 'chats'] });
    })();
    return () => {
      stale = true;
    };
    // `turn` is only read when the server's state changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.data, chatId]);

  const create = useMutation({ mutationFn: () => api.post<Chat>('/assistant/chats', {}) });
  const send = useMutation({
    mutationFn: async (t: string) => {
      const id = chatId ?? (await create.mutateAsync()).id;
      if (!chatId) setChatId(id);
      const started = await api.post<Live>(`/assistant/chats/${id}/messages`, { text: t, background: true });
      await qc.cancelQueries({ queryKey: ['assistant', 'live', id] }); // a poll sent before the start would say "not running"
      setTurn({ ...started, text: t, chatId: id });
      qc.setQueryData(['assistant', 'live', id], started);
      return id;
    },
    onMutate: (t) => setOptimistic(t),
    onSettled: () => {
      setOptimistic(null);
      void qc.invalidateQueries({ queryKey: ['assistant', 'live'] });
    },
    onError: (e, t) => {
      setText(t);
      toast.error(e);
    },
  });
  const decide = useMutation({
    mutationFn: ({ id, verb }: { id: string; verb: 'confirm' | 'reject' }) => api.post<Action>(`/assistant/actions/${id}/${verb}`, {}),
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: ['assistant', 'chat', chatId] });
      // the change happened through the normal CRM API – refresh what the user may be looking at
      for (const k of ['enquiry', 'enquiries', 'follow-ups', 'inbox', 'quotation', 'quotations', 'booking', 'dashboard']) qc.invalidateQueries({ queryKey: [k] });
      if (a.status === 'CONFIRMED') toast.success(resultLine(a) ?? 'Done');
      else if (a.status === 'FAILED') toast.error(a.error ?? 'It did not work');
      else toast.info('Cancelled');
    },
    onError: toast.error,
  });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/assistant/chats/${id}`),
    onSuccess: (_r, id) => {
      if (id === chatId) setChatId(null);
      qc.invalidateQueries({ queryKey: ['assistant', 'chats'] });
    },
    onError: toast.error,
  });

  useEffect(() => {
    // braces matter: scrollIntoView returns a Promise in newer browsers, and an effect may only return a cleanup function
    end.current?.scrollIntoView({ block: 'end' });
  }, [chat.data?.items.length, chat.data?.actions.length, optimistic, turn?.reply, turn?.tools.length, live.data?.error, open]);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;

  const current = turn?.chatId === chatId ? turn : null;
  const busy = send.isPending || !!current;
  const failed = !busy && live.data?.error ? live.data : null;
  const submit = (t = text) => {
    const v = t.trim();
    if (!v || busy) return;
    setText('');
    send.mutate(v);
  };
  const items = chat.data?.items ?? [];
  const actions = chat.data?.actions ?? [];
  const unavailable = status.data && !status.data.available;

  return createPortal(
    <aside
      role="dialog"
      aria-label="CRM assistant" data-assistant
      className="animate-pop-in fixed inset-0 z-40 flex flex-col overflow-hidden bg-white shadow-lift sm:inset-auto sm:bottom-5 sm:right-5 sm:h-[min(640px,calc(100dvh-6.5rem))] sm:w-[400px] sm:rounded-2xl sm:border sm:border-ink-line"
    >
      <header className="flex items-center gap-1 border-b border-ink-line px-3 py-2.5">
        <div className="mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-forest text-white">
          <Bot className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold">{chat.data?.title && chat.data.title !== 'New chat' ? chat.data.title : 'CRM assistant'}</div>
          <div className="truncate text-[11px] text-ink-muted">Claude · you confirm every change</div>
        </div>
        <button className="btn-ghost btn-sm !px-2" title="Chat history" aria-label="Chat history" onClick={() => setShowHistory((v) => !v)}>
          <History className="h-4 w-4" />
        </button>
        <button className="btn-ghost btn-sm !px-2" title="New chat" aria-label="New chat" onClick={() => { setChatId(null); setShowHistory(false); localStorage.removeItem(STORE); }}>
          <Plus className="h-4 w-4" />
        </button>
        <button className="btn-ghost btn-sm !px-2" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </button>
      </header>

      {showHistory && (
        <div className="max-h-64 overflow-y-auto border-b border-ink-line bg-slate-50 text-sm">
          {chats.isLoading ? (
            <div className="p-3 text-ink-muted">Loading…</div>
          ) : !chats.data?.length ? (
            <div className="p-3 text-ink-muted">No earlier chats.</div>
          ) : (
            chats.data.map((c) => (
              <div key={c.id} className={clsx('flex items-center gap-2 px-4 py-2 hover:bg-white', c.id === chatId && 'bg-white font-semibold')}>
                <button className="min-w-0 flex-1 truncate text-left" onClick={() => { setChatId(c.id); setShowHistory(false); }}>
                  {c.title}
                </button>
                <span className="shrink-0 text-[11px] text-ink-faint">{new Date(c.updatedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span>
                <button className="shrink-0 text-ink-faint hover:text-danger" aria-label="Delete chat" onClick={() => confirm('Delete this chat?') && del.mutate(c.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      <div className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto bg-[#F7F5F0] p-4">
        {unavailable && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {status.data!.reason}
            {can('settings.system') && (
              <div className="mt-1">
                <Link to="/settings?tab=integrations" className="font-semibold underline" onClick={onClose}>
                  Open Settings → Integrations
                </Link>
              </div>
            )}
          </div>
        )}
        {!items.length && !optimistic && !current && !failed && !unavailable && (
          <div className="space-y-3 pt-6 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-mint text-forest">
              <Bot className="h-6 w-6" />
            </div>
            <div className="font-semibold">How can I help?</div>
            <div className="mx-auto max-w-xs text-xs text-ink-muted">Ask about leads, follow-ups, quotations, bookings or payments – or ask me to add a note, schedule a follow-up, draft a quote or reply to a customer.</div>
            <div className="flex flex-col gap-1.5 pt-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="rounded-xl border border-ink-line bg-white px-3 py-2 text-left text-sm hover:bg-mint-soft" onClick={() => submit(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {items.map((m, i) => (
          <Bubble key={i} item={m} />
        ))}
        {(current || optimistic) && <Bubble item={{ role: 'user', text: current?.text ?? optimistic! }} />}
        {current && (current.reply || current.tools.length > 0) && <Bubble live item={{ role: 'assistant', text: current.reply, tools: current.tools }} />}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {current?.stage || (current?.reply ? 'Writing…' : current?.tools.length ? 'Preparing your answer…' : 'Thinking…')} <Elapsed />
          </div>
        )}
        {failed && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            <div>“{failed.text}” was not answered: {failed.error}</div>
            <button className="mt-1 font-semibold underline" onClick={() => submit(failed.text)}>
              Try again
            </button>
          </div>
        )}
        {actions.map((a) => (
          <ActionCard key={a.id} a={a} busy={decide.isPending && decide.variables?.id === a.id} onDecide={(verb) => decide.mutate({ id: a.id, verb })} />
        ))}
        <div ref={end} />
      </div>

      <footer className="border-t border-ink-line p-3">
        <div className="flex gap-2">
          <textarea
            className="input min-h-[44px] flex-1 resize-none"
            autoFocus
            rows={2}
            placeholder={unavailable ? 'The assistant is not set up yet' : 'Ask or tell the assistant…'}
            value={text}
            disabled={!!unavailable}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button className="btn-forest shrink-0 self-end" disabled={!text.trim() || busy || !!unavailable} onClick={() => submit()} aria-label="Send">
            <Send className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-1 text-[10px] text-ink-faint">Enter to send, Shift+Enter for a new line. AI can make mistakes – check before you confirm.</div>
      </footer>
    </aside>,
    document.body,
  );
}

/** Seconds since the question was sent, so a longer lookup does not look frozen. */
function Elapsed() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return s >= 3 ? <span className="tabular-nums">{s}s</span> : null;
}

/** The round chat button in the bottom corner of every page. */
export function AssistantLauncher({ onOpen, aboveQuickAdd, inInbox }: { onOpen: () => void; aboveQuickAdd: boolean; /** smaller, clear of the Send button; on phones the header button is used */ inInbox: boolean }) {
  return (
    <button
      className={clsx(
        'animate-pop-in fixed z-30 place-items-center rounded-full bg-forest text-white shadow-lift transition hover:scale-105 hover:bg-forest-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest',
        inInbox ? 'bottom-2 right-2 hidden h-11 w-11 sm:grid' : clsx('right-5 grid h-14 w-14 sm:bottom-5', aboveQuickAdd ? 'bottom-[5.5rem]' : 'bottom-5'),
      )}
      data-assistant-launcher
      onClick={onOpen}
      aria-label="Open CRM assistant"
      title="Ask the CRM assistant (Ctrl + J)"
    >
      <Bot className="h-6 w-6" />
    </button>
  );
}

function Bubble({ item, live }: { item: Item; live?: boolean }) {
  const user = item.role === 'user';
  return (
    <div className={clsx('flex', user ? 'justify-end' : 'justify-start')}>
      <div className={clsx('max-w-[88%] rounded-2xl px-3 py-2 text-sm shadow-sm', user ? 'rounded-br-sm bg-forest text-white' : 'rounded-bl-sm bg-white text-ink')}>
        {!!item.tools?.length && (
          <div className="mb-1 flex flex-wrap gap-1">
            {[...new Set(item.tools)].filter((t) => TOOL_LABEL[t]).map((t) => (
              <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-ink-muted">
                {TOOL_LABEL[t]}
              </span>
            ))}
          </div>
        )}
        {item.text ? <RichText text={item.text} /> : !user && !live && <span className="text-xs text-ink-muted">Prepared the changes below.</span>}
      </div>
    </div>
  );
}

const FIELD_LABEL: Record<string, string> = { enquiryId: 'Enquiry', customerId: 'Customer', bookingId: 'Booking', quotationId: 'Quotation', followUpId: 'Follow-up', assignedToId: 'Assign to', dueAt: 'When', body: 'Note', text: 'Message' };
const ID_KEYS = new Set(['enquiryId', 'customerId', 'bookingId', 'quotationId', 'followUpId', 'assignedToId', 'destinationId', 'packageId']);

function ActionCard({ a, busy, onDecide }: { a: Action; busy: boolean; onDecide: (verb: 'confirm' | 'reject') => void }) {
  const tone = { PENDING: 'border-saffron/60 bg-white', CONFIRMED: 'border-emerald-200 bg-emerald-50/60', REJECTED: 'border-ink-line bg-slate-50 opacity-70', FAILED: 'border-red-200 bg-red-50/60' }[a.status];
  const rows = Object.entries(a.input).filter(([k, v]) => v !== '' && v != null && !ID_KEYS.has(k));
  const link = a.input.enquiryId ? `/enquiries/${a.input.enquiryId}` : a.input.bookingId ? `/bookings/${a.input.bookingId}` : a.input.quotationId ? `/quotations/${a.input.quotationId}` : a.input.customerId ? `/customers/${a.input.customerId}` : null;
  return (
    <div className={clsx('rounded-xl border p-3 text-sm shadow-sm', tone)}>
      <div className="flex items-start gap-2">
        <span className="mt-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-ink-muted">{a.tool.replace(/_/g, ' ')}</span>
        <div className="min-w-0 flex-1 font-semibold">{a.summary}</div>
      </div>
      {!!rows.length && (
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs">
          {rows.map(([k, v]) => (
            <Fragment key={k}>
              <dt className="font-semibold capitalize text-ink-muted">{FIELD_LABEL[k] ?? k.replace(/([A-Z])/g, ' $1').toLowerCase()}</dt>
              <dd className="whitespace-pre-wrap break-words">{k === 'dueAt' || k === 'nextDueAt' ? fmtDate(String(v)) : Array.isArray(v) ? v.join(', ') : String(v)}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {link && (
        <Link to={link} className="mt-1 inline-block text-xs font-semibold text-forest underline">
          Open record
        </Link>
      )}
      {a.status === 'PENDING' ? (
        <div className="mt-3 flex justify-end gap-2">
          <button className="btn-outline btn-sm" disabled={busy} onClick={() => onDecide('reject')}>
            Cancel
          </button>
          <button className="btn-primary btn-sm" disabled={busy} onClick={() => onDecide('confirm')}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Confirm
          </button>
        </div>
      ) : (
        <div className={clsx('mt-2 text-xs font-semibold', a.status === 'CONFIRMED' ? 'text-emerald-700' : a.status === 'FAILED' ? 'text-red-700' : 'text-ink-muted')}>
          {a.status === 'CONFIRMED' ? `Done${resultLine(a) ? ` – ${resultLine(a)}` : ''}` : a.status === 'FAILED' ? `Failed – ${a.error}` : 'Cancelled'}
        </div>
      )}
    </div>
  );
}

const fmtDate = (s: string) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

/** One honest line about what the CRM did (e.g. a message saved but not delivered). */
function resultLine(a: Action): string | null {
  const r = (a.result ?? {}) as Record<string, unknown>;
  if (a.tool === 'send_customer_message' || a.tool === 'send_quotation') {
    if (r.sent === true) return 'sent';
    if (r.status === 'LOGGED') return 'saved';
    if (r.sent === false) return `not delivered automatically${r.reason ? ` (${r.reason})` : ''}${r.fallbackUrl ? ' – open the chat to send it manually' : ''}`;
  }
  if (a.tool === 'draft_quotations' && Array.isArray(r.quotations)) return `${r.quotations.length} draft(s) created`;
  if (a.tool === 'create_enquiry' && typeof r.code === 'string') return `created ${r.code}`;
  return null;
}

/** Minimal, safe Markdown: paragraphs, bullet / numbered lists, **bold**, `code`. */
function RichText({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const L = list;
    blocks.push(
      L.ordered ? (
        <ol key={blocks.length} className="ml-4 list-decimal space-y-0.5">{L.items.map((t, i) => <li key={i}>{inline(t)}</li>)}</ol>
      ) : (
        <ul key={blocks.length} className="ml-4 list-disc space-y-0.5">{L.items.map((t, i) => <li key={i}>{inline(t)}</li>)}</ul>
      ),
    );
    list = null;
  };
  for (const line of text.split('\n')) {
    const b = line.match(/^\s*[-*•]\s+(.*)$/);
    const n = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (b || n) {
      const ordered = !!n;
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, items: [] };
      }
      list.items.push((b ?? n)![1]);
      continue;
    }
    flush();
    if (!line.trim()) continue;
    const h = line.match(/^#{1,4}\s+(.*)$/);
    blocks.push(h ? <div key={blocks.length} className="font-bold">{inline(h[1])}</div> : <p key={blocks.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="space-y-1.5 break-words [overflow-wrap:anywhere]">{blocks}</div>;
}

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part.startsWith('`') && part.endsWith('`') ? <code key={i} className="rounded bg-slate-100 px-1 text-[12px]">{part.slice(1, -1)}</code> : <Fragment key={i}>{part}</Fragment>,
  );
}
