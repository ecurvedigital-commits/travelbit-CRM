/** Presentations: PPTX and ODP with their layout, and the text of old binary PPT files. */
import { PreviewError } from '../types';
import { assertOpen, odfRenderer } from './documents';
import { attr, esc, kid, kids, Package } from './html';

const DAMAGED = 'This presentation is damaged and cannot be opened.';
const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
const slideNo = (i: number, n: number) => `<div class="num">Slide ${i + 1} of ${n}</div>`;

// ── PPTX ──
interface Box { x: number; y: number; w: number; h: number }
type Map2 = (b: Box) => Box;

export function pptxHtml(buf: ArrayBuffer): string {
  const pkg = new Package(buf);
  const pres = pkg.xml('ppt/presentation.xml')?.documentElement;
  if (!pres) throw new PreviewError(DAMAGED);
  const W = Number(attr(kid(pres, 'sldSz'), 'cx')) || 9144000;
  const H = Number(attr(kid(pres, 'sldSz'), 'cy')) || 6858000;
  const rels = pkg.rels('ppt/presentation.xml');
  const slides = kids(kid(pres, 'sldIdLst'), 'sldId')
    .map((s) => rels.get(s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? attr(s, 'id') ?? '')?.target)
    .filter((t): t is string => !!t);
  if (!slides.length) throw new PreviewError('This presentation has no slides.');
  const font = (hundredths: number) => `${((hundredths * 127) / W * 100).toFixed(3)}cqw`; // 1/100 pt = 127 EMU

  const themes = new Map<string, Map<string, string>>();
  const themeOf = (master: string) => {
    if (!themes.has(master)) {
      const file = [...pkg.rels(master).values()].find((r) => r.type === 'theme')?.target;
      const m = new Map<string, string>();
      for (const c of kids(kid(pkg.xml(file ?? '')?.documentElement, 'themeElements', 'clrScheme'))) {
        const v = attr(c.children[0], 'lastClr') ?? attr(c.children[0], 'val');
        if (/^[0-9a-f]{6}$/i.test(v ?? '')) m.set(c.localName, `#${v}`);
      }
      const map = kid(pkg.xml(master)?.documentElement, 'clrMap');
      for (const [a, d] of [['tx1', 'dk1'], ['tx2', 'dk2'], ['bg1', 'lt1'], ['bg2', 'lt2']]) m.set(a, m.get(attr(map, a) ?? d) ?? (a.startsWith('tx') ? '#000000' : '#ffffff'));
      themes.set(master, m);
    }
    return themes.get(master)!;
  };

  const render = (path: string) => {
    const root = pkg.xml(path)?.documentElement;
    const layoutPath = [...pkg.rels(path).values()].find((r) => r.type === 'slideLayout')?.target ?? '';
    const masterPath = [...pkg.rels(layoutPath).values()].find((r) => r.type === 'slideMaster')?.target ?? '';
    const layout = pkg.xml(layoutPath)?.documentElement;
    const master = pkg.xml(masterPath)?.documentElement;
    const theme = themeOf(masterPath);
    const colour = (fill: Element | undefined) => {
      const c = fill?.children[0];
      const v = attr(c, 'val');
      if (c?.localName === 'srgbClr' && /^[0-9a-f]{6}$/i.test(v ?? '')) return `#${v}`;
      return c?.localName === 'schemeClr' ? theme.get(v ?? '') : undefined;
    };
    const tree = (r: Element | undefined) => kid(r, 'cSld', 'spTree');
    const ph = (sp: Element) => kid(sp, 'nvSpPr', 'nvPr', 'ph') ?? kid(sp, 'nvPicPr', 'nvPr', 'ph');
    const isTitle = (t: string) => t === 'title' || t === 'ctrTitle';
    /** The placeholder this shape takes its place and size from. */
    const parents = (sp: Element) => {
      const p = ph(sp);
      if (!p) return [];
      const type = attr(p, 'type') ?? 'body';
      const idx = attr(p, 'idx');
      return [layout, master].flatMap((r) => {
        const all = kids(tree(r), 'sp', 'pic').filter(ph);
        const same = all.find((s) => idx && attr(ph(s), 'idx') === idx) ?? all.find((s) => (attr(ph(s), 'type') ?? 'body') === type || (isTitle(type) && isTitle(attr(ph(s), 'type') ?? '')) || (type === 'subTitle' && attr(ph(s), 'type') === 'body'));
        return same ? [same] : [];
      });
    };
    const box = (xfrm: Element | undefined): Box | null => {
      const [o, e] = [kid(xfrm, 'off'), kid(xfrm, 'ext')];
      return o && e ? { x: Number(attr(o, 'x')), y: Number(attr(o, 'y')), w: Number(attr(e, 'cx')), h: Number(attr(e, 'cy')) } : null;
    };
    const place = (b: Box, map: Map2, rot?: string | null) => {
      const m = map(b);
      return `left:${pct(m.x, W)};top:${pct(m.y, H)};width:${pct(m.w, W)};height:${pct(m.h, H)}${Number(rot) ? `;transform:rotate(${Number(rot) / 60000}deg)` : ''}`;
    };

    const text = (body: Element | undefined, type: string | null, chain: Element[], base = 1800) => {
      if (!body) return '';
      const listStyle = kid(master, 'txStyles', type && isTitle(type) ? 'titleStyle' : type && type !== 'sldNum' && type !== 'ftr' && type !== 'dt' ? 'bodyStyle' : 'otherStyle');
      const shrink = (Number(attr(kid(body, 'bodyPr', 'normAutofit'), 'fontScale')) || 100000) / 100000;
      return kids(body, 'p')
        .map((p) => {
          const pPr = kid(p, 'pPr');
          const lvl = `lvl${(Number(attr(pPr, 'lvl')) || 0) + 1}pPr`;
          const inherited = [kid(body, 'lstStyle', lvl), ...chain.map((c) => kid(c, 'txBody', 'lstStyle', lvl)), type ? kid(listStyle, lvl) : undefined].filter((x): x is Element => !!x);
          const find = (get: (rPr: Element | undefined, pp: Element) => string | null | undefined) => inherited.map((pp) => get(kid(pp, 'defRPr'), pp)).find((v) => v != null);
          const runs = kids(p, 'r', 'br', 'fld')
            .map((r) => {
              if (r.localName === 'br') return '<br>';
              const rPr = kid(r, 'rPr');
              const size = Number(attr(rPr, 'sz') ?? find((d) => attr(d, 'sz'))) || base;
              const col = colour(kid(rPr, 'solidFill')) ?? find((d) => colour(kid(d, 'solidFill')));
              const bold = attr(rPr, 'b') ?? find((d) => attr(d, 'b'));
              const css = [`font-size:${font(size * shrink)}`, col && `color:${col}`, bold === '1' && 'font-weight:700', attr(rPr, 'i') === '1' && 'font-style:italic', attr(rPr, 'u') && attr(rPr, 'u') !== 'none' && 'text-decoration:underline'].filter(Boolean).join(';');
              return `<span style="${css}">${esc(kid(r, 't')?.textContent ?? '')}</span>`;
            })
            .join('');
          const align = ({ ctr: 'center', r: 'right', just: 'justify' } as Record<string, string>)[attr(pPr, 'algn') ?? find((_d, pp) => attr(pp, 'algn')) ?? ''];
          const none = kid(pPr, 'buNone') || (!kid(pPr, 'buChar') && !kid(pPr, 'buAutoNum') && (find((_d, pp) => (kid(pp, 'buNone') ? 'none' : kid(pp, 'buChar') || kid(pp, 'buAutoNum') ? 'yes' : null)) ?? 'none') === 'none');
          const depth = Number(attr(pPr, 'lvl')) || 0;
          const bullet = runs && !none ? `<span style="font-size:${font(base)}">• </span>` : '';
          return `<p style="${align ? `text-align:${align};` : ''}${depth ? `padding-left:${depth * 3}cqw;` : ''}">${bullet}${runs || '&nbsp;'}</p>`;
        })
        .join('');
    };

    const shapes = (parent: Element | undefined, file: string, map: Map2, skipPh: boolean): string =>
      kids(parent)
        .map((el): string => {
          if (el.localName === 'AlternateContent') return shapes(kid(el, 'Fallback') ?? kid(el, 'Choice'), file, map, skipPh);
          if (el.localName === 'grpSp') {
            const x = kid(el, 'grpSpPr', 'xfrm');
            const [o, co, ce] = [box(x), kid(x, 'chOff'), kid(x, 'chExt')];
            if (!o || !co || !ce) return shapes(el, file, map, skipPh);
            const [sx, sy] = [o.w / (Number(attr(ce, 'cx')) || 1), o.h / (Number(attr(ce, 'cy')) || 1)];
            return shapes(el, file, (b) => map({ x: o.x + (b.x - Number(attr(co, 'x'))) * sx, y: o.y + (b.y - Number(attr(co, 'y'))) * sy, w: b.w * sx, h: b.h * sy }), skipPh);
          }
          if (el.localName === 'graphicFrame') {
            const b = box(kid(el, 'xfrm'));
            if (!b) return '';
            const tbl = kid(el, 'graphic', 'graphicData', 'tbl');
            if (!tbl) return `<div style="${place(b, map)};border:1px dashed #94a3b8;display:grid;place-items:center;color:#64748b;font-size:1.6cqw">Chart or diagram – download the file to see it</div>`;
            return `<div style="${place(b, map)}"><table>${kids(tbl, 'tr').map((r) => `<tr>${kids(r, 'tc').filter((c) => !attr(c, 'hMerge') && !attr(c, 'vMerge')).map((c) => `<td colspan="${Math.min(100, Number(attr(c, 'gridSpan')) || 1)}" rowspan="${Math.min(100, Number(attr(c, 'rowSpan')) || 1)}">${text(kid(c, 'txBody'), null, [])}</td>`).join('')}</tr>`).join('')}</table></div>`;
          }
          if (el.localName !== 'sp' && el.localName !== 'pic') return '';
          if (skipPh && ph(el)) return ''; // "Click to add title" of the layout
          const chain = parents(el);
          const x = [el, ...chain].map((s) => kid(s, 'spPr', 'xfrm')).find((v) => box(v));
          const b = box(x);
          if (!b) return '';
          if (el.localName === 'pic') {
            const src = pkg.image(pkg.rels(file).get(attr(kid(el, 'blipFill', 'blip'), 'embed') ?? '')?.target ?? '');
            return src ? `<img alt="" src="${src}" style="${place(b, map, attr(x, 'rot'))}">` : '';
          }
          const type = ph(el) ? (attr(ph(el), 'type') ?? 'body') : null;
          const fill = colour(kid(el, 'spPr', 'solidFill'));
          const line = colour(kid(el, 'spPr', 'ln', 'solidFill'));
          const round = ({ ellipse: '50%', roundRect: '1.5cqw' } as Record<string, string>)[attr(kid(el, 'spPr', 'prstGeom'), 'prst') ?? ''];
          const anchor = [el, ...chain].map((s) => attr(kid(s, 'txBody', 'bodyPr'), 'anchor')).find(Boolean);
          const css = [place(b, map, attr(x, 'rot')), 'padding:.5cqw 1cqw', `justify-content:${anchor === 'ctr' ? 'center' : anchor === 'b' ? 'flex-end' : 'flex-start'}`, fill && `background:${fill}`, line && `border:1px solid ${line}`, round && `border-radius:${round}`].filter(Boolean).join(';');
          return `<div class="box" style="${css}">${text(kid(el, 'txBody'), type, chain)}</div>`;
        })
        .join('');

    const bg = [root, layout, master].map((r) => kid(r, 'cSld', 'bg')).find(Boolean);
    const bgPic = [[root, path], [layout, layoutPath], [master, masterPath]].map(([r, f]) => pkg.image(pkg.rels(f as string).get(attr(kid(r as Element | undefined, 'cSld', 'bg', 'bgPr', 'blipFill', 'blip'), 'embed') ?? '')?.target ?? '')).find(Boolean);
    const back = colour(kid(bg, 'bgPr', 'solidFill')) ?? colour(bg ? kid(bg, 'bgRef') : undefined) ?? '#ffffff';
    const same: Map2 = (b) => b;
    const inherited = attr(root, 'showMasterSp') === '0' ? '' : (attr(layout, 'showMasterSp') === '0' ? '' : shapes(tree(master), masterPath, same, true)) + shapes(tree(layout), layoutPath, same, true);
    return `<div class="slide" style="aspect-ratio:${W}/${H};background:${back};color:${theme.get('tx1')}">${bgPic ? `<img alt="" src="${bgPic}" style="inset:0;width:100%;height:100%;object-fit:cover">` : ''}${inherited}${shapes(tree(root), path, same, false)}</div>`;
  };
  return slides.map((s, i) => render(s) + slideNo(i, slides.length)).join('');
}

