import { useEffect, useRef, useState, type PointerEvent } from 'react';
import clsx from 'clsx';
import { AlertTriangle, ChevronLeft, ChevronRight, RotateCcw, RotateCw, Scan, ZoomIn, ZoomOut } from 'lucide-react';
import { Loading } from '../ui';
import { Fallback, toolbarClass } from './Fallback';
import { readBytes, type OpenedFile } from './types';

const clamp = (v: number) => Math.min(12, Math.max(0.2, v));

export default function ImageViewer({ file }: { file: OpenedFile }) {
  const [page, setPage] = useState(0);
  const [converted, setConverted] = useState<string>();
  const [state, setState] = useState<'loading' | 'ready' | 'converting' | 'failed'>('loading');
  const [view, setView] = useState({ z: 1, x: 0, y: 0, r: 0 });
  const box = useRef<HTMLDivElement>(null);
  const points = useRef(new Map<number, { x: number; y: number }>());
  const heic = file.kind === 'heic' || file.ext === 'heic' || file.ext === 'heif';
  const src = converted ?? (file.urls.image ? `${file.urls.image}?page=${page}` : file.urls.view);

  useEffect(() => () => void (converted && URL.revokeObjectURL(converted)), [converted]);

  /** Safari shows HEIC itself; other browsers need the decoder, which is loaded only then. */
  const onError = async () => {
    if (!heic || converted) return setState('failed');
    setState('converting');
    try {
      const { heicTo } = await import('heic-to/csp');
      const out = await heicTo({ blob: new Blob([await readBytes(file, 60 * 1024 * 1024)]), type: 'image/jpeg', quality: 0.9 });
      setConverted(URL.createObjectURL(out as Blob));
    } catch {
      setState('failed');
    }
  };

  const zoom = (f: number) => setView((v) => ({ ...v, z: clamp(v.z * f) }));
  useEffect(() => {
    const el = box.current;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0015);
      const r = el!.getBoundingClientRect();
      const [cx, cy] = [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
      setView((v) => {
        const z = clamp(v.z * f);
        const k = z / v.z;
        return { ...v, z, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k }; // the point under the mouse stays put
      });
    };
    el?.addEventListener('wheel', wheel, { passive: false });
    return () => el?.removeEventListener('wheel', wheel);
  }, [state === 'failed']); // eslint-disable-line react-hooks/exhaustive-deps

  /** One finger or the mouse moves the picture, two fingers zoom. */
  const move = (e: PointerEvent) => {
    const all = points.current;
    const was = all.get(e.pointerId);
    if (!was) return;
    const other = [...all].find(([id]) => id !== e.pointerId)?.[1];
    all.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (other) {
      const d = (p: { x: number; y: number }) => Math.hypot(p.x - other.x, p.y - other.y) || 1;
      zoom(d({ x: e.clientX, y: e.clientY }) / d(was));
    } else setView((v) => ({ ...v, x: v.x + e.clientX - was.x, y: v.y + e.clientY - was.y }));
  };
  const release = (e: PointerEvent) => void points.current.delete(e.pointerId);

  if (state === 'failed') return <Fallback file={file} message={heic ? 'This HEIC photo could not be decoded by your browser.' : 'This image is damaged or in a format your browser cannot show.'} />;
  const btn = 'btn-ghost btn-sm !px-2';
  const pages = file.pages ?? 1;
  const turned = view.r % 180 !== 0;
  return (
    <>
      <div className={clsx(toolbarClass, 'justify-center')}>
        <button type="button" className={btn} onClick={() => zoom(0.8)} aria-label="Zoom out">
          <ZoomOut className="h-4 w-4" />
        </button>
        <span className="w-10 text-center tabular-nums text-ink-muted">{Math.round(view.z * 100)}%</span>
        <button type="button" className={btn} onClick={() => zoom(1.25)} aria-label="Zoom in">
          <ZoomIn className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={() => setView({ z: 1, x: 0, y: 0, r: 0 })} aria-label="Fit to screen" title="Fit to screen">
          <Scan className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={() => setView((v) => ({ ...v, r: v.r - 90 }))} aria-label="Rotate left">
          <RotateCcw className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={() => setView((v) => ({ ...v, r: v.r + 90 }))} aria-label="Rotate right">
          <RotateCw className="h-4 w-4" />
        </button>
        {pages > 1 && (
          <>
            <button type="button" className={btn} disabled={!page} onClick={() => (setState('loading'), setPage(page - 1))} aria-label="Previous page">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="tabular-nums text-ink-muted">
              Page {page + 1} of {pages}
            </span>
            <button type="button" className={btn} disabled={page >= pages - 1} onClick={() => (setState('loading'), setPage(page + 1))} aria-label="Next page">
              <ChevronRight className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
      {file.damaged && (
        <div className="flex shrink-0 items-center justify-center gap-1.5 border-b border-ink-line bg-saffron-50 px-3 py-1.5 text-xs text-saffron-700" role="alert">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> This image is damaged or incomplete. Parts of it may be missing.
        </div>
      )}
      <div
        ref={box}
        className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing"
        style={{ containerType: 'size' }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onDoubleClick={() => setView((v) => (v.z === 1 ? { ...v, z: 2.5 } : { ...v, z: 1, x: 0, y: 0 }))}
      >
        {state !== 'ready' && <div className="absolute inset-0 grid place-items-center"><Loading label={state === 'converting' ? 'Converting photo…' : 'Loading image…'} /></div>}
        <img
          src={src}
          alt={file.name}
          draggable={false}
          onLoad={() => setState('ready')}
          onError={() => void onError()}
          className={clsx('absolute left-1/2 top-1/2 max-w-none', state !== 'ready' && 'opacity-0')}
          style={{
            // An SVG without a size of its own would otherwise be 0 pixels wide.
            minWidth: file.ext === 'svg' ? '40cqmin' : undefined,
            maxWidth: turned ? '94cqh' : '96cqw',
            maxHeight: turned ? '94cqw' : '94cqh',
            transform: `translate(-50%,-50%) translate(${view.x}px,${view.y}px) scale(${view.z}) rotate(${view.r}deg)`,
          }}
        />
      </div>
    </>
  );
}
