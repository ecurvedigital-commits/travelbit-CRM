import { createContext, forwardRef, useCallback, useContext, useEffect, useState, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle, Inbox as InboxIcon } from 'lucide-react';

/* ───────── Logo ─────────
 * Uses /img/travelbit-logo.png when the file is supplied (drop it into frontend/public/img/).
 * Until then a drawn mark is shown – we never fake the brand logo. */
export function Logo({ light = false, compact = false }: { light?: boolean; compact?: boolean }) {
  const [img, setImg] = useState(true);
  return (
    <div className="flex items-center gap-2.5">
      {img ? (
        <img
          src="/img/travelbit-logo.png"
          alt="TravelBit Holidays"
          className={clsx('shrink-0 rounded-xl bg-white object-contain p-0.5 shadow-sm', compact ? 'h-8 w-8' : 'h-10 w-10')}
          onError={() => setImg(false)}
        />
      ) : (
        <svg viewBox="0 0 64 64" className="h-9 w-9 shrink-0" aria-hidden>
          <rect width="64" height="64" rx="14" fill={light ? '#0E4A3F' : '#08342C'} />
          <circle cx="32" cy="30" r="13" fill="#FEA116" />
          <rect x="12" y="38" width="40" height="5" rx="2.5" fill="#DCECE5" />
        </svg>
      )}
      {!compact && (
        <div className="leading-tight">
          <div className={clsx('font-display text-[15px] font-extrabold tracking-tight', light ? 'text-white' : 'text-forest')}>
            Travel<span className="text-saffron">Bit</span>
          </div>
          <div className={clsx('text-[9.5px] font-bold uppercase tracking-[0.22em]', light ? 'text-mint/70' : 'text-ink-muted')}>Holidays CRM</div>
        </div>
      )}
    </div>
  );
}

/* ───────── Layout helpers ───────── */
export function PageHeader({ eyebrow, title, subtitle, actions }: { eyebrow?: string; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow-saffron mb-1">{eyebrow}</div>}
        <h1 className="truncate text-xl font-extrabold sm:text-2xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className, bodyClass }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={clsx('card', className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 border-b border-ink-line px-4 py-3 dark:border-navy-600">
          <h3 className="text-[14px] font-bold">{title}</h3>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={clsx('p-4', bodyClass)}>{children}</div>
    </section>
  );
}

