/** HTML bodies of emails: plain text → what Gmail sends, and incoming HTML → safe to keep. */

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const LINK = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

function linkify(line: string): string {
  return line
    .split(LINK)
    .map((part, i) => {
      if (i % 2 === 0) return escapeHtml(part);
      const tail = part.match(/[.,;:!?)\]]+$/)?.[0] ?? '';
      const target = tail ? part.slice(0, -tail.length) : part;
      const href = /^https?:/i.test(target) ? target : /^www\./i.test(target) ? `https://${target}` : `mailto:${target}`;
      return `<a href="${escapeHtml(href)}" target="_blank">${escapeHtml(target)}</a>${escapeHtml(tail)}`;
    })
    .join('');
}

/** The same markup Gmail's own compose window produces: one <div> per line, clickable links. */
export function textToGmailHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  return `<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:small;color:#222222">${lines.map((l) => `<div>${l.trim() ? linkify(l.trimEnd()) : '<br>'}</div>`).join('')}</div>`;
}

const MAX_HTML = 1_000_000;

/**
 * Incoming HTML as stored. It is only ever shown inside a sandboxed frame without scripts; this also removes
 * what could move that frame elsewhere. Returns '' when there is nothing worth keeping.
 */
export function storableHtml(html: string | false | undefined): string {
  if (!html) return '';
  const strip = (s: string) =>
    s
      .replace(/\u0000/g, '')
      .replace(/<script\b[\s\S]*?(<\/script\s*>|$)/gi, '')
      .replace(/<(iframe|object|embed)\b[\s\S]*?(<\/\1\s*>|$)/gi, '')
      .replace(/<(meta|base|link)\b[^>]*>/gi, '');
  let out = strip(html);
  if (out.length > MAX_HTML) out = out.replace(/src\s*=\s*(["'])data:[^"']*\1/gi, ''); // very large inline pictures
  return out.length > MAX_HTML ? '' : out.trim();
}