// ── ODP ──
const cm = (v: string | null) => {
  const m = /^(-?[\d.]+)(cm|mm|in|pt)$/.exec(v ?? '');
  return m ? Number(m[1]) * { cm: 1, mm: 0.1, in: 2.54, pt: 2.54 / 72 }[m[2] as 'cm'] : 0;
};

export function odpHtml(buf: ArrayBuffer): string {
  const pkg = new Package(buf);
  assertOpen(pkg);
  const pages = kids(kid(pkg.xml('content.xml')?.documentElement, 'body', 'presentation'), 'page');
  if (!pages.length) throw new PreviewError(DAMAGED);
  const layout = [...(pkg.xml('styles.xml')?.getElementsByTagName('*') ?? [])].find((e) => e.localName === 'page-layout-properties' && attr(e, 'page-width'));
  const W = cm(attr(layout, 'page-width')) || 28;
  const H = cm(attr(layout, 'page-height')) || 21;
  const size = (pt: number) => `${(((pt * 2.54) / 72 / W) * 100).toFixed(3)}cqw`;
  const { render } = odfRenderer(pkg, (s) => size(parseFloat(s)));
  const shape = (el: Element): string => {
    if (el.localName === 'g') return kids(el).map(shape).join('');
    if (!['frame', 'custom-shape', 'rect', 'ellipse'].includes(el.localName)) return '';
    const css = `left:${pct(cm(attr(el, 'x')), W)};top:${pct(cm(attr(el, 'y')), H)};width:${pct(cm(attr(el, 'width')), W)};height:${pct(cm(attr(el, 'height')), H)}`;
    const pic = pkg.image(attr(kid(el, 'image'), 'href') ?? '');
    if (pic) return `<img alt="" src="${pic}" style="${css}">`;
    const title = /title/.test(attr(el, 'class') ?? '');
    const body = kid(el, 'text-box') ?? el;
    return `<div class="box" style="${css};font-size:${size(title ? 40 : 24)}">${kids(body, 'p', 'list', 'h', 'table').map(render).join('')}</div>`;
  };
  return pages.map((p, i) => `<div class="slide" style="aspect-ratio:${W}/${H}">${kids(p).map(shape).join('')}</div>${slideNo(i, pages.length)}`).join('');
}

