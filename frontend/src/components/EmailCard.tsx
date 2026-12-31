/** One email, laid out the way Gmail shows it: subject, round avatar, sender <address>, "to me", date, full message. */
import { useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Paperclip } from 'lucide-react';
import { api } from '../services/api';
import { StatusPill } from './StatusChip';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Mailboxes = { emailAccounts?: { key: string; label: string }[]; emailFrom?: { label: string } | null };

export const emailSubject = (m: any): string => m.subject || m.meta?.subject || '';

/** Received mails are stored as "subject, blank line, text"; the heading already shows the subject. */
function plainBody(m: any): string {
  let body: string = m.body ?? '';
  const s = m.direction === 'INBOUND' ? m.meta?.subject : null;
  if (s && body.startsWith(s)) body = body.slice(s.length);
  return body
    .replace(/\[(https?:\/\/|cid:)[^\]]*\]/gi, '') // addresses of pictures in the text version
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function Linkified({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s<>"]+)/g).map((part, i) => {
        if (i % 2 === 0) return part;
        const tail = part.match(/[.,;:!?)\]]+$/)?.[0] ?? '';
        const url = tail ? part.slice(0, -tail.length) : part;
        return (
          <span key={i}>
            <a href={url} target="_blank" rel="noreferrer" title={url} className="text-[#1155cc] underline">
              {url.length > 60 ? `${url.slice(0, 57)}…` : url}
            </a>
            {tail}
          </span>
        );
      })}
    </>
  );
}

const FRAME_HEAD =
  '<meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank"><style>html{overflow-y:hidden}html,body{height:auto!important;min-height:0!important}body{margin:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222;overflow-wrap:break-word}img{max-width:100%}a{color:#15c}</style>';

/** The sender's own formatting. The frame is sandboxed without scripts or forms, so a mail can never act inside the CRM. */
function HtmlBody({ id, fallback }: { id: string; fallback: ReactNode }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const { data, isLoading } = useQuery<{ html: string }>({ queryKey: ['email-html', id], queryFn: () => api.get(`/inbox/messages/${id}/html`), staleTime: Infinity });
  if (isLoading) return <div className="py-4 text-sm text-[#5f6368]">Loading…</div>;
  if (!data?.html) return <>{fallback}</>;
  const fit = () => {
    const doc = ref.current?.contentDocument;
    if (!doc?.body) return;
    const measure = () => setHeight(Math.min(20_000, Math.max(doc.body.scrollHeight, doc.body.offsetHeight)));
    measure();
    new ResizeObserver(measure).observe(doc.body); // pictures that load later
  };
  return <iframe ref={ref} title="Email" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={FRAME_HEAD + data.html} onLoad={fit} style={{ height }} className="block w-full border-0 bg-white" />;
}

const COLORS = ['#1a73e8', '#d93025', '#188038', '#e37400', '#9334e6', '#c5221f', '#007b83', '#5f6368'];
const colorOf = (s: string) => COLORS[[...s].reduce((n, ch) => n + ch.charCodeAt(0), 0) % COLORS.length];

function gmailDate(v: string) {
  const d = new Date(v);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  const day = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  return d.toDateString() === new Date().toDateString() ? time : `${day}, ${time}`;
}

export function EmailCard({ m, contact, startOpen, extras, footer }: { m: any; contact?: { name?: string | null; email?: string | null }; startOpen?: boolean; extras?: ReactNode; footer?: ReactNode }) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? !!startOpen;
  const { data: boxes } = useQuery<Mailboxes>({ queryKey: ['inbox', 'status'], queryFn: () => api.get('/inbox/status'), staleTime: 60_000 });
  const out = m.direction === 'OUTBOUND';
  const mailbox = boxes?.emailAccounts?.find((a) => a.key === m.meta?.account)?.label ?? (out ? boxes?.emailFrom?.label : undefined) ?? '';
  const customerEmail = (!out && m.meta?.from) || contact?.email || '';
  const name = out ? 'TravelBit Holidays' : contact?.name || customerEmail || 'Customer';
  const address = out ? mailbox : customerEmail;
  const text = plainBody(m);
  const files: string[] = Array.isArray(m.meta?.attachments) ? m.meta.attachments.filter((a: any) => typeof a === 'string') : [];
  const plain = (
    <div className="whitespace-pre-wrap break-words text-sm leading-normal [font-family:Arial,Helvetica,sans-serif] [overflow-wrap:anywhere]">
      <Linkified text={text} />
    </div>
  );
  return (
    <article className="rounded-xl border border-[#e0e3e7] bg-white px-4 py-3 text-[#202124] [font-family:Roboto,Arial,sans-serif]">
      {open && <h3 className="mb-3 break-words text-xl font-normal leading-snug text-[#1f1f1f] [font-family:inherit]">{emailSubject(m) || '(no subject)'}</h3>}
      <button type="button" className="flex w-full items-start gap-3 text-left" onClick={() => setToggled(!open)} aria-expanded={open}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-lg text-white" style={{ background: out ? '#e37400' : colorOf(name) }}>
          {name.trim()[0]?.toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-sm">
              <b className="font-bold">{name}</b> {open && address && <span className="text-xs text-[#5f6368]">&lt;{address}&gt;</span>}
            </span>
            <span className="shrink-0 text-xs text-[#5f6368]" title={new Date(m.createdAt).toLocaleString('en-IN')}>
              {gmailDate(m.createdAt)}
            </span>
          </span>
          <span className="block truncate text-xs text-[#5f6368]">{open ? `to ${out ? contact?.email || contact?.name || 'customer' : mailbox || 'me'}` : `${emailSubject(m)}${text ? ` – ${text.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`}</span>
        </span>
      </button>
      {open && (
        <div className="mt-4 min-w-0 sm:pl-[52px]">
          {m.meta?.html ? <HtmlBody id={m.id} fallback={plain} /> : plain}
          {!!files.length && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-[#eceff1] pt-3">
              {files.map((f, i) => (
                <span key={i} title="Only the name of this file was saved. Open the email in your mailbox to see it." className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#dadce0] px-3 py-1 text-xs">
                  <Paperclip className="h-3 w-3 shrink-0" /> <span className="truncate">{f}</span>
                </span>
              ))}
            </div>
          )}
          {extras}
        </div>
      )}
      {out && (
        <div className="mt-2 flex items-center justify-end gap-1.5 text-[11px] text-[#5f6368]">
          {m.sentBy?.name && <span>Sent by {m.sentBy.name}</span>}
          <StatusPill status={m.status} />
        </div>
      )}
      {footer}
    </article>
  );
}
