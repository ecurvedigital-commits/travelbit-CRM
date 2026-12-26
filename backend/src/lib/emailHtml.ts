/** HTML bodies of emails: plain text → what Gmail sends, branded TravelBit HTML, and incoming HTML → safe to keep. */

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const LINK = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

function linkify(line: string, linkStyle = ''): string {
  const styleAttr = linkStyle ? ` style="${linkStyle}"` : '';
  return line
    .split(LINK)
    .map((part, i) => {
      if (i % 2 === 0) return escapeHtml(part);
      const tail = part.match(/[.,;:!?)\]]+$/)?.[0] ?? '';
      const target = tail ? part.slice(0, -tail.length) : part;
      const href = /^https?:/i.test(target) ? target : /^www\./i.test(target) ? `https://${target}` : `mailto:${target}`;
      return `<a href="${escapeHtml(href)}" target="_blank"${styleAttr}>${escapeHtml(target)}</a>${escapeHtml(tail)}`;
    })
    .join('');
}

/** Formats escaped inline text: links + safe **bold** markers. */
function richInline(line: string): string {
  const parts = line.split(/(\*\*[^*\n]+\*\*)/g);
  return parts
    .map((p) => {
      if (p.startsWith('**') && p.endsWith('**') && p.length > 4) {
        return `<strong style="color:#0F172B;font-weight:700">${linkify(p.slice(2, -2), 'color:#08342C;text-decoration:underline')}</strong>`;
      }
      return linkify(p, 'color:#08342C;text-decoration:underline;word-break:break-word');
    })
    .join('');
}

/** Converts plain text into email-safe paragraphs and clean bullet lists. */
function bodyToRichHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  const blocks: string[] = [];
  let para: string[] = [];
  let bullets: string[] = [];

  const flushPara = () => {
    if (!para.length) return;
    blocks.push(`<p style="margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#1E293B">${para.map((l) => richInline(l)).join('<br>')}</p>`);
    para = [];
  };
  const flushBullets = () => {
    if (!bullets.length) return;
    const rows = bullets
      .map(
        (item) =>
          `<tr><td valign="top" style="padding:3px 10px 3px 0;color:#FEA116;font-size:16px;line-height:1.4;font-weight:700">&#8226;</td><td valign="top" style="padding:3px 0;font-size:14px;line-height:1.6;color:#1E293B">${richInline(item)}</td></tr>`,
      )
      .join('');
    blocks.push(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px 0;width:100%">${rows}</table>`);
    bullets = [];
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      flushPara();
      flushBullets();
      continue;
    }
    const bulletMatch = trimmed.match(/^(?:[-•*])\s+(.+)$/);
    if (bulletMatch) {
      flushPara();
      bullets.push(bulletMatch[1]);
    } else {
      flushBullets();
      para.push(trimmed);
    }
  }
  flushPara();
  flushBullets();
  return blocks.join('');
}

/** The same markup Gmail's own compose window produces: one <div> per line, clickable links. */
export function textToGmailHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  return `<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:small;color:#222222">${lines.map((l) => `<div>${l.trim() ? linkify(l.trimEnd()) : '<br>'}</div>`).join('')}</div>`;
}

export interface EmailHighlight {
  label: string;
  value: string;
  accent?: boolean;
}

export interface EmailCta {
  label: string;
  url: string;
}

export interface EmailCompanyInfo {
  name?: string;
  shortName?: string;
  website?: string;
  email?: string;
  mobile?: string;
  whatsapp?: string;
  tollFree?: string;
  address?: string;
  supportHours?: string;
  logoUrl?: string;
}

export interface BrandedEmailInput {
  subject?: string;
  text: string;
  company: EmailCompanyInfo;
  /** Optional inline logo source (e.g. "cid:travelbit-logo" or an https:// URL). */
  logoSrc?: string;
  badge?: string;
  heading?: string;
  highlights?: EmailHighlight[];
  cta?: EmailCta;
  attachmentNote?: string;
  footerNote?: string;
  /** Threaded replies ("Re: …") use a lighter branded header + signature so threads stay clean. */
  compact?: boolean;
}

