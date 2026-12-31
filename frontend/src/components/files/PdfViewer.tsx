import { useEffect, useRef, useState, type FormEvent } from 'react';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker';
import { ChevronDown, ChevronUp, Lock, Printer, Search, ZoomIn, ZoomOut } from 'lucide-react';
import { Loading, Spinner } from '../ui';
import { Fallback, toolbarClass } from './Fallback';
import type { OpenedFile } from './types';

const MAX_PRINT = 150;
const GAP = 12;
type Hit = { page: number; start: number };
type Search = { term: string; hits: Hit[]; at: number };

/** `url` shows a PDF made from another file (Office); the download stays the original. */
export default function PdfViewer({ file, url }: { file: OpenedFile; url?: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [first, setFirst] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState('');
  const [ask, setAsk] = useState<{ wrong: boolean; submit: (p: string) => void } | null>(null);

  useEffect(() => {
    const worker = new PdfWorker();
    let task: PDFDocumentLoadingTask | undefined;
    let stop = false;
    void (async () => {
      try {
        const source = file.blob && !url ? { data: await file.blob.arrayBuffer() } : { url: url ?? file.urls.view };
        if (stop) return;
        const base = `${import.meta.env.BASE_URL}pdfjs/`;
        task = pdfjs.getDocument({
          ...source,
          worker: pdfjs.PDFWorker.fromPort({ port: worker }),
          // Only the pages on screen are fetched, with range requests.
          disableAutoFetch: true,
          disableStream: true,
          rangeChunkSize: 256 * 1024,
          isEvalSupported: false,
          enableXfa: false,
          cMapUrl: `${base}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${base}standard_fonts/`,
        });
        task.onPassword = (submit: (p: string) => void, reason: number) => setAsk({ submit, wrong: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD });
        const d = await task.promise;
        const v = (await d.getPage(1)).getViewport({ scale: 1 });
        if (stop) return;
        setAsk(null);
        setFirst({ w: v.width, h: v.height });
        setDoc(d);
      } catch (e) {
        if (stop) return;
        const name = (e as Error).name;
        setError(name === 'InvalidPDFException' ? 'This PDF is damaged and cannot be opened.' : name === 'MissingPDFException' || name === 'UnexpectedResponseException' ? 'The file could not be loaded. Close it and open it again.' : 'This PDF cannot be displayed.');
      }
    })();
    return () => {
      stop = true;
      void (task?.destroy() ?? Promise.resolve()).finally(() => worker.terminate());
    };
  }, [file, url]);

  if (error) return <Fallback file={file} message={error} />;
  if (ask) return <Password wrong={ask.wrong} onSubmit={ask.submit} />;
  if (!doc || !first) return <Loading label="Loading PDF…" />;
  return <Pages doc={doc} first={first} name={file.name} />;
}

function Password({ wrong, onSubmit }: { wrong: boolean; onSubmit: (p: string) => void }) {
  const [v, setV] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (v) onSubmit(v);
    setV('');
  };
  return (
    <form onSubmit={submit} className="m-auto w-full max-w-xs space-y-3 p-6 text-center">
      <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-saffron-50 text-saffron-700">
        <Lock className="h-6 w-6" />
      </div>
      <div className="font-semibold text-ink">This PDF is password-protected</div>
      <input className="input" type="password" autoFocus autoComplete="off" aria-label="PDF password" placeholder="Password" value={v} onChange={(e) => setV(e.target.value)} />
      {wrong && <p className="text-xs text-danger">That password is not correct.</p>}
      <button className="btn-primary w-full" disabled={!v}>
        Open
      </button>
    </form>
  );
}

