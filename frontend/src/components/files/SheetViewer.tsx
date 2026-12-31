import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { Loading } from '../ui';
import { Fallback, toolbarClass } from './Fallback';
import { PreviewError, readBytes, type OpenedFile } from './types';
import type { SheetData } from './sheet.worker';
import SheetWorker from './sheet.worker?worker';

const MAX = 40 * 1024 * 1024;
const CHUNK = 150;
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

export default function SheetViewer({ file }: { file: OpenedFile }) {
  const worker = useRef<Worker>();
  const [names, setNames] = useState<{ name: string; index: number }[]>();
  const [active, setActive] = useState(0);
  const [sheets, setSheets] = useState<Record<number, SheetData>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    const w = new SheetWorker();
    worker.current = w;
    const stop = new AbortController();
    const slow = setTimeout(() => {
      w.terminate();
      setError('This spreadsheet takes too long to read. Download it to open it.');
    }, 60_000);
    w.onmessage = (e: MessageEvent<{ names?: { name: string; index: number }[]; index?: number; data?: SheetData; error?: string }>) => {
      clearTimeout(slow);
      if (e.data.error) setError(e.data.error);
      else if (e.data.names) {
        setNames(e.data.names);
        setActive(e.data.names[0]?.index ?? 0);
      } else if (e.data.data) setSheets((s) => ({ ...s, [e.data.index!]: e.data.data! }));
    };
    w.onerror = () => setError('This spreadsheet cannot be displayed.');
    readBytes(file, MAX, stop.signal).then(
      (buf) => w.postMessage({ buf, csv: file.ext === 'csv' }, [buf]),
      (e) => !stop.signal.aborted && setError(e instanceof PreviewError ? e.message : 'The file could not be loaded.'),
    );
    return () => {
      clearTimeout(slow);
      stop.abort();
      w.terminate();
    };
  }, [file]);
  const data = sheets[active];
  useEffect(() => {
    if (names && !data) worker.current?.postMessage({ sheet: active });
  }, [names, active, data]);

  if (error) return <Fallback file={file} message={error} />;
  if (!names) return <Loading label="Reading spreadsheet…" />;
  return (
    <>
      {data ? <Grid key={active} data={data} /> : <Loading />}
      {names.length > 1 && (
        <div className="scroll-thin flex shrink-0 gap-1 overflow-x-auto border-t border-ink-line bg-white px-3 py-1.5" role="tablist">
          {names.map((n) => (
            <button key={n.index} type="button" role="tab" aria-selected={n.index === active} onClick={() => setActive(n.index)} className={clsx('shrink-0 rounded-full px-3 py-1 text-xs font-semibold', n.index === active ? 'bg-forest text-white' : 'text-ink-body hover:bg-mint-soft')}>
              {n.name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function Grid({ data }: { data: SheetData }) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(CHUNK);
  const [term, setTerm] = useState('');
  const [at, setAt] = useState(0);
  const q = term.trim().toLowerCase();
  const hits = useMemo(() => (q ? data.rows.flatMap((r, i) => r.flatMap((v, c) => (v.toLowerCase().includes(q) ? [{ r: i, c }] : []))) : []), [data, q]);
  const { spans, covered } = useMemo(() => {
    const spans = new Map<string, { rows: number; cols: number }>();
    const covered = new Set<string>();
    for (const m of data.merges) {
      if (m.rows * m.cols > 100_000) continue;
      spans.set(`${m.r}:${m.c}`, m);
      for (let r = m.r; r < m.r + m.rows; r++) for (let c = m.c; c < m.c + m.cols; c++) if (r !== m.r || c !== m.c) covered.add(`${r}:${c}`);
    }
    return { spans, covered };
  }, [data]);
  const cur = hits[at];
  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    if (!cur) return;
    if (cur.r >= shown) return setShown(cur.r + CHUNK);
    box.current?.querySelector(`[data-cell="${cur.r}:${cur.c}"]`)?.scrollIntoView({ block: 'center', inline: 'center' });
  }, [cur, shown]);
  const next = (d: number) => hits.length && setAt((at + d + hits.length) % hits.length);

  if (!data.rows.length) return <div className="m-auto text-sm text-ink-muted">This sheet is empty.</div>;
  const cols = data.numeric.length;
  const cut = data.total > data.rows.length || data.hiddenCols > 0;
  return (
    <>
      <div className={toolbarClass}>
        <span className="text-ink-muted">
          {data.total.toLocaleString('en-IN')} rows{cut && ` · showing the first ${data.rows.length.toLocaleString('en-IN')} rows${data.hiddenCols ? ` and ${cols} columns` : ''}. Download for all.`}
        </span>
        <form onSubmit={(e) => (e.preventDefault(), next(1))} className="ml-auto flex items-center gap-1">
          <span className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
            <input className="input !w-44 !py-1 !pl-7 text-xs" placeholder="Search in sheet" aria-label="Search in sheet" value={term} onChange={(e) => setTerm(e.target.value)} />
          </span>
          {q && (
            <span className="tabular-nums text-ink-muted" role="status">
              {hits.length ? `${at + 1} / ${hits.length}` : 'Not found'}
            </span>
          )}
          <button type="button" className="btn-ghost btn-sm !px-2" disabled={!hits.length} onClick={() => next(-1)} aria-label="Previous match">
            <ChevronUp className="h-4 w-4" />
          </button>
          <button type="button" className="btn-ghost btn-sm !px-2" disabled={!hits.length} onClick={() => next(1)} aria-label="Next match">
            <ChevronDown className="h-4 w-4" />
          </button>
        </form>
      </div>
      <div
        ref={box}
        tabIndex={0}
        className="scroll-thin min-h-0 flex-1 overflow-auto bg-white !ring-0"
        onScroll={(e) => {
          const t = e.currentTarget;
          if (shown < data.rows.length && t.scrollTop + t.clientHeight * 2 > t.scrollHeight) setShown((s) => s + CHUNK);
        }}
      >
        <table className="border-separate border-spacing-0 text-xs text-ink">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-20 border-b border-r border-ink-line bg-slate-100 px-2 py-1" />
              {data.numeric.map((_, c) => (
                <th key={c} className="sticky top-0 z-10 border-b border-r border-ink-line bg-slate-100 px-2 py-1 font-semibold text-ink-muted">
                  {colName(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.slice(0, shown).map((row, r) => (
              <tr key={r}>
                <th className="sticky left-0 z-10 border-b border-r border-ink-line bg-slate-100 px-2 py-1 text-right font-normal tabular-nums text-ink-muted">{r + 1}</th>
                {row.map((v, c) => {
                  if (covered.has(`${r}:${c}`)) return null;
                  const m = spans.get(`${r}:${c}`);
                  const hit = q && v.toLowerCase().includes(q);
                  return (
                    <td
                      key={c}
                      data-cell={`${r}:${c}`}
                      rowSpan={m?.rows}
                      colSpan={m?.cols}
                      title={v.length > 60 ? v : undefined}
                      className={clsx('max-w-[360px] truncate border-b border-r border-ink-line/70 px-2 py-1', data.numeric[c] && 'text-right tabular-nums', hit && (cur?.r === r && cur.c === c ? 'bg-saffron' : 'bg-saffron-100'))}
                    >
                      {v}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
