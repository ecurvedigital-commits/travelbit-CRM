import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Folder, Lock } from 'lucide-react';
import { api } from '../../services/api';
import { Loading, useToast } from '../ui';
import { Fallback, toolbarClass } from './Fallback';
import { categoryOf, extOf, FILE_ICON, formatSize, type OpenedFile } from './types';

interface Entry {
  path: string;
  size: number;
  modified: string | null;
  folder: boolean;
  encrypted: boolean;
}
interface Listing {
  entries: Entry[];
  total: number;
  totalSize: number;
  encrypted: boolean;
}
const SHOW = 300;

/** What an archive holds. Single files can be downloaded; nothing is unpacked to the server's disk or run. */
export default function ArchiveViewer({ file }: { file: OpenedFile }) {
  const toast = useToast();
  const [filter, setFilter] = useState('');
  const [shown, setShown] = useState(SHOW);
  const [busy, setBusy] = useState('');
  const { data, error } = useQuery<Listing>({ queryKey: ['archive', file.fileRef], queryFn: () => api.post('/files/archive', { ref: file.fileRef }), enabled: !!file.fileRef, retry: false, staleTime: Infinity, refetchOnWindowFocus: false });
  const rows = useMemo(() => (data?.entries ?? []).filter((e) => e.path.toLowerCase().includes(filter.trim().toLowerCase())), [data, filter]);
  if (!file.fileRef) return <Fallback file={file} message="The contents of an archive can be viewed after it is uploaded." />;
  if (error) return <Fallback file={file} message={(error as Error).message} />;
  if (!data) return <Loading label="Reading archive…" />;

  const download = async (e: Entry) => {
    setBusy(e.path);
    try {
      const { url } = await api.post<{ url: string }>('/files/archive/entry', { ref: file.fileRef, path: e.path });
      const res = await fetch(url);
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? 'Download failed');
      const href = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = href;
      a.download = e.path.split('/').pop()!;
      a.click();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy('');
    }
  };
  const files = data.entries.filter((e) => !e.folder).length;
  return (
    <>
      <div className={toolbarClass}>
        <span className="text-ink-muted">
          {files.toLocaleString('en-IN')} files · {formatSize(data.totalSize)} unpacked{data.total > data.entries.length && ` · showing the first ${data.entries.length} of ${data.total} entries`}
        </span>
        {data.encrypted && (
          <span className="inline-flex items-center gap-1 text-saffron-700">
            <Lock className="h-3.5 w-3.5" /> Locked files need the password: download the archive to open them
          </span>
        )}
        <input className="input ml-auto !w-44 !py-1 text-xs" placeholder="Filter by name" aria-label="Filter by name" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-auto bg-white">
        <table className="table-base">
          <thead className="sticky top-0 z-10">
            <tr>
              <th>Name</th>
              <th className="hidden sm:table-cell">Type</th>
              <th className="!text-right">Size</th>
              <th className="hidden md:table-cell">Modified</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((e, i) => {
              const Icon = e.folder ? Folder : FILE_ICON[categoryOf(e.path)];
              const parts = e.path.split('/');
              const name = parts.pop() || e.path;
              return (
                <tr key={i}>
                  <td className="max-w-0 w-full">
                    <span className="flex items-center gap-2">
                      <Icon className="h-4 w-4 shrink-0 text-forest" />
                      <span className="min-w-0 truncate" title={e.path}>
                        {parts.length > 0 && <span className="text-ink-faint">{parts.join('/')}/</span>}
                        {name}
                      </span>
                      {e.encrypted && <Lock className="h-3 w-3 shrink-0 text-saffron-700" />}
                    </span>
                  </td>
                  <td className="hidden text-xs uppercase text-ink-muted sm:table-cell">{e.folder ? 'Folder' : extOf(e.path) || '–'}</td>
                  <td className="whitespace-nowrap text-right text-xs tabular-nums">{e.folder ? '' : formatSize(e.size)}</td>
                  <td className="hidden whitespace-nowrap text-xs text-ink-muted md:table-cell">{e.modified ?? ''}</td>
                  <td>
                    {!e.folder && !e.encrypted && (
                      <button type="button" className="btn-ghost btn-sm !px-2" disabled={!!busy} onClick={() => void download(e)} aria-label={`Download ${name}`}>
                        <Download className={busy === e.path ? 'h-4 w-4 animate-pulse' : 'h-4 w-4'} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && <p className="p-8 text-center text-sm text-ink-muted">{filter ? 'No file matches.' : 'This archive is empty.'}</p>}
        {rows.length > shown && (
          <button type="button" className="btn-outline btn-sm mx-auto my-3 !flex" onClick={() => setShown(shown + SHOW)}>
            Show more
          </button>
        )}
      </div>
    </>
  );
}
