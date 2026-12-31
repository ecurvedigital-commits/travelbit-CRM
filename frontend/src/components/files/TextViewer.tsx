import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { Braces, Check, ChevronDown, ChevronUp, Copy, Search, WrapText } from 'lucide-react';
import { Loading } from '../ui';
import { Fallback, toolbarClass } from './Fallback';
import { decodeText } from './decode';
import { errorText, formatSize, type OpenedFile } from './types';

for (const [n, l] of Object.entries({ bash, css, javascript, json, markdown, sql, typescript, xml, yaml })) hljs.registerLanguage(n, l);
const LANG: Record<string, string> = { json: 'json', xml: 'xml', html: 'xml', htm: 'xml', css: 'css', js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', sql: 'sql', md: 'markdown', yaml: 'yaml', yml: 'yaml' };

const MAX_READ = 1024 * 1024;
const MAX_COLOUR = 300 * 1024;
const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

/** Colouring may span lines (comments): close the open tags at each line end and reopen them on the next line. */
function toLines(html: string): string[] {
  const open: string[] = [];
  return html.split('\n').map((line) => {
    const start = open.join('');
    for (const t of line.match(/<span[^>]*>|<\/span>/g) ?? []) {
      if (t === '</span>') open.pop();
      else open.push(t);
    }
    return start + line + '</span>'.repeat(open.length);
  });
}

/** Source code and text. It is only ever shown as text: HTML and scripts are never run. */
export default function TextViewer({ file }: { file: OpenedFile }) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  const [wrap, setWrap] = useState(true);
  const [pretty, setPretty] = useState(file.ext === 'json');
  const [copied, setCopied] = useState(false);
  const [term, setTerm] = useState('');
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const cut = file.size > MAX_READ;

  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        let buf: ArrayBuffer;
        if (file.blob) buf = await file.blob.slice(0, MAX_READ).arrayBuffer();
        else {
          const res = await fetch(file.urls.view, { signal: stop.signal, headers: cut ? { Range: `bytes=0-${MAX_READ - 1}` } : {} });
          if (!res.ok) throw new Error(await errorText(res));
          buf = await res.arrayBuffer();
        }
        setText(decodeText(buf, cut).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
      } catch (e) {
        if (!stop.signal.aborted) setError((e as Error).message);
      }
    })();
    return () => stop.abort();
  }, [file, cut]);

  const formatted = useMemo(() => {
    if (file.ext !== 'json' || cut || !text) return null;
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return null;
    }
  }, [file.ext, cut, text]);
  const shown = (pretty && formatted) || text || '';
  const lines = useMemo(() => {
    const lang = LANG[file.ext];
    return toLines(lang && shown.length <= MAX_COLOUR ? hljs.highlight(shown, { language: lang, ignoreIllegals: true }).value : escape(shown));
  }, [shown, file.ext]);
  const q = term.trim().toLowerCase();
  const hits = useMemo(() => (q ? shown.split('\n').flatMap((l, i) => (l.toLowerCase().includes(q) ? [i] : [])) : []), [shown, q]);
  const hitSet = useMemo(() => new Set(hits), [hits]);
  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    if (hits.length) box.current?.querySelector(`[data-line="${hits[at]}"]`)?.scrollIntoView({ block: 'center' });
  }, [hits, at]);
  const next = (d: number) => hits.length && setAt((at + d + hits.length) % hits.length);
  const copy = async () => {
    await navigator.clipboard.writeText(shown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (error) return <Fallback file={file} message={error} />;
  if (text === undefined) return <Loading />;
  const btn = 'btn-ghost btn-sm !px-2';
  return (
    <>
      <div className={toolbarClass}>
        <span className="text-ink-muted">
          {lines.length.toLocaleString('en-IN')} lines{cut && ` · first ${formatSize(MAX_READ)} of ${formatSize(file.size)}`}
        </span>
        <form onSubmit={(e) => (e.preventDefault(), next(1))} className="ml-auto flex items-center gap-1">
          <span className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
            <input className="input !w-40 !py-1 !pl-7 text-xs" placeholder="Search" aria-label="Search in file" value={term} onChange={(e) => setTerm(e.target.value)} />
          </span>
          {q && (
            <span className="tabular-nums text-ink-muted" role="status">
              {hits.length ? `${at + 1} / ${hits.length} lines` : 'Not found'}
            </span>
          )}
          <button type="button" className={btn} disabled={!hits.length} onClick={() => next(-1)} aria-label="Previous match">
            <ChevronUp className="h-4 w-4" />
          </button>
          <button type="button" className={btn} disabled={!hits.length} onClick={() => next(1)} aria-label="Next match">
            <ChevronDown className="h-4 w-4" />
          </button>
        </form>
        {formatted && (
          <button type="button" className={clsx(btn, pretty && 'bg-mint-soft')} aria-pressed={pretty} onClick={() => setPretty(!pretty)} title="Format JSON">
            <Braces className="h-4 w-4" /> <span className="hidden sm:inline">Format</span>
          </button>
        )}
        <button type="button" className={clsx(btn, wrap && 'bg-mint-soft')} aria-pressed={wrap} onClick={() => setWrap(!wrap)} aria-label="Wrap long lines" title="Wrap long lines">
          <WrapText className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={() => copy().catch(() => setCopied(false))} aria-label="Copy content">
          {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />} <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <div ref={box} tabIndex={0} className="scroll-thin min-h-0 flex-1 overflow-auto bg-white !ring-0">
        <div className={clsx('code-view min-w-full py-2 font-mono text-[12.5px] leading-5 text-ink', !wrap && 'w-max')}>
          {lines.map((l, i) => (
            <div key={i} data-line={i} className={clsx('flex', hitSet.has(i) && (hits[at] === i ? 'bg-saffron/50' : 'bg-saffron-50'))} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 20px' }}>
              <span className="w-12 shrink-0 select-none pr-3 text-right text-ink-faint">{i + 1}</span>
              {/* highlight.js and escape() both encode the source, so this is never the file's own markup */}
              <code className={clsx('min-w-0 flex-1 pr-4', wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre')} dangerouslySetInnerHTML={{ __html: l || ' ' }} />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