// ── PPT (PowerPoint 97–2003) ──
export async function pptHtml(buf: ArrayBuffer): Promise<string> {
  const { CFB } = await import('xlsx');
  let d: DataView;
  try {
    const cfb = CFB.read(new Uint8Array(buf), { type: 'array' });
    if (CFB.find(cfb, 'EncryptedPackage') || CFB.find(cfb, 'EncryptedSummary')) throw new PreviewError('This presentation is password-protected. Download it and open it with the password.');
    d = new DataView(Uint8Array.from(CFB.find(cfb, 'PowerPoint Document')!.content as unknown as ArrayLike<number>).buffer);
  } catch (e) {
    throw e instanceof PreviewError ? e : new PreviewError(DAMAGED);
  }
  // The file is a tree of records: 8-byte header (version/instance, type, length); version 0xF holds other records.
  const SLIDE = 0x03ee;
  const LIST = 0x0ff0;
  const PERSIST = 0x03f3;
  const slides: string[][] = [];
  const outline: string[][] = [];
  const walk = (from: number, to: number, into: string[] | null, inList: boolean) => {
    for (let p = from; p + 8 <= to; ) {
      const head = d.getUint16(p, true);
      const type = d.getUint16(p + 2, true);
      const end = Math.min(to, p + 8 + d.getUint32(p + 4, true));
      const bytes = () => new Uint8Array(d.buffer, p + 8, end - p - 8);
      if (type === SLIDE) {
        const t: string[] = [];
        slides.push(t);
        walk(p + 8, end, t, false);
      } else if (type === LIST) {
        if (head >> 4 === 0) walk(p + 8, end, null, true); // instance 0 = slides (1 = masters, 2 = notes)
      } else if (type === PERSIST && inList) {
        into = [];
        outline.push(into);
      } else if (type === 0x0fa0 && into) into.push(new TextDecoder('utf-16le').decode(bytes()));
      else if (type === 0x0fa8 && into) into.push(new TextDecoder('windows-1252').decode(bytes()));
      else if ((head & 0xf) === 0xf && type !== 0x03f8 && type !== 0x03f0) walk(p + 8, end, into, inList); // not masters or notes
      p = end;
    }
  };
  walk(0, d.byteLength, null, false);
  // Titles and bodies are kept in the outline, text boxes in the slide itself. Both lists run in slide order.
  const n = outline.length || slides.length;
  const all = Array.from({ length: n }, (_, i) => [...new Set([...(outline[i] ?? []), ...(slides[i] ?? [])])]);
  if (!all.some((s) => s.length)) throw new PreviewError('This old PowerPoint file has no text to show. Download it to open it.');
  return all
    .map((t, i) => `<div class="slide textonly">${t.map((x, k) => esc(x).split(/[\r\v]/).map((l) => (k === 0 ? `<h2>${l}</h2>` : `<p>${l}</p>`)).join('')).join('') || '<p>(no text)</p>'}</div>${slideNo(i, all.length)}`)
    .join('');
}
