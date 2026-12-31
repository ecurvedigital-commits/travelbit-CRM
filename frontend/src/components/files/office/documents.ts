/** Word documents: DOCX (Mammoth), ODT, RTF and the text of old binary DOC files. */
import { PreviewError } from '../types';
import { attr, esc, kid, kids, Package } from './html';

export async function docxHtml(buf: ArrayBuffer): Promise<string> {
  const mammoth = await import('mammoth');
  try {
    const { value } = await mammoth.convertToHtml({ arrayBuffer: buf }, { styleMap: ["p[style-name='Title'] => h1:fresh", "br[type='page'] => hr", 'u => u'] });
    return `<div class="page">${value || '<p>This document has no text.</p>'}</div>`;
  } catch {
    throw new PreviewError('This document is damaged and cannot be opened.');
  }
}

// ── ODT ──
type Look = { b?: boolean; i?: boolean; u?: boolean; color?: string; size?: string; align?: string };
function odfStyles(...docs: (Document | null)[]) {
  const styles = new Map<string, Look>();
  for (const d of docs)
    for (const s of d ? [...d.getElementsByTagName('*')].filter((e) => e.localName === 'style') : []) {
      const t = kid(s, 'text-properties');
      const p = kid(s, 'paragraph-properties');
      const color = attr(t, 'color');
      const align = attr(p, 'text-align');
      styles.set(attr(s, 'name') ?? '', {
        b: attr(t, 'font-weight') === 'bold',
        i: attr(t, 'font-style') === 'italic',
        u: !!attr(t, 'text-underline-style') && attr(t, 'text-underline-style') !== 'none',
        color: /^#[0-9a-f]{6}$/i.test(color ?? '') ? color! : undefined,
        size: /^[\d.]+pt$/.test(attr(t, 'font-size') ?? '') ? attr(t, 'font-size')! : undefined,
        align: align === 'end' ? 'right' : align === 'center' || align === 'justify' ? align : undefined,
      });
    }
  return styles;
}
export const lookCss = (l: Look | undefined, size = (s: string) => s) =>
  l ? [l.b && 'font-weight:700', l.i && 'font-style:italic', l.u && 'text-decoration:underline', l.color && `color:${l.color}`, l.size && `font-size:${size(l.size)}`, l.align && `text-align:${l.align}`].filter(Boolean).join(';') : '';

export function odfRenderer(pkg: Package, size?: (s: string) => string) {
  const styles = odfStyles(pkg.xml('styles.xml'), pkg.xml('content.xml'));
  const style = (el: Element) => {
    const css = lookCss(styles.get(attr(el, 'style-name') ?? ''), size);
    return css ? ` style="${css}"` : '';
  };
  const image = (el: Element) => {
    const src = pkg.image(attr(kid(el, 'image'), 'href') ?? '');
    return src ? `<img alt="" src="${src}">` : '';
  };
  const render = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return esc(n.textContent ?? '');
    if (!(n instanceof Element)) return '';
    const all = () => [...n.childNodes].map(render).join('');
    switch (n.localName) {
      case 'p':
        return `<p${style(n)}>${all()}</p>`;
      case 'h': {
        const l = Math.min(6, Math.max(1, Number(attr(n, 'outline-level')) || 1));
        return `<h${l}${style(n)}>${all()}</h${l}>`;
      }
      case 'span':
        return `<span${style(n)}>${all()}</span>`;
      case 's':
        return '&nbsp;'.repeat(Math.min(200, Number(attr(n, 'c')) || 1));
      case 'tab':
        return '&emsp;';
      case 'line-break':
        return '<br>';
      case 'list':
        return `<ul>${kids(n, 'list-item', 'list-header').map((i) => `<li>${[...i.childNodes].map(render).join('')}</li>`).join('')}</ul>`;
      case 'table':
        return `<table>${[...n.getElementsByTagName('*')].filter((e) => e.localName === 'table-row').map((r) => `<tr>${kids(r, 'table-cell').map((c) => `<td colspan="${Math.min(100, Number(attr(c, 'number-columns-spanned')) || 1)}" rowspan="${Math.min(1000, Number(attr(c, 'number-rows-spanned')) || 1)}">${[...c.childNodes].map(render).join('')}</td>`).join('')}</tr>`).join('')}</table>`;
      case 'frame':
        return kid(n, 'image') ? image(n) : all();
      case 'tracked-changes':
      case 'annotation':
      case 'sequence-decls':
      case 'forms':
      case 'title':
      case 'desc':
      case 'notes':
        return '';
      default:
        return all();
    }
  };
  return { render, image, styles, style };
}

export function odtHtml(buf: ArrayBuffer): string {
  const pkg = new Package(buf);
  assertOpen(pkg);
  const body = kid(pkg.xml('content.xml')?.documentElement, 'body', 'text');
  if (!body) throw new PreviewError('This document is damaged and cannot be opened.');
  return `<div class="page">${odfRenderer(pkg).render(body)}</div>`;
}

