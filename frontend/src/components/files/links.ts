/** Signed links for thumbnails and players. All files of a page are asked for in one request. */
import { useQuery } from '@tanstack/react-query';
import { api } from '../../services/api';
import type { FileCategory } from './types';

export interface FileLinkInfo {
  ref: string;
  name?: string;
  category?: FileCategory;
  thumb?: string;
  view?: string;
  error?: string;
}

let waiting = new Map<string, { resolve: (l: FileLinkInfo) => void; reject: (e: unknown) => void }[]>();

function flush() {
  const batch = waiting;
  waiting = new Map();
  const refs = [...batch.keys()];
  for (let i = 0; i < refs.length; i += 100) {
    const part = refs.slice(i, i + 100);
    api.post<{ files: FileLinkInfo[] }>('/files/links', { refs: part }).then(
      (r) => r.files.forEach((f) => batch.get(f.ref)?.forEach((w) => w.resolve(f))),
      (e) => part.forEach((ref) => batch.get(ref)?.forEach((w) => w.reject(e))),
    );
  }
}

function linkFor(ref: string) {
  return new Promise<FileLinkInfo>((resolve, reject) => {
    if (!waiting.size) setTimeout(flush, 20);
    waiting.set(ref, [...(waiting.get(ref) ?? []), { resolve, reject }]);
  });
}

/** Links live for an hour; they are renewed before that, and kept while moving between pages. */
export function useFileLink(ref: string | undefined) {
  return useQuery({ queryKey: ['file-link', ref], queryFn: () => linkFor(ref!), enabled: !!ref, staleTime: 45 * 60_000, gcTime: 50 * 60_000, refetchOnWindowFocus: false }).data;
}
