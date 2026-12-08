import { ExternalLink } from 'lucide-react';
import { Notice } from './ui';

export interface SendResultData {
  sent: boolean;
  status?: string;
  reason?: string;
  fallbackUrl?: string;
}

/**
 * Honest delivery feedback: "Sent" only when the provider accepted the message.
 * Otherwise we show why, plus the wa.me / mailto fallback the consultant can use.
 */
export function SendResult({ result, label = 'Message' }: { result: SendResultData | null | undefined; label?: string }) {
  if (!result) return null;
  if (result.sent) return <Notice tone="success">{label} sent and accepted by the provider.</Notice>;
  if (result.status === 'LOGGED') return <Notice tone="info">Logged on the timeline.</Notice>;
  return (
    <Notice tone="warn">
      <div className="font-semibold">{label} was NOT sent automatically.</div>
      {result.reason && <div className="text-xs opacity-90">{result.reason}</div>}
      {result.fallbackUrl && (
        <a href={result.fallbackUrl} target="_blank" rel="noreferrer" className="btn-wa btn-sm mt-2">
          <ExternalLink className="h-3.5 w-3.5" /> Open {result.fallbackUrl.startsWith('mailto') ? 'email app' : 'WhatsApp'} and send manually
        </a>
      )}
    </Notice>
  );
}
