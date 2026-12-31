import { useEffect, useState } from 'react';
import { api } from '../../services/api';

/** Asks the server to convert a file (to PDF or a playable format) and waits until it is done. */
export function useConversion(fileRef: string | undefined, enabled: boolean) {
  const [state, set] = useState<{ url?: string; error?: string }>({});
  useEffect(() => {
    if (!enabled || !fileRef) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async (wait: number) => {
      try {
        const r = await api.post<{ status: string; url?: string }>('/files/convert', { ref: fileRef });
        if (stop) return;
        if (r.url) set({ url: r.url });
        else timer = setTimeout(() => void ask(Math.min(5000, wait * 1.4)), wait);
      } catch (e) {
        if (!stop) set({ error: (e as Error).message });
      }
    };
    set({});
    void ask(800);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [fileRef, enabled]);
  return state;
}