function Pages({ doc, first, name }: { doc: PDFDocumentProxy; first: { w: number; h: number }; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState<string | null>(null);
  const [printing, setPrinting] = useState<number | null>(null);
  const [printError, setPrintError] = useState('');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState<Search | null>(null);
  const [searching, setSearching] = useState(false);
  const texts = useRef(new Map<number, Promise<string>>());

  useEffect(() => {
    const el = box.current!;
    const o = new ResizeObserver(() => setWidth(el.clientWidth));
    o.observe(el);
    setWidth(el.clientWidth);
    return () => o.disconnect();
  }, []);
  const fit = Math.min(1.6, Math.max(0.2, (width - 24) / first.w));
  const scale = zoom === 'fit' ? fit : zoom;
  const step = (d: number) => setZoom(Math.min(4, Math.max(0.25, Math.round((scale * (d > 0 ? 1.25 : 0.8)) * 100) / 100)));

  const pageEl = (n: number) => box.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
  const goTo = (n: number) => {
    const el = pageEl(Math.min(doc.numPages, Math.max(1, n)));
    if (el) box.current!.scrollTop = el.offsetTop - GAP;
  };
  // Keep the page in view when the zoom changes.
  const keep = useRef(1);
  keep.current = page;
  useEffect(() => {
    if (keep.current > 1) goTo(keep.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale]);
  const onScroll = () => {
    const el = box.current!;
    const mid = el.scrollTop + el.clientHeight / 3;
    let lo = 0;
    const all = el.querySelectorAll<HTMLElement>('[data-page]');
    let hi = all.length - 1;
    while (lo < hi) {
      const m = Math.ceil((lo + hi) / 2);
      if (all[m].offsetTop <= mid) lo = m;
      else hi = m - 1;
    }
    setPage(lo + 1);
  };

  const textOf = (n: number) => {
    let t = texts.current.get(n);
    if (!t) {
      t = doc.getPage(n).then(async (p) => (await p.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join('').toLowerCase());
      texts.current.set(n, t);
    }
    return t;
  };
  const run = useRef(0);
  const find = async (e?: FormEvent) => {
    e?.preventDefault();
    const q = term.trim().toLowerCase();
    if (search && q === search.term && search.hits.length) return move(1);
    const id = ++run.current;
    if (!q) return setSearch(null);
    setSearching(true);
    const hits: Hit[] = [];
    let jumped = false;
    for (let n = 1; n <= doc.numPages && hits.length < 2000; n++) {
      const t = await textOf(n).catch(() => '');
      if (id !== run.current) return;
      for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + q.length)) hits.push({ page: n, start: i });
      if (hits.length && !jumped) {
        jumped = true;
        setSearch({ term: q, hits: [...hits], at: 0 });
        goTo(hits[0].page);
      }
    }
    setSearch({ term: q, hits, at: 0 });
    setSearching(false);
  };
  const move = (d: number) => {
    if (!search?.hits.length) return;
    const at = (search.at + d + search.hits.length) % search.hits.length;
    setSearch({ ...search, at });
    if (search.hits[at].page !== search.hits[search.at].page) goTo(search.hits[at].page);
  };

  const print = async () => {
    setPrintError('');
    if (doc.numPages > MAX_PRINT) return setPrintError(`Documents over ${MAX_PRINT} pages must be downloaded to print them.`);
    const urls: string[] = [];
    try {
      for (let n = 1; n <= doc.numPages; n++) {
        setPrinting(n);
        const p = await doc.getPage(n);
        const viewport = p.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [Math.floor(viewport.width), Math.floor(viewport.height)];
        await p.render({ canvasContext: canvas.getContext('2d')!, viewport, intent: 'print' }).promise;
        const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.92));
        canvas.width = 0;
        urls.push(URL.createObjectURL(blob!));
      }
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;width:0;height:0;border:0;left:-9999px';
      frame.srcdoc = `<!doctype html><title></title><style>@page{margin:0;size:${first.w > first.h ? 'landscape' : 'portrait'}}body{margin:0}img{display:block;width:100%;max-height:100vh;object-fit:contain;break-after:page}img:last-child{break-after:auto}</style>${urls.map((u) => `<img src="${u}">`).join('')}`;
      frame.onload = async () => {
        const w = frame.contentWindow!;
        frame.contentDocument!.title = name;
        await Promise.all([...frame.contentDocument!.images].map((i) => i.decode().catch(() => undefined)));
        w.focus();
        w.print();
        setTimeout(() => {
          frame.remove();
          urls.forEach((u) => URL.revokeObjectURL(u));
        }, 60_000);
      };
      document.body.append(frame);
    } catch {
      setPrintError('This PDF could not be printed. Download it and print it from there.');
    } finally {
      setPrinting(null);
    }
  };

  const btn = 'btn-ghost btn-sm !px-2';
  return (
    <>
      <div className={toolbarClass}>
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (Number(typed)) goTo(Number(typed));
            setTyped(null);
          }}
        >
          <input className="input !w-12 !px-1.5 !py-1 text-center text-xs" inputMode="numeric" aria-label="Page" value={typed ?? page} onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))} onBlur={() => setTyped(null)} />
          <span className="whitespace-nowrap text-ink-muted">of {doc.numPages}</span>
        </form>
        <span className="flex items-center">
          <button type="button" className={btn} onClick={() => step(-1)} aria-label="Zoom out">
            <ZoomOut className="h-4 w-4" />
          </button>
          <button type="button" className="btn-ghost btn-sm !px-1.5 tabular-nums" onClick={() => setZoom(zoom === 'fit' ? 1 : 'fit')} title="Switch between page width and 100 %">
            {Math.round(scale * 100)}%
          </button>
          <button type="button" className={btn} onClick={() => step(1)} aria-label="Zoom in">
            <ZoomIn className="h-4 w-4" />
          </button>
        </span>
        <form onSubmit={(e) => void find(e)} className="flex min-w-0 flex-1 items-center gap-1 sm:justify-end">
          <span className="relative min-w-0 max-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
            <input className="input !py-1 !pl-7 text-xs" placeholder="Search in PDF" aria-label="Search in PDF" value={term} onChange={(e) => setTerm(e.target.value)} />
          </span>
          {search && (
            <span className="whitespace-nowrap tabular-nums text-ink-muted" role="status">
              {search.hits.length ? `${search.at + 1} / ${search.hits.length}` : searching ? '…' : 'Not found'}
            </span>
          )}
          <button type="button" className={btn} disabled={!search?.hits.length} onClick={() => move(-1)} aria-label="Previous match">
            <ChevronUp className="h-4 w-4" />
          </button>
          <button type="button" className={btn} disabled={!search?.hits.length} onClick={() => move(1)} aria-label="Next match">
            <ChevronDown className="h-4 w-4" />
          </button>
        </form>
        <button type="button" className={btn} disabled={printing !== null} onClick={() => void print()} aria-label="Print">
          {printing !== null ? <Spinner className="!h-4 !w-4" /> : <Printer className="h-4 w-4" />}
          {printing !== null && <span className="tabular-nums">{printing}/{doc.numPages}</span>}
        </button>
        {printError && <span className="w-full text-danger">{printError}</span>}
      </div>
      <div ref={box} onScroll={onScroll} tabIndex={0} className="scroll-thin relative min-h-0 flex-1 overflow-auto !ring-0" style={{ paddingBlock: GAP }}>
        {width > 0 && Array.from({ length: doc.numPages }, (_, i) => <Page key={i} doc={doc} n={i + 1} scale={scale} first={first} root={box} search={search} />)}
      </div>
    </>
  );
}

