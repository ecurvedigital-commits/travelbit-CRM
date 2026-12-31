import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, Maximize, Minimize, X } from 'lucide-react';
import { api, fetchFile } from '../../services/api';
import { Loading } from '../ui';
import { Fallback } from './Fallback';
import { categoryOf, extOf, FILE_ICON, formatSize, PreviewError, type FileItem, type OpenedFile } from './types';

const PdfViewer = lazy(() => import('./PdfViewer'));
const ImageViewer = lazy(() => import('./ImageViewer'));
const MediaViewer = lazy(() => import('./MediaViewer'));
const OfficeViewer = lazy(() => import('./OfficeViewer'));
const SheetViewer = lazy(() => import('./SheetViewer'));
const TextViewer = lazy(() => import('./TextViewer'));
const ArchiveViewer = lazy(() => import('./ArchiveViewer'));

function fromBlob(blob: Blob, name: string): OpenedFile {
  const url = URL.createObjectURL(blob);
  return { name, ext: extOf(name), mime: blob.type, category: categoryOf(name, blob.type), size: blob.size, blob, urls: { view: url, download: url } };
}

async function load(item: FileItem): Promise<OpenedFile> {
  if (item.local) return fromBlob(item.local, item.local.name);
  if (item.apiPath) {
    const { blob, name } = await fetchFile(item.apiPath);
    return fromBlob(blob, name || item.name);
  }
  const f = await api.post<OpenedFile & { ref: string }>('/files/open', { ref: item.fileRef });
  return { ...f, fileRef: f.ref };
}

/** A viewer that crashes must not leave a blank screen (or take the CRM down with it). */
class Guard extends Component<{ file: OpenedFile; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    return error ? <Fallback file={this.props.file} message={error instanceof PreviewError ? error.message : 'This file could not be displayed. It may be damaged.'} /> : this.props.children;
  }
}

function UniversalFileViewer({ file }: { file: OpenedFile }) {
  if (!file.size) return <Fallback file={file} message="This file is empty." />;
  if (file.locked) return <Fallback file={file} message="This document is password-protected. Download it and open it with the password." />;
  switch (file.category) {
    case 'pdf':
      return <PdfViewer file={file} />;
    case 'image':
      return <ImageViewer file={file} />;
    case 'audio':
    case 'video':
      return <MediaViewer file={file} />;
    case 'word':
    case 'slides':
      return file.kind == null && file.ext === 'doc' && !file.blob ? <TextViewer file={file} /> : <OfficeViewer file={file} />;
    case 'sheet':
      return <SheetViewer file={file} />;
    case 'text':
      return <TextViewer file={file} />;
    case 'archive':
      return <ArchiveViewer file={file} />;
    default:
      return <Fallback file={file} message={`${file.ext ? `.${file.ext} files` : 'Files of this type'} cannot be previewed in the CRM.`} />;
  }
}

export default function FilePreviewModal({ files, index, onIndex, onClose }: { files: FileItem[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const shell = useRef<HTMLDivElement>(null);
  const item = files[index];
  const [full, setFull] = useState(false);
  const { data: file, error, isFetching } = useQuery({
    queryKey: ['file-open', item.fileRef ?? item.apiPath ?? [item.local?.name, item.local?.size, item.local?.lastModified]],
    queryFn: () => load(item),
    staleTime: item.fileRef ? 45 * 60_000 : 0, // the links in it work for an hour
    gcTime: item.fileRef ? 50 * 60_000 : 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    const url = file?.blob && file.urls.view;
    return () => void (url && setTimeout(() => URL.revokeObjectURL(url), 60_000)); // a download may still be reading it
  }, [file]);

  const go = useCallback((d: number) => files[index + d] && onIndex(index + d), [files, index, onIndex]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    shell.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);
  useEffect(() => {
    // Capture phase: a dialog below the viewer must not close on the same Escape.
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.('input,select,textarea,video,audio');
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        if (!document.fullscreenElement) onClose();
      } else if (!typing && e.key === 'ArrowLeft') go(-1);
      else if (!typing && e.key === 'ArrowRight') go(1);
      else if (e.key === 'Tab' && shell.current) {
        const f = [...shell.current.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input,select,video,audio,iframe,[tabindex="0"]')];
        const edge = e.shiftKey ? f[0] : f[f.length - 1];
        if (f.length && (document.activeElement === edge || !shell.current.contains(document.activeElement))) {
          e.preventDefault();
          (e.shiftKey ? f[f.length - 1] : f[0]).focus();
        }
      }
    };
    const fs = () => setFull(!!document.fullscreenElement);
    window.addEventListener('keydown', key, true);
    document.addEventListener('fullscreenchange', fs);
    return () => {
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('fullscreenchange', fs);
    };
  }, [go, onClose]);

  const name = file?.name ?? item.name;
  const Icon = FILE_ICON[file?.category ?? categoryOf(name)];
  const arrow = 'btn-ghost btn-sm !px-2';
  return createPortal(
    <div className="fixed inset-0 z-[70] flex justify-center bg-navy/60 backdrop-blur-[2px] sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={shell} tabIndex={-1} role="dialog" aria-modal aria-label={name} data-file-viewer className="animate-pop-in flex h-full w-full max-w-7xl flex-col overflow-hidden bg-white shadow-lift !outline-none !ring-0 sm:rounded-2xl">
        <header className="flex shrink-0 items-center gap-2 border-b border-ink-line px-3 py-2 sm:px-4">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-mint text-forest">
            <Icon className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-bold" title={name}>
              {name}
            </h2>
            <div className="truncate text-[11px] text-ink-muted">{file ? `${(file.ext || 'file').toUpperCase()} · ${formatSize(file.size)}` : error ? 'Not available' : 'Loading…'}</div>
          </div>
          {files.length > 1 && (
            <div className="flex shrink-0 items-center">
              <button type="button" className={arrow} disabled={index === 0} onClick={() => go(-1)} aria-label="Previous file">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="whitespace-nowrap text-xs tabular-nums text-ink-muted">
                {index + 1} / {files.length}
              </span>
              <button type="button" className={arrow} disabled={index === files.length - 1} onClick={() => go(1)} aria-label="Next file">
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
          {file && (
            <a className="btn-outline btn-sm" href={file.urls.download} download={file.name} aria-label="Download">
              <Download className="h-4 w-4" /> <span className="hidden sm:inline">Download</span>
            </a>
          )}
          {document.fullscreenEnabled && (
            <button type="button" className={`${arrow} hidden sm:inline-flex`} onClick={() => void (full ? document.exitFullscreen() : shell.current?.requestFullscreen())?.catch(() => undefined)} aria-label={full ? 'Leave full screen' : 'Full screen'}>
              {full ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          )}
          <button type="button" className={arrow} onClick={onClose} aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="relative flex min-h-0 flex-1 flex-col bg-slate-100">
          {file && !(isFetching && item.fileRef === undefined) ? (
            <Guard key={`${index}:${file.urls.view}`} file={file}>
              <Suspense fallback={<Loading />}>
                <UniversalFileViewer file={file} />
              </Suspense>
            </Guard>
          ) : error ? (
            <Fallback message={(error as Error).message} />
          ) : (
            <Loading label="Opening file…" />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