export function Kpi({
  label,
  value,
  hint,
  icon,
  tone = 'forest',
  bars,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  tone?: 'forest' | 'saffron' | 'danger' | 'success' | 'navy';
  bars?: { label: string; value: number }[];
}) {
  const toneCls = { forest: 'bg-mint text-forest', saffron: 'bg-saffron-50 text-saffron-700', danger: 'bg-red-50 text-danger', success: 'bg-emerald-50 text-success', navy: 'bg-slate-100 text-navy' }[tone];
  const barHex = { forest: '#10B981', saffron: '#F59E0B', danger: '#F43F5E', success: '#10B981', navy: '#3B82F6' }[tone];
  const maxBar = bars && bars.length ? Math.max(1, ...bars.map((b) => b.value)) : 1;

  return (
    <div className="card group/kpi flex items-center justify-between gap-3 p-4">
      <div className="flex min-w-0 items-start gap-3">
        {icon && <div className={clsx('grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-transform duration-200 group-hover/kpi:scale-105', toneCls)}>{icon}</div>}
        <div className="min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-ink-muted">{label}</div>
          <div className="mt-0.5 truncate font-display text-xl font-extrabold text-ink">{value}</div>
          {hint && <div className="mt-0.5 text-xs text-ink-muted">{hint}</div>}
        </div>
      </div>
      {bars && bars.length > 0 && (
        <div className="flex h-11 shrink-0 items-end gap-[3px] pt-2">
          {bars.map((b, i) => {
            const pct = b.value <= 0 ? 14 : Math.max(22, Math.round((b.value / maxBar) * 100));
            const opacity = b.value <= 0 ? 0.35 : 0.45 + (i / Math.max(1, bars.length - 1)) * 0.55;
            return (
              <div key={i} className="group/bar relative flex h-full items-end">
                <div
                  className="pointer-events-none absolute -top-7 left-1/2 z-20 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-navy px-1.5 py-0.5 text-[10px] font-bold text-white shadow-lift group-hover/bar:block animate-pop-in"
                >
                  {b.label}: {b.value}
                  <span className="absolute -bottom-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 bg-navy" />
                </div>
                <div
                  className="w-[4.5px] cursor-pointer rounded-full transition-transform duration-200 group-hover/bar:scale-125 group-hover/bar:brightness-110 animate-bar-wave"
                  style={{
                    height: `${pct}%`,
                    backgroundColor: barHex,
                    opacity,
                    animationDelay: `${i * 160}ms`,
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Chip({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={clsx('chip', className)}>{children}</span>;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx('h-5 w-5 animate-spin text-forest dark:text-mint', className)} />;
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-muted">
      <Spinner /> {label}
    </div>
  );
}

export function Empty({ title = 'Nothing here yet', hint, action }: { title?: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
      <div className="grid h-12 w-12 place-items-center rounded-full bg-mint text-forest">
        <InboxIcon className="h-5 w-5" />
      </div>
      <div className="font-semibold text-ink dark:text-white">{title}</div>
      {hint && <div className="max-w-sm text-sm text-ink-muted">{hint}</div>}
      {action}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{(error as Error).message || String(error)}</span>
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'success' | 'danger'; children: ReactNode }) {
  const map = {
    info: ['border-sky-200 bg-sky-50 text-sky-800', Info],
    warn: ['border-amber-200 bg-amber-50 text-amber-800', AlertTriangle],
    success: ['border-emerald-200 bg-emerald-50 text-emerald-800', CheckCircle2],
    danger: ['border-red-200 bg-red-50 text-red-700', XCircle],
  } as const;
  const [cls, Icon] = map[tone];
  return (
    <div className={clsx('flex items-start gap-2 rounded-xl border px-3 py-2 text-sm', cls)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/* ───────── Tabs ───────── */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: ReactNode; count?: number }[]; value: T; onChange: (k: T) => void }) {
  return (
    <div className="scroll-thin -mx-1 mb-4 flex gap-1 overflow-x-auto px-1">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onChange(t.key)}
          className={clsx(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-semibold transition',
            value === t.key ? 'bg-forest text-white' : 'bg-white text-ink-body hover:bg-mint-soft dark:bg-navy-800 dark:text-slate-300',
          )}
        >
          {t.label}
          {t.count !== undefined && <span className={clsx('rounded-full px-1.5 text-[11px]', value === t.key ? 'bg-saffron text-navy' : 'bg-slate-100 text-ink-muted dark:bg-navy-600')}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ───────── Form fields ───────── */
export function Field({ label, hint, error, children, className }: { label?: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; className?: string }) {
  return (
    <label className={clsx('block', className)}>
      {label && <span className="label">{label}</span>}
      {children}
      {error ? <span className="mt-1 block text-xs text-danger">{error}</span> : hint ? <span className="mt-1 block text-xs text-ink-faint">{hint}</span> : null}
    </label>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(p, ref) {
  return <input ref={ref} {...p} className={clsx('input', p.className)} />;
});
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(p, ref) {
  return <textarea ref={ref} rows={3} {...p} className={clsx('input', p.className)} />;
});
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { options: readonly (readonly [string, string])[] | { value: string; label: string }[]; placeholder?: string }>(function Select(
  { options, placeholder, ...p },
  ref,
) {
  return (
    <select ref={ref} {...p} className={clsx('input pr-8', p.className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => {
        const [v, l] = Array.isArray(o) ? o : [(o as { value: string }).value, (o as { label: string }).label];
        return (
          <option key={v} value={v}>
            {l}
          </option>
        );
      })}
    </select>
  );
});

/* ───────── Modal ───────── */
export function Modal({ open, onClose, title, children, footer, size = 'md' }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', h);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);
  if (!open) return null;
  const w = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size];
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-navy/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal className={clsx('animate-pop-in flex max-h-[94vh] w-full flex-col rounded-t-2xl bg-white shadow-lift sm:rounded-2xl', w)}>
        <div className="flex items-center justify-between border-b border-ink-line px-5 py-3.5">
          <h2 className="text-base font-bold">{title}</h2>
          <button type="button" className="btn-ghost btn-sm !px-2" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-ink-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ───────── Toasts ───────── */
type Toast = { id: number; tone: 'success' | 'error' | 'info'; text: string; duration: number };
const ToastCtx = createContext<(tone: Toast['tone'], text: string) => void>(() => undefined);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setItems((x) => x.filter((t) => t.id !== id)), []);
  const push = useCallback((tone: Toast['tone'], text: string) => {
    const id = Date.now() + Math.random();
    const duration = tone === 'error' ? 7000 : 4000;
    setItems((x) => [...x, { id, tone, text, duration }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), duration);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] max-sm:[body:has([data-assistant])_&]:bottom-32 sm:[body:has([data-assistant])_&]:right-[440px] [body:has([data-assistant-launcher])_&]:bottom-24 max-sm:[body:has([data-assistant-launcher])_&]:bottom-40 flex w-[min(92vw,380px)] flex-col gap-2">
        {items.map((t) => (
          <div
            key={t.id}
            className={clsx(
              'animate-toast-in pointer-events-auto relative overflow-hidden rounded-xl px-4 py-3 text-sm shadow-lift',
              t.tone === 'success' && 'bg-forest text-white',
              t.tone === 'error' && 'bg-danger text-white',
              t.tone === 'info' && 'bg-navy text-white',
            )}
          >
            <div className="flex items-start gap-2.5 pr-5">
              {t.tone === 'success' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 animate-bounce text-saffron" style={{ animationIterationCount: 1, animationDuration: '550ms' }} />
              ) : t.tone === 'error' ? (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-saffron" />
              )}
              <span className="leading-snug">{t.text}</span>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="absolute right-2 top-2 rounded-md p-1 text-white/70 transition hover:bg-white/15 hover:text-white"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div
              className="animate-toast-progress absolute bottom-0 left-0 right-0 h-[3px] bg-white/40"
              style={{ animationDuration: `${t.duration}ms` }}
            />
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export function useToast() {
  const push = useContext(ToastCtx);
  return {
    success: (t: string) => push('success', t),
    error: (e: unknown) => push('error', e instanceof Error ? e.message : String(e)),
    info: (t: string) => push('info', t),
  };
}

/* ───────── Pagination ───────── */
export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-3 text-sm text-ink-muted">
      <span>
        {total ? `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}` : '0 results'}
      </span>
      <div className="flex gap-1">
        <button className="btn-outline btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </button>
        <button className="btn-outline btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </button>
      </div>
    </div>
  );
}

export function Avatar({ name, className }: { name?: string | null; className?: string }) {
  const initials = (name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
  return <div className={clsx('grid h-8 w-8 shrink-0 place-items-center rounded-full bg-saffron text-[12px] font-bold text-navy', className)}>{initials}</div>;
}

export function Stars({ value, size = 'h-4 w-4' }: { value?: number | null; size?: string }) {
  return (
    <span className="inline-flex" aria-label={`${value ?? 0} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <svg key={n} viewBox="0 0 20 20" className={clsx(size, n <= (value ?? 0) ? 'fill-saffron' : 'fill-slate-200 dark:fill-navy-600')}>
          <path d="M10 1.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8L1.5 7.7l5.9-.9z" />
        </svg>
      ))}
    </span>
  );
}