/** One page: an empty box of the right size until it comes near the screen; its canvas is freed when it leaves. */
function Page({ doc, n, scale, first, root, search }: { doc: PDFDocumentProxy; n: number; scale: number; first: { w: number; h: number }; root: React.RefObject<HTMLDivElement>; search: Search | null }) {
  const el = useRef<HTMLDivElement>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const parts = useRef<{ div: HTMLElement; text: string }[]>([]);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState(first);
  const [ready, setReady] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const o = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root: root.current, rootMargin: '100% 0px' });
    o.observe(el.current!);
    return () => o.disconnect();
  }, [root]);

  useEffect(() => {
    if (!near) return;
    let stop = false;
    let render: RenderTask | undefined;
    let text: { cancel: () => void } | undefined;
    let p: PDFPageProxy | undefined;
    const host = canvasBox.current!;
    const words = layer.current!;
    void (async () => {
      try {
        p = await doc.getPage(n);
        if (stop) return;
        const raw = p.getViewport({ scale: 1 });
        setSize({ w: raw.width, h: raw.height });
        const viewport = p.getViewport({ scale });
        // Sharp on high-density screens, but never more than ~16 megapixels per page.
        const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.cssText = 'width:100%;height:100%;display:block';
        render = p.render({ canvasContext: canvas.getContext('2d')!, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
        await render.promise;
        if (stop) return;
        host.replaceChildren(canvas);
        const content = await p.getTextContent();
        if (stop) return;
        words.replaceChildren();
        const t = new pdfjs.TextLayer({ textContentSource: content, container: words, viewport });
        text = t;
        await t.render();
        if (stop) return;
        parts.current = t.textDivs.map((div, i) => ({ div, text: t.textContentItemsStr[i] }));
        setReady((r) => r + 1);
      } catch (e) {
        if (!stop && (e as Error).name !== 'RenderingCancelledException') setFailed(true);
      }
    })();
    return () => {
      stop = true;
      render?.cancel();
      text?.cancel();
      parts.current = [];
      host.replaceChildren();
      words.replaceChildren();
      p?.cleanup();
    };
  }, [doc, n, near, scale]);

  const current = search?.hits[search.at];
  const mine = current?.page === n ? current.start : -1;
  const term = search?.term ?? '';
  useEffect(() => {
    let from = 0;
    const whole = parts.current.map((x) => x.text).join('').toLowerCase();
    const hits: number[] = [];
    if (term) for (let i = whole.indexOf(term); i >= 0; i = whole.indexOf(term, i + term.length)) hits.push(i);
    let active: HTMLElement | null = null;
    for (const { div, text } of parts.current) {
      const to = from + text.length;
      const here = hits.filter((h) => h < to && h + term.length > from);
      if (here.length || div.querySelector('mark')) {
        const nodes: Node[] = [];
        let at = 0;
        for (const h of here) {
          const [a, b] = [Math.max(0, h - from), Math.min(text.length, h + term.length - from)];
          nodes.push(document.createTextNode(text.slice(at, a)));
          const m = document.createElement('mark');
          m.textContent = text.slice(a, b);
          if (h === mine) {
            m.className = 'on';
            active ??= m;
          }
          nodes.push(m);
          at = b;
        }
        nodes.push(document.createTextNode(text.slice(at)));
        div.replaceChildren(...nodes);
      }
      from = to;
    }
    active?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [ready, term, mine]);

  return (
    <div ref={el} data-page={n} className="relative mx-auto bg-white shadow-card" style={{ width: Math.floor(size.w * scale), height: Math.floor(size.h * scale), marginBottom: GAP }}>
      <div ref={canvasBox} className="absolute inset-0" />
      <div ref={layer} className="pdf-text" style={{ ['--scale-factor' as string]: scale }} />
      {failed && <div className="absolute inset-0 grid place-items-center text-sm text-ink-muted">Page {n} could not be displayed</div>}
    </div>
  );
}
