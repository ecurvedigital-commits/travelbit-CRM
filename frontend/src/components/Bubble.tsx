import clsx from 'clsx';
import { Mail, MessageCircle, Phone, StickyNote } from 'lucide-react';
import { StatusPill } from './StatusChip';
import { dateTime } from '../utils/format';

const LABEL: Record<string, string> = { WHATSAPP: 'WhatsApp', EMAIL: 'Email', MESSENGER: 'Messenger', INSTAGRAM: 'Instagram', CALL: 'Call log', SMS: 'SMS', NOTE: 'Internal note' };
const ACCOUNT_LABEL: Record<string, string> = { whatsapp: 'no. 1', whatsapp2: 'no. 2', smtp: 'account 1', gmail: 'account 2' };

/* eslint-disable @typescript-eslint/no-explicit-any */
export function Bubble({ m }: { m: any }) {
  // Internal notes are for the team only, never sent: shown centred so nobody mistakes them for a message.
  if (m.channel === 'NOTE' || m.direction === 'INTERNAL') {
    return (
      <div className="flex justify-center">
        <div className="max-w-[85%] rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 shadow-sm dark:border-amber-700/50 dark:bg-amber-900/30 dark:text-amber-100">
          <div className="mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider opacity-70">
            <StickyNote className="h-3 w-3" /> Internal note · not visible to the customer
          </div>
          <div className="whitespace-pre-wrap break-words">{m.body}</div>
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
  return (
    <div className={clsx('flex', out ? 'justify-end' : 'justify-start')}>
      <div
        className={clsx(
          'max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm',
          isCall
            ? 'border border-orange-200 bg-orange-50 text-ink dark:border-orange-700/50 dark:bg-orange-900/30 dark:text-slate-100'
            : out
              ? 'rounded-br-sm bg-[#DCF8C6] text-ink dark:bg-forest dark:text-white'
              : 'rounded-bl-sm bg-white text-ink dark:bg-navy-700 dark:text-slate-100',
        )}
      >
        <div className="mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider opacity-60">
          {m.channel === 'WHATSAPP' || m.channel === 'MESSENGER' || m.channel === 'INSTAGRAM' ? <MessageCircle className="h-3 w-3" /> : m.channel === 'EMAIL' ? <Mail className="h-3 w-3" /> : <Phone className="h-3 w-3" />}
          {LABEL[m.channel] ?? m.channel} {m.meta?.account && ACCOUNT_LABEL[m.meta.account] && `· ${ACCOUNT_LABEL[m.meta.account]}`} {m.templateName && `· ${m.templateName}`}
        </div>
        {m.subject && <div className="font-semibold">{m.subject}</div>}
        <div className="whitespace-pre-wrap break-words">{m.body}</div>
        {m.mediaUrl && /^https:\/\//.test(m.mediaUrl) && (
          <a href={m.mediaUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs font-semibold underline">
            Open attachment
          </a>
        )}
        <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] opacity-70">
          {m.sentBy?.name && <span>{m.sentBy.name} ·</span>}
          {dateTime(m.createdAt)}
          {out && !isCall && <StatusPill status={m.status} />}
        </div>
        {m.status === 'NOT_SENT' && (
          <div className="mt-1 text-[11px] text-amber-800 dark:text-amber-300">
            Not delivered automatically{m.error ? ` – ${m.error}` : ''}.{' '}
            {m.fallbackUrl && (
              <a href={m.fallbackUrl} target="_blank" rel="noreferrer" className="font-semibold underline">
                Send manually
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
