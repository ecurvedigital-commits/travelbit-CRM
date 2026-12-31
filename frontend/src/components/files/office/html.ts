/**
 * Helpers of the built-in Office renderers, used when the server has no LibreOffice.
 * They turn a document into HTML that is shown in a sandboxed frame without scripts or network.
 */
import { unzipSync, strFromU8 } from 'fflate';
import { PreviewError } from '../types';

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const MAX_UNPACKED = 250 * 1024 * 1024;
const IMG: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };

/** An Office file is a ZIP of XML and pictures. */
export class Package {
  private files: Record<string, Uint8Array>;
  constructor(buf: ArrayBuffer) {
    let total = 0;
    try {
      this.files = unzipSync(new Uint8Array(buf), {
        filter: (f) => {
          if (!/\.(xml|rels|png|jpe?g|gif|bmp|webp|svg)$/i.test(f.name)) return false;
          total += f.originalSize;
          if (total > MAX_UNPACKED) throw new PreviewError('This document is too large to preview. Download it to open it.');
          return true;
        },
      });
    } catch (e) {
      throw e instanceof PreviewError ? e : new PreviewError('This document is damaged and cannot be opened.');
    }
  }
  xml(name: string): Document | null {
    const f = this.files[name];
    return f ? new DOMParser().parseFromString(strFromU8(f), 'application/xml') : null;
  }
  image(name: string): string | null {
    const f = this.files[name];
    const mime = IMG[name.split('.').pop()!.toLowerCase()];
    if (!f || !mime) return null;
    let s = '';
    for (let i = 0; i < f.length; i += 0x8000) s += String.fromCharCode(...f.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(s)}`;
  }
  /** Relationship id → target path of one part. */
  rels(part: string): Map<string, { type: string; target: string }> {
    const dir = part.slice(0, part.lastIndexOf('/') + 1);
    const out = new Map<string, { type: string; target: string }>();
    for (const r of kids(this.xml(`${dir}_rels/${part.slice(dir.length)}.rels`)?.documentElement, 'Relationship')) {
      if (r.getAttribute('TargetMode') === 'External') continue;
      const t = r.getAttribute('Target') ?? '';
      const path: string[] = [];
      for (const seg of (t.startsWith('/') ? t.slice(1) : dir + t).split('/')) {
        if (seg === '..') path.pop();
        else if (seg && seg !== '.') path.push(seg);
      }
      out.set(r.getAttribute('Id') ?? '', { type: (r.getAttribute('Type') ?? '').split('/').pop()!, target: path.join('/') });
    }
    return out;
  }
}

/** Direct children by local name (Office prefixes vary between programs). */
export const kids = (el: Element | null | undefined, ...names: string[]) => (el ? [...el.children].filter((c) => !names.length || names.includes(c.localName)) : []);
export const kid = (el: Element | null | undefined, ...path: string[]): Element | undefined => path.reduce<Element | undefined>((e, n) => kids(e, n)[0], el ?? undefined);
/** An attribute whatever its prefix. */
export const attr = (el: Element | null | undefined, name: string) => (el ? ([...el.attributes].find((a) => a.localName === name)?.value ?? null) : null);

const CSS = `html{background:#e2e8f0}body{margin:0;padding:20px 12px;font:15px/1.55 Calibri,Carlito,'Noto Sans','Noto Sans Devanagari',Arial,sans-serif;color:#0f172b;overflow-wrap:anywhere}
.page{box-sizing:border-box;max-width:820px;margin:0 auto 20px;padding:clamp(18px,6vw,64px);background:#fff;box-shadow:0 1px 4px rgba(15,23,43,.18)}
.page img{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%;margin:.6em 0}td,th{border:1px solid #94a3b8;padding:4px 8px;vertical-align:top}td p,th p{margin:0}p{margin:0 0 .6em;min-height:1em}h1,h2,h3{line-height:1.25;margin:.8em 0 .4em}hr{border:0;border-top:1px dashed #94a3b8;margin:24px 0}
.plain{white-space:pre-wrap}.slide{position:relative;box-sizing:border-box;container-type:inline-size;width:100%;max-width:1000px;margin:0 auto 6px;background:#fff;overflow:hidden;box-shadow:0 1px 4px rgba(15,23,43,.25)}
.slide>div,.slide>img{position:absolute;box-sizing:border-box}.box{display:flex;flex-direction:column;line-height:1.2}.box p{margin:0;min-height:0}.slide table{width:100%;height:100%;margin:0;font-size:1.6cqw}.num{max-width:1000px;margin:0 auto 18px;font-size:12px;color:#64748b;text-align:center}
.slide.textonly{padding:28px 32px;container-type:normal}`;

export const frameHtml = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width"><base target="_blank"><style>${CSS}</style></head><body>${body}</body></html>`;
