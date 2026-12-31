/** Drag-and-drop upload of several files, each with its own progress, error and retry. */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertCircle, CheckCircle2, FileUp, RotateCw, X } from 'lucide-react';
import { api, uploadWithProgress } from '../../services/api';
import { useFileViewer } from './FileViewer';
import { ACCEPT, extOf, formatSize, isSupported } from './types';

interface Job {
  id: number;
  file: File;
  fields: Record<string, string>;
  progress: number;
  state: 'waiting' | 'sending' | 'done' | 'failed' | 'refused';
  error?: string;
  abort?: AbortController;
}
const PARALLEL = 2;
let nextId = 1;

export function FileUploadManager({ url, fields, onUploaded, hint }: { url: string; fields: Record<string, string | undefined>; onUploaded: (names: string[]) => void; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const viewer = useFileViewer();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [over, setOver] = useState(false);
  const { data: limits } = useQuery<{ maxUploadMb: number }>({ queryKey: ['file-limits'], queryFn: () => api.get('/files/limits'), staleTime: Infinity });
  const maxMb = limits?.maxUploadMb ?? 50;
  const patch = (id: number, p: Partial<Job>) => setJobs((all) => all.map((j) => (j.id === id ? { ...j, ...p } : j)));

  const live = useRef(true);
  const current = useRef(jobs);
  current.current = jobs;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      current.current.forEach((j) => j.abort?.abort());
    };
  }, []);

  const add = (picked: Iterable<File>) => {
    const files = [...picked]; // the browser empties its own list as soon as the input is reset
    const extra = Object.fromEntries(Object.entries(fields).filter((e): e is [string, string] => !!e[1]));
    const refuse = (f: File) =>
      !f.size ? 'This file is empty' : f.size > maxMb * 1024 * 1024 ? `Too large: ${formatSize(f.size)} (maximum ${maxMb} MB)` : !isSupported(f.name) ? `${extOf(f.name) ? `.${extOf(f.name)} files are` : 'Files without an extension are'} not supported` : undefined;
    setJobs((all) => [
      ...all.filter((j) => j.state !== 'done'),
      ...files.map((file): Job => {
        const error = refuse(file);
        return { id: nextId++, file, fields: extra, progress: 0, state: error ? 'refused' : 'waiting', error };
      }),
    ]);
  };

  const done = useRef<string[]>([]);
  const started = useRef(new Set<number>());
  useEffect(() => {
    const busy = jobs.filter((j) => j.state === 'sending').length;
    for (const j of jobs.filter((x) => x.state === 'waiting' && !started.current.has(x.id)).slice(0, PARALLEL - busy)) {
      started.current.add(j.id);
      const abort = new AbortController();
      patch(j.id, { state: 'sending', abort, progress: 0, error: undefined });
      const fd = new FormData();
      for (const [k, v] of Object.entries(j.fields)) fd.append(k, v);
      fd.append('file', j.file);
      uploadWithProgress<{ name?: string }>(url, fd, (progress) => live.current && patch(j.id, { progress }), abort.signal)
        .then((r) => {
          done.current.push(r?.name ?? j.file.name);
          if (live.current) patch(j.id, { state: 'done', progress: 1 });
        })
        .catch((e: Error) => live.current && !abort.signal.aborted && patch(j.id, { state: 'failed', error: e.message }))
        .finally(() => started.current.delete(j.id));
    }
    // Refresh the list once the whole batch is through, not after every file.
    if (done.current.length && !jobs.some((j) => j.state === 'waiting' || j.state === 'sending')) {
      const names = done.current;
      done.current = [];
      onUploaded(names);
      setTimeout(() => live.current && setJobs((all) => all.filter((j) => j.state !== 'done')), 2500);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(e.dataTransfer.files);
        }}
        className={clsx('flex w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-4 text-center transition', over ? 'border-forest bg-mint-soft' : 'border-ink-line bg-slate-50 hover:border-forest')}
      >
        <FileUp className="h-6 w-6 text-forest" />
        <span className="text-sm font-medium text-ink">
          <span className="hidden sm:inline">Drop files here, or click to choose</span>
          <span className="sm:hidden">Choose files</span>
        </span>
        <span className="text-xs text-ink-muted">PDF, Office, images, audio, video, text and archives, up to {maxMb} MB each.{hint && ` ${hint}`}</span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        aria-label="Choose files"
        onChange={(e) => {
          add(e.target.files ?? []);
          e.target.value = '';
        }}
      />
      {!!jobs.length && (
        <ul className="mt-2 space-y-1.5" aria-live="polite">
          {jobs.map((j) => (
            <li key={j.id} className="rounded-xl border border-ink-line px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                {j.state === 'done' ? <CheckCircle2 className="h-4 w-4 shrink-0 text-success" /> : j.error ? <AlertCircle className="h-4 w-4 shrink-0 text-danger" /> : null}
                <button type="button" className="min-w-0 flex-1 truncate text-left font-medium text-ink hover:underline" onClick={() => viewer.open({ name: j.file.name, local: j.file })}>
                  {j.file.name}
                </button>
                <span className="shrink-0 tabular-nums text-ink-muted">{j.state === 'sending' ? (j.progress < 1 ? `${Math.round(j.progress * 100)}%` : 'Checking…') : formatSize(j.file.size)}</span>
                {j.state === 'failed' && (
                  <button type="button" className="rounded p-0.5 hover:bg-mint-soft" onClick={() => patch(j.id, { state: 'waiting', error: undefined })} aria-label={`Retry ${j.file.name}`}>
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                )}
                {j.state !== 'done' && (
                  <button
                    type="button"
                    className="rounded p-0.5 hover:bg-mint-soft"
                    aria-label={`${j.state === 'sending' ? 'Cancel' : 'Remove'} ${j.file.name}`}
                    onClick={() => {
                      j.abort?.abort();
                      setJobs((all) => all.filter((x) => x.id !== j.id));
                    }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {j.error && <p className="mt-1 text-danger">{j.error}</p>}
              {j.state === 'sending' && (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.round(j.progress * 100)}>
                  <div className="h-full bg-forest transition-all" style={{ width: `${j.progress * 100}%` }} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
