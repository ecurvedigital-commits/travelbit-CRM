import clsx from 'clsx';
import { ExternalLink, FileText, MessageCircle, Phone, Sparkles, StickyNote } from 'lucide-react';
import { StatusPill } from './StatusChip';
import { dateTime } from '../utils/format';
import { EmailCard } from './EmailCard';

const LABEL: Record<string, string> = { WHATSAPP: 'WhatsApp', EMAIL: 'Email', MESSENGER: 'Messenger', INSTAGRAM: 'Instagram', CALL: 'Call log', SMS: 'SMS', NOTE: 'Internal note' };
const ACCOUNT_LABEL: Record<string, string> = { whatsapp: 'no. 1', whatsapp2: 'no. 2', smtp: 'account 1', gmail: 'account 2' };

interface AttachmentItem {
  type?: string;
  url: string;
  name?: string;
  mimeType?: string;
}

function isSafeUrl(u: string) {
  return /^https?:\/\//i.test(u) || u.startsWith('/api/');
}

function inferKind(att: AttachmentItem): 'image' | 'video' | 'audio' | 'file' {
  const t = (att.type || '').toLowerCase();
  const mime = (att.mimeType || '').toLowerCase();
  const url = att.url.toLowerCase();
  if (t === 'image' || mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(url)) return 'image';
  if (t === 'video' || t === 'ig_reel' || mime.startsWith('video/') || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url)) return 'video';
  if (t === 'audio' || mime.startsWith('audio/') || /\.(mp3|ogg|wav|m4a|opus)(\?|$)/i.test(url)) return 'audio';
  return 'file';
}