const safeHttpUrl = (url?: string) => (url && /^https?:\/\//i.test(url.trim()) ? url.trim() : '');
const safeImgSrc = (url?: string) => (url && /^(https?:\/\/|cid:)/i.test(url.trim()) ? url.trim() : '');
const waLink = (phone?: string) => {
  const digits = (phone || '').replace(/\D/g, '');
  return digits.length >= 10 ? `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}` : '';
};

function renderHeader(company: EmailCompanyInfo, brandName: string, badge?: string, logoSrc?: string): string {
  const logo = safeImgSrc(logoSrc) || safeHttpUrl(company.logoUrl);
  const logoBlock = logo
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="44" height="44" style="width:44px;height:44px;border-radius:10px;background:#FFFFFF;padding:3px"><img src="${escapeHtml(logo)}" alt="${escapeHtml(brandName)}" width="38" height="38" style="display:block;width:38px;height:38px;border:0;outline:none;text-decoration:none;border-radius:7px"></td></tr></table>`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="40" height="40" style="width:40px;height:40px;border-radius:10px;background:#FEA116;color:#08342C;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:800;letter-spacing:-0.5px">${escapeHtml(brandName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || 'TB')}</td></tr></table>`;
  const badgeHtml = badge
    ? `<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(254,161,22,0.18);border:1px solid rgba(254,161,22,0.45);color:#FEA116;font-size:10px;font-weight:700;letter-spacing:0.9px;text-transform:uppercase">${escapeHtml(badge)}</span>`
    : '';
  return `
    <tr>
      <td style="background:#08342C;padding:22px 28px;border-bottom:4px solid #FEA116">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
          <tr>
            <td valign="middle" width="52" style="padding-right:12px">${logoBlock}</td>
            <td valign="middle">
              <div style="font-size:18px;font-weight:800;color:#FFFFFF;line-height:1.2;letter-spacing:-0.2px">${escapeHtml(brandName)}</div>
              <div style="font-size:11px;color:#DCECE5;margin-top:2px;letter-spacing:0.3px">Curated Pilgrimage &amp; Holiday Experiences</div>
            </td>
            <td valign="middle" align="right" style="padding-left:10px">${badgeHtml}</td>
          </tr>
        </table>
      </td>
    </tr>`;
}

function renderHighlights(items?: EmailHighlight[]): string {
  const clean = (items ?? []).filter((x) => x.label && x.value);
  if (!clean.length) return '';
  const rows = clean
    .map(
      (item, i) => `
      <tr>
        <td style="padding:10px 14px;${i > 0 ? 'border-top:1px solid #DCECE5;' : ''}font-size:12px;color:#475569;font-weight:600;text-transform:uppercase;letter-spacing:0.4px;width:40%">${escapeHtml(item.label)}</td>
        <td align="right" style="padding:10px 14px;${i > 0 ? 'border-top:1px solid #DCECE5;' : ''}font-size:${item.accent ? '18px' : '14px'};color:${item.accent ? '#08342C' : '#0F172B'};font-weight:${item.accent ? '800' : '600'}">${escapeHtml(item.value)}</td>
      </tr>`,
    )
    .join('');
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:18px 0;background:#F2F7F4;border:1px solid #DCECE5;border-radius:10px;overflow:hidden">
      ${rows}
    </table>`;
}

function renderCta(cta?: EmailCta): string {
  const url = safeHttpUrl(cta?.url);
  if (!cta?.label || !url) return '';
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 8px 0">
      <tr>
        <td align="center" bgcolor="#FEA116" style="border-radius:8px;background:#FEA116">
          <a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:13px 28px;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;color:#0F172B;text-decoration:none;border-radius:8px;letter-spacing:0.2px">${escapeHtml(cta.label)} &rarr;</a>
        </td>
      </tr>
    </table>`;
}

function renderFooter(company: EmailCompanyInfo, brandName: string, footerNote?: string): string {
  const site = safeHttpUrl(company.website);
  const wa = waLink(company.whatsapp || company.mobile);
  const contacts: string[] = [];
  if (company.tollFree) contacts.push(`Toll-Free: <strong style="color:#FFFFFF">${escapeHtml(company.tollFree)}</strong>`);
  if (company.mobile) contacts.push(`Call: <a href="tel:${escapeHtml(company.mobile.replace(/[^+\d]/g, ''))}" style="color:#FEA116;text-decoration:none">${escapeHtml(company.mobile)}</a>`);
  if (wa) contacts.push(`<a href="${escapeHtml(wa)}" target="_blank" style="color:#FEA116;text-decoration:none;font-weight:700">WhatsApp Us</a>`);
  if (company.email) contacts.push(`<a href="mailto:${escapeHtml(company.email)}" style="color:#DCECE5;text-decoration:none">${escapeHtml(company.email)}</a>`);
  if (site) contacts.push(`<a href="${escapeHtml(site)}" target="_blank" style="color:#DCECE5;text-decoration:none">${escapeHtml(site.replace(/^https?:\/\//i, ''))}</a>`);
  return `
    <tr>
      <td style="background:#0F172B;padding:22px 28px;color:#CBD5E1;font-size:12px;line-height:1.6">
        ${footerNote ? `<div style="margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,0.12);color:#FEA116;font-size:12px;font-weight:600">${escapeHtml(footerNote)}</div>` : ''}
        <div style="font-size:13px;font-weight:700;color:#FFFFFF;margin-bottom:4px">${escapeHtml(company.name || brandName)}</div>
        ${contacts.length ? `<div style="margin-bottom:6px">${contacts.join(' &nbsp;&middot;&nbsp; ')}</div>` : ''}
        ${company.address ? `<div style="color:#94A3B8;font-size:11px;margin-bottom:4px">${escapeHtml(company.address)}</div>` : ''}
        ${company.supportHours ? `<div style="color:#94A3B8;font-size:11px">Support: ${escapeHtml(company.supportHours)}</div>` : ''}
      </td>
    </tr>`;
}

/**
 * Branded TravelBit Holidays responsive HTML email template (table-based, inline CSS
 * for Gmail / Outlook / Apple Mail).
 * Use `compact: true` for conversational "Re:" replies so threads stay clean.
 */
export function brandedEmailHtml(input: BrandedEmailInput): string {
  const brandName = input.company.shortName || input.company.name || 'TravelBit Holidays';
  const preheader = input.text.replace(/\s+/g, ' ').trim().slice(0, 140);
  const bodyHtml = bodyToRichHtml(input.text);

  if (input.compact) {
    const wa = waLink(input.company.whatsapp || input.company.mobile);
    const site = safeHttpUrl(input.company.website);
    const logo = safeImgSrc(input.logoSrc) || safeHttpUrl(input.company.logoUrl);
    const sigLinks = [
      input.company.mobile ? `<a href="tel:${escapeHtml(input.company.mobile.replace(/[^+\d]/g, ''))}" style="color:#08342C;text-decoration:none">${escapeHtml(input.company.mobile)}</a>` : '',
      wa ? `<a href="${escapeHtml(wa)}" target="_blank" style="color:#08342C;text-decoration:none;font-weight:600">WhatsApp</a>` : '',
      site ? `<a href="${escapeHtml(site)}" target="_blank" style="color:#08342C;text-decoration:none">${escapeHtml(site.replace(/^https?:\/\//i, ''))}</a>` : '',
    ].filter(Boolean);
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#FFFFFF;font-family:Arial,Helvetica,sans-serif;color:#1E293B">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preheader)}</div>
  <div style="max-width:600px;padding:12px 4px;border-top:3px solid #FEA116">
    ${bodyHtml}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px;padding-top:12px;border-top:1px solid #DCECE5;width:100%">
      <tr>
        ${logo ? `<td valign="middle" width="42" style="padding-right:10px"><img src="${escapeHtml(logo)}" alt="${escapeHtml(brandName)}" width="34" height="34" style="display:block;width:34px;height:34px;border:0;border-radius:6px"></td>` : ''}
        <td valign="middle" style="font-size:12px;line-height:1.5;color:#475569">
          <strong style="color:#08342C;font-size:13px">${escapeHtml(brandName)}</strong>
          ${input.footerNote ? `<span style="color:#64748B"> &middot; ${escapeHtml(input.footerNote)}</span>` : ''}
          ${sigLinks.length ? `<div style="margin-top:2px">${sigLinks.join(' &nbsp;|&nbsp; ')}</div>` : ''}
          ${input.company.tollFree ? `<div style="font-size:11px;color:#64748B">Toll-Free: ${escapeHtml(input.company.tollFree)}${input.company.supportHours ? ` &middot; ${escapeHtml(input.company.supportHours)}` : ''}</div>` : ''}
        </td>
      </tr>
    </table>
  </div>
</body></html>`;
  }

  const headingHtml = input.heading
    ? `<h1 style="margin:0 0 14px 0;font-size:21px;line-height:1.3;font-weight:800;color:#08342C;letter-spacing:-0.3px">${escapeHtml(input.heading)}</h1>`
    : '';
  const attachmentHtml = input.attachmentNote
    ? `<div style="margin:18px 0 4px 0;padding:10px 14px;background:#FFF8EB;border:1px solid #FDE2AE;border-radius:8px;font-size:13px;color:#7C4A03">&#128206; ${escapeHtml(input.attachmentNote)}</div>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.subject || brandName)}</title></head>
<body style="margin:0;padding:0;background:#F1F5F3;font-family:Arial,Helvetica,sans-serif;color:#1E293B;-webkit-font-smoothing:antialiased">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preheader)}</div>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#F1F5F3;padding:24px 12px">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="max-width:600px;width:100%;background:#FFFFFF;border-radius:14px;overflow:hidden;box-shadow:0 4px 18px rgba(8,52,44,0.08);border:1px solid #DCECE5">
          ${renderHeader(input.company, brandName, input.badge, input.logoSrc)}
          <tr>
            <td style="padding:28px 28px 24px 28px">
              ${headingHtml}
              ${bodyHtml}
              ${renderHighlights(input.highlights)}
              ${renderCta(input.cta)}
              ${attachmentHtml}
            </td>
          </tr>
          ${renderFooter(input.company, brandName, input.footerNote)}
        </table>
      </td>
    </tr>
  </table>
</body></html>`;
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