/** ODF keeps the file list readable and marks each encrypted part in it. */
export function assertOpen(pkg: Package) {
  const m = pkg.xml('META-INF/manifest.xml');
  if (m && [...m.getElementsByTagName('*')].some((e) => e.localName === 'encryption-data')) throw new PreviewError('This document is password-protected. Download it and open it with the password.');
}

// ── RTF ──
const SKIP = new Set('fonttbl colortbl stylesheet info pict object header footer headerl headerr headerf footerl footerr footerf listtable listoverridetable rsidtbl generator themedata colorschememapping datastore latentstyles xmlnstbl fldinst shpinst nonshppict bkmkstart bkmkend template'.split(' '));

export function rtfHtml(buf: ArrayBuffer): string {
  const s = new TextDecoder('latin1').decode(buf);
  const cp = /\\ansicpg(\d+)/.exec(s.slice(0, 2000))?.[1] ?? '1252';
  let ansi: TextDecoder;
  try {
    ansi = new TextDecoder(`windows-${cp}`);
  } catch {
    ansi = new TextDecoder('windows-1252');
  }
  interface State { b: boolean; i: boolean; u: boolean; skip: boolean; uc: number; fs: number; align: string; table: boolean }
  let st: State = { b: false, i: false, u: false, skip: false, uc: 1, fs: 24, align: '', table: false };
  const stack: State[] = [];
  const out: string[] = [];
  let para = '';
  let cells: string[] = [];
  let rows: string[] = [];
  let bytes: number[] = [];
  let skipChars = 0;
  const put = (t: string) => {
    if (st.skip || !t) return;
    const css = [st.b && 'font-weight:700', st.i && 'font-style:italic', st.u && 'text-decoration:underline', st.fs !== 24 && `font-size:${st.fs / 2}pt`].filter(Boolean).join(';');
    para += css ? `<span style="${css}">${esc(t)}</span>` : esc(t);
  };
  const flushBytes = () => {
    if (bytes.length) put(ansi.decode(new Uint8Array(bytes)));
    bytes = [];
  };
  const endTable = () => {
    if (rows.length) out.push(`<table>${rows.join('')}</table>`);
    rows = [];
  };
  const endPara = () => {
    if (st.table) return void (para += '<br>');
    endTable();
    out.push(`<p${st.align ? ` style="text-align:${st.align}"` : ''}>${para}</p>`);
    para = '';
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{') {
      flushBytes();
      stack.push({ ...st });
    } else if (c === '}') {
      flushBytes();
      st = stack.pop() ?? st;
    } else if (c === '\\') {
      const n = s[i + 1];
      if (n === "'") {
        const v = parseInt(s.slice(i + 2, i + 4), 16);
        i += 3;
        if (skipChars > 0) skipChars--;
        else if (!st.skip && !Number.isNaN(v)) bytes.push(v);
        continue;
      }
      flushBytes();
      if (n === '*') {
        st.skip = true;
        i++;
        continue;
      }
      if (!/[a-z]/i.test(n ?? '')) {
        put(n === '~' ? '\u00a0' : n === '_' ? '-' : n === '-' ? '' : n === '\n' || n === '\r' ? '' : (n ?? ''));
        if (n === '\n' || n === '\r') endPara();
        i++;
        continue;
      }
      const m = /^([a-z]+)(-?\d+)? ?/i.exec(s.slice(i + 1, i + 50))!;
      i += m[0].length;
      const w = m[1];
      const v = m[2] === undefined ? undefined : Number(m[2]);
      if (SKIP.has(w)) st.skip = true;
      else if (w === 'bin') i += Math.max(0, v ?? 0);
      else if (w === 'u' && v !== undefined) {
        put(String.fromCharCode(v < 0 ? v + 65536 : v));
        skipChars = st.uc;
      } else if (w === 'uc') st.uc = v ?? 1;
      else if (st.skip) continue;
      else if (w === 'b') st.b = v !== 0;
      else if (w === 'i') st.i = v !== 0;
      else if (w === 'ul') st.u = v !== 0;
      else if (w === 'ulnone') st.u = false;
      else if (w === 'fs') st.fs = Math.min(144, Math.max(12, v ?? 24));
      else if (w === 'plain') Object.assign(st, { b: false, i: false, u: false, fs: 24 });
      else if (w === 'pard') Object.assign(st, { align: '', table: false });
      else if (w === 'intbl') st.table = true;
      else if (w === 'qc') st.align = 'center';
      else if (w === 'qr') st.align = 'right';
      else if (w === 'qj') st.align = 'justify';
      else if (w === 'par' || w === 'sect') endPara();
      else if (w === 'line') para += '<br>';
      else if (w === 'tab') put('\u2003');
      else if (w === 'cell') {
        cells.push(`<td>${para.replace(/(<br>)+$/, '')}</td>`);
        para = '';
      } else if (w === 'row') {
        if (cells.length) rows.push(`<tr>${cells.join('')}</tr>`);
        cells = [];
      } else if (w === 'page') out.push('<hr>');
      else {
        const sym = ({ emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”' } as Record<string, string>)[w];
        if (sym) put(sym);
      }
    } else if (c !== '\r' && c !== '\n') {
      if (skipChars > 0) {
        skipChars--;
        continue;
      }
      if (st.skip) continue;
      flushBytes();
      let j = i;
      while (j < s.length && !'{}\\\r\n'.includes(s[j])) j++;
      put(ansi.decode(Uint8Array.from(s.slice(i, j), (x) => x.charCodeAt(0))));
      i = j - 1;
    }
  }
  flushBytes();
  if (para) endPara();
  endTable();
  return `<div class="page">${out.join('')}</div>`;
}

// ── DOC (Word 97–2003) ──
export async function docHtml(buf: ArrayBuffer): Promise<string> {
  const { CFB } = await import('xlsx');
  const damaged = new PreviewError('This document is damaged or in a very old Word format. Download it to open it.');
  let word: Uint8Array;
  let table: Uint8Array;
  try {
    const cfb = CFB.read(new Uint8Array(buf), { type: 'array' });
    const stream = (n: string) => CFB.find(cfb, n)?.content as unknown as ArrayLike<number> | undefined;
    if (stream('EncryptedPackage')) throw new PreviewError('This document is password-protected. Download it and open it with the password.');
    word = Uint8Array.from(stream('WordDocument')!);
    const flags = word[0x0a] | (word[0x0b] << 8);
    if (flags & 0x0100) throw new PreviewError('This document is password-protected. Download it and open it with the password.');
    table = Uint8Array.from(stream(flags & 0x0200 ? '1Table' : '0Table')!);
  } catch (e) {
    throw e instanceof PreviewError ? e : damaged;
  }
  const w = new DataView(word.buffer);
  const t = new DataView(table.buffer);
  let text = '';
  try {
    // The piece table says where each run of characters is stored, as UTF-16 or as single bytes.
    let p = w.getUint32(0x01a2, true);
    while (t.getUint8(p) === 1) p += 3 + t.getUint16(p + 1, true);
    if (t.getUint8(p) !== 2) throw damaged;
    const n = (t.getUint32(p + 1, true) - 4) / 12;
    p += 5;
    const main = w.getUint32(0x4c, true); // characters of the body, without footnotes and headers
    for (let i = 0; i < n; i++) {
      const from = t.getUint32(p + i * 4, true);
      const count = Math.min(t.getUint32(p + (i + 1) * 4, true), main) - from;
      if (count <= 0) continue;
      const fc = t.getUint32(p + (n + 1) * 4 + i * 8 + 2, true);
      const narrow = !!(fc & 0x40000000);
      const at = narrow ? (fc & 0x3fffffff) / 2 : fc & 0x3fffffff;
      text += new TextDecoder(narrow ? 'windows-1252' : 'utf-16le').decode(word.subarray(at, at + count * (narrow ? 1 : 2)));
    }
  } catch {
    throw damaged;
  }
  // Field codes (0x13 … 0x14 result 0x15): keep the result only.
  // eslint-disable-next-line no-control-regex
  text = text.replace(/\x13[^\x13\x14\x15]*\x14([^\x13\x15]*)\x15/g, '$1').replace(/\x13[^\x15]*\x15/g, '');
  const out: string[] = [];
  let row: string[] = [];
  let rows: string[] = [];
  // eslint-disable-next-line no-control-regex
  for (const m of text.matchAll(/([^\r\x07\x0c]*)([\r\x07\x0c]|$)/g)) {
    // eslint-disable-next-line no-control-regex
    const line = esc(m[1].replace(/\x0b/g, '\n').replace(/[\x00-\x08\x0e-\x1f]/g, '')).replace(/\n/g, '<br>');
    if (m[2] === '\x07') {
      // a cell; an empty one right after the last cell ends the row
      if (line === '' && row.length) {
        rows.push(`<tr>${row.join('')}</tr>`);
        row = [];
      } else row.push(`<td>${line}</td>`);
      continue;
    }
    if (rows.length) out.push(`<table>${rows.join('')}</table>`);
    rows = [];
    if (line || m[2]) out.push(`<p>${line}</p>`);
    if (m[2] === '\x0c') out.push('<hr>');
  }
  if (rows.length) out.push(`<table>${rows.join('')}</table>`);
  return `<div class="page">${out.join('')}</div>`;
}