function AttachmentPreview({ att }: { att: AttachmentItem }) {
  if (!isSafeUrl(att.url)) return null;
  const kind = inferKind(att);
  if (kind === 'image') {
    return (
      <a href={att.url} target="_blank" rel="noreferrer" className="mt-1.5 block overflow-hidden rounded-xl border border-black/10">
        <img src={att.url} alt={att.name || 'Image attachment'} className="max-h-64 w-full max-w-[280px] object-cover transition hover:opacity-95" loading="lazy" />
      </a>
    );
  }
  if (kind === 'video') {
    return (
      <div className="mt-1.5 space-y-1">
        <video src={att.url} controls playsInline preload="metadata" className="max-h-64 w-full max-w-[280px] rounded-xl bg-black/90" />
        <a href={att.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] font-semibold underline opacity-80 hover:opacity-100">
          <ExternalLink className="h-3 w-3" /> {att.type === 'ig_reel' ? 'Open Reel / Video' : 'Open video'}
        </a>
      </div>
    );
  }
  if (kind === 'audio') {
    return (
      <div className="mt-1.5">
        <audio src={att.url} controls className="max-w-[260px]" />
      </div>
    );
  }
  return (
    <a
      href={att.url}
      target="_blank"
      rel="noreferrer"
      className="mt-1.5 flex items-center gap-2 rounded-xl border border-black/10 bg-black/[0.04] px-2.5 py-2 text-xs font-medium text-ink transition hover:bg-black/[0.08]"
    >
      <FileText className="h-4 w-4 shrink-0 text-forest" />
      <span className="min-w-0 flex-1 truncate">{att.name || (att.type === 'share' ? 'Shared post / link' : 'Open attachment')}</span>
      <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" />
    </a>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** An outbound message that never left: not sent, failed, or queued and stuck for 15+ minutes. */
export function isUnsent(m: { direction?: string; status?: string; createdAt?: string }) {
  if (m.direction && m.direction !== 'OUTBOUND') return false;
  if (m.status === 'NOT_SENT' || m.status === 'FAILED') return true;
  return m.status === 'QUEUED' && !!m.createdAt && Date.now() - new Date(m.createdAt).getTime() > 15 * 60_000;
}

export function Bubble({ m, onDelete, onAiParse, aiBusy, contact, latestEmail }: { m: any; onDelete?: (id: string) => void; onAiParse?: (id: string) => void; aiBusy?: boolean; contact?: { name?: string | null; email?: string | null }; latestEmail?: boolean }) {
  const rawAtts: AttachmentItem[] = Array.isArray(m.meta?.attachments)
    ? m.meta.attachments.filter((a: any) => a && typeof a === 'object' && typeof a.url === 'string')
    : [];
  if (!rawAtts.length && typeof m.mediaUrl === 'string') {
    rawAtts.push({ type: m.meta?.type, url: m.mediaUrl, name: m.meta?.attachment });
  }

  // Internal notes are for the team only, never sent: shown centred so nobody mistakes them for a message.
  if (m.channel === 'NOTE' || m.direction === 'INTERNAL') {
    return (
      <div className="flex justify-center">
        <div className="max-w-[85%] rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 shadow-sm">
          <div className="mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider opacity-70">
            <StickyNote className="h-3 w-3" /> Internal note · not visible to the customer
          </div>
          <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body}</div>
          {rawAtts.map((a, i) => (
            <AttachmentPreview key={i} att={a} />
          ))}
          <div className="mt-1 text-right text-[10px] opacity-70">
            {m.sentBy?.name && <span>{m.sentBy.name} · </span>}
            {dateTime(m.createdAt)}
          </div>
        </div>
      </div>
    );
  }
  const out = m.direction === 'OUTBOUND';
  const isCall = m.channel === 'CALL';
  const extras = (
    <>
      {rawAtts.map((a, i) => (
        <AttachmentPreview key={i} att={a} />
      ))}
      {m.direction === 'INBOUND' && m.meta?.aiParse && (
        <div className="mt-1.5 flex items-start gap-1 rounded-lg bg-saffron-50 px-2 py-1 text-[11px] text-saffron-700">
          <Sparkles className="mt-0.5 h-3 w-3 shrink-0" />
          <span>
            AI: {String(m.meta.aiParse.docType ?? '').replace(/_/g, ' ').toLowerCase()} – {m.meta.aiParse.summary}
            {m.meta.aiParse.approvalId && ' · waiting for approval'}
          </span>
        </div>
      )}
      {onAiParse && m.direction === 'INBOUND' && rawAtts.some((a) => inferKind(a) !== 'video') && !m.meta?.aiParse && (
        <button type="button" disabled={aiBusy} onClick={() => onAiParse(m.id)} className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-saffron-50 px-2 py-0.5 text-[11px] font-semibold text-saffron-700 hover:bg-saffron-100 disabled:opacity-50">
          <Sparkles className="h-3 w-3" /> {aiBusy ? 'Reading…' : 'Read with AI'}
        </button>
      )}
    </>
  );
  const unsentRow = isUnsent(m) && (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-amber-800">
      <span>
        {m.status === 'FAILED' ? 'Delivery failed' : m.status === 'QUEUED' ? 'Stuck – not sent' : 'Not delivered automatically'}
        {m.error ? ` – ${m.error}` : ''}.
      </span>
      {m.fallbackUrl && (
        <a href={m.fallbackUrl} target="_blank" rel="noreferrer" className="font-semibold underline">
          Send manually
        </a>
      )}
      {onDelete && (
        <button type="button" onClick={() => confirm('Delete this unsent message?') && onDelete(m.id)} className="font-semibold text-red-700 underline hover:text-red-900">
          Delete
        </button>
      )}
    </div>
  );
  if (m.channel === 'EMAIL') return <EmailCard m={m} contact={contact} startOpen={latestEmail || isUnsent(m)} extras={extras} footer={unsentRow} />;
  return (
    <div className={clsx('flex', out ? 'justify-end' : 'justify-start')}>
      <div
        className={clsx(
          'max-w-[80%] min-w-0 rounded-2xl px-3 py-2 text-sm shadow-sm',
          isCall
            ? 'border border-orange-200 bg-orange-50 text-ink'
            : out
              ? 'rounded-br-sm bg-[#DCF8C6] text-ink'
              : 'rounded-bl-sm bg-white text-ink',
        )}
      >
        <div className="mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider opacity-60">
          {m.channel === 'WHATSAPP' || m.channel === 'MESSENGER' || m.channel === 'INSTAGRAM' ? <MessageCircle className="h-3 w-3" /> : <Phone className="h-3 w-3" />}
          {LABEL[m.channel] ?? m.channel} {m.meta?.account && ACCOUNT_LABEL[m.meta.account] && `· ${ACCOUNT_LABEL[m.meta.account]}`} {m.templateName && `· ${m.templateName}`}
        </div>
        {m.subject && <div className="font-semibold">{m.subject}</div>}
        {m.body && <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body}</div>}
        {extras}
        <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] opacity-70">
          {m.sentBy?.name && <span>{m.sentBy.name} ·</span>}
          {dateTime(m.createdAt)}
          {out && !isCall && <StatusPill status={m.status} />}
        </div>
        {unsentRow}
      </div>
    </div>
  );
}
