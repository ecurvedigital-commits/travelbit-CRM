import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { io, type Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Sparkles, X } from 'lucide-react';
import { getAccessToken, refreshSession } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../components/ui';
import { SOURCES } from '../utils/labels';

const Ctx = createContext<Socket | null>(null);

interface LeadPopup {
  key: number;
  id: string;
  code?: string;
  customerName?: string;
  phone?: string | null;
  destination?: string | null;
  packageInterest?: string | null;
  travelDateText?: string | null;
  source?: string;
  formName?: string | null;
}

/** One authenticated Socket.IO connection per session; invalidates queries and shows live lead popups. */
export function SocketProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [popups, setPopups] = useState<LeadPopup[]>([]);
  const ref = useRef<Socket | null>(null);

  useEffect(() => {
    if (!user) return;
    const s = io({ path: '/socket.io', auth: (cb) => cb({ token: getAccessToken() }), transports: ['websocket', 'polling'] });
    s.on('connect', () => {
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['sidebar', 'channels'] });
    });
    s.on('connect_error', async (err) => {
      if (err.message === 'unauthorized' && (await refreshSession())) s.connect();
    });
    s.on('enquiry:new', (payload?: Omit<LeadPopup, 'key'>) => {
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['sidebar', 'channels'] });
      if (payload?.id) {
        const key = Date.now() + Math.random();
        setPopups((prev) => [{ ...payload, key }, ...prev].slice(0, 3));
        setTimeout(() => setPopups((prev) => prev.filter((p) => p.key !== key)), 14_000);
      }
    });
    s.on('enquiry:updated', () => {
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['inbox'] });
    });
    s.on('inbox:message', () => {
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['enquiry'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['sidebar', 'channels'] });
    });
    s.on('notification', (payload?: { title?: string }) => {
      qc.invalidateQueries({ queryKey: ['notifications'] });
      if (payload?.title) toast.info(payload.title);
    });
    s.on('portal:share', () => qc.invalidateQueries({ queryKey: ['portal'] }));
    ref.current = s;
    setSocket(s);
    return () => {
      s.disconnect();
      ref.current = null;
      setSocket(null);
    };
  }, [user, qc]);

  return (
    <Ctx.Provider value={socket}>
      {children}
      {popups.length > 0 && (
        <div className="pointer-events-none fixed right-4 top-20 z-[65] flex w-[min(92vw,370px)] flex-col gap-2.5">
          {popups.map((p) => (
            <div
              key={p.key}
              className="animate-toast-in pointer-events-auto relative overflow-hidden rounded-2xl border border-saffron/40 bg-white p-4 shadow-lift"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                  </span>
                  <span className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-forest">New Potential Lead</span>
                  {p.code && <span className="rounded-full bg-mint-soft px-2 py-0.5 text-[10px] font-bold text-forest">{p.code}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => setPopups((prev) => prev.filter((x) => x.key !== p.key))}
                  className="rounded-lg p-1 text-ink-faint transition hover:bg-slate-100 hover:text-ink"
                  aria-label="Dismiss lead popup"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="mt-2">
                <div className="flex items-center gap-1.5 font-display text-base font-bold text-ink">
                  <Sparkles className="h-4 w-4 shrink-0 text-saffron" />
                  <span className="truncate">{p.customerName || 'New Visitor'}</span>
                </div>
                {p.phone && <div className="text-xs font-medium text-ink-body">{p.phone}</div>}
                {(p.packageInterest || p.destination || p.travelDateText) && (
                  <div className="mt-1 truncate text-xs text-ink-muted">
                    {[p.destination, p.packageInterest, p.travelDateText].filter(Boolean).join(' · ')}
                  </div>
                )}
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-ink-muted">
                  {p.formName || (p.source ? SOURCES[p.source] ?? p.source : 'Direct')}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPopups((prev) => prev.filter((x) => x.key !== p.key));
                    nav(`/enquiries/${p.id}`);
                  }}
                  className="btn-primary btn-sm !py-1"
                >
                  View Lead <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="animate-toast-progress absolute bottom-0 left-0 right-0 h-[3px] bg-saffron" style={{ animationDuration: '14000ms' }} />
            </div>
          ))}
        </div>
      )}
    </Ctx.Provider>
  );
}

export const useSocket = () => useContext(Ctx);
