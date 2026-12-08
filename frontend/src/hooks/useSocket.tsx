import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { getAccessToken, refreshSession } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../components/ui';

const Ctx = createContext<Socket | null>(null);

/** One authenticated Socket.IO connection per session; invalidates queries on live events. */
export function SocketProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [socket, setSocket] = useState<Socket | null>(null);
  const ref = useRef<Socket | null>(null);

  useEffect(() => {
    if (!user) return;
    const s = io({ path: '/socket.io', auth: (cb) => cb({ token: getAccessToken() }), transports: ['websocket', 'polling'] });
    s.on('connect_error', async (err) => {
      if (err.message === 'unauthorized' && (await refreshSession())) s.connect();
    });
    s.on('enquiry:new', (payload?: { code?: string; customerName?: string }) => {
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['sidebar', 'channels'] });
      toast.info(payload?.code ? `New lead ${payload.code}${payload.customerName ? ` · ${payload.customerName}` : ''}` : 'New enquiry received');
    });
    s.on('enquiry:updated', () => {
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
    });
    s.on('inbox:message', () => {
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['enquiry'] });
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

  return <Ctx.Provider value={socket}>{children}</Ctx.Provider>;
}

export const useSocket = () => useContext(Ctx);
