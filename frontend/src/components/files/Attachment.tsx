/** How a file looks inside a chat bubble, an email or a list, before it is opened. */
import { useState } from 'react';
import { ExternalLink, FileX, Play } from 'lucide-react';
import { useFileViewer } from './FileViewer';
import { useFileLink } from './links';
import { categoryOf, FILE_ICON, type FileCategory, type FileItem } from './types';

/** Small square picture for lists; an icon when there is none. */
export function FileThumb({ fileRef, name, mime, disabled }: { fileRef: string; name: string; mime?: string; disabled?: boolean }) {
  const category = categoryOf(name, mime);
  const link = useFileLink(category === 'image' && !disabled ? fileRef : undefined);
  const [failed, setFailed] = useState(false);
  const Icon = FILE_ICON[category];
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-mint-soft text-forest">
      {link?.thumb && !failed ? <img src={link.thumb} alt="" loading="lazy" className="h-full w-full object-cover" onError={() => setFailed(true)} /> : <Icon className="h-5 w-5" />}
    </span>
  );
}

export interface ChatAttachmentInfo {
  type?: string;
  url: string;
  name?: string;
  mimeType?: string;
  fileRef: string;
}

const META_CDN = /^https:\/\/([a-z0-9-]+\.)*(fbcdn\.net|fbsbx\.com|cdninstagram\.com|facebook\.com|whatsapp\.net)\//i;
/** A file the CRM can load, unlike a shared post or a link to some website. */
export const isViewable = (a: { url: string; type?: string }) => a.url.startsWith('/api/') || (META_CDN.test(a.url) && a.type !== 'share' && a.type !== 'fallback');

export function attachmentKind(a: { type?: string; url: string; name?: string; mimeType?: string }): FileCategory {
  if (a.type === 'image' || a.type === 'sticker') return 'image';
  if (a.type === 'video' || a.type === 'ig_reel' || a.type === 'reel') return 'video';
  if (a.type === 'audio' || a.type === 'voice') return 'audio';
  return categoryOf(a.name ?? a.url.split('?')[0], a.mimeType);
}

const LABEL: Partial<Record<FileCategory, string>> = { image: 'Photo', video: 'Video', audio: 'Voice note' };
export const attachmentItem = (a: ChatAttachmentInfo): FileItem => ({ name: a.name || LABEL[attachmentKind(a)] || 'Attachment', fileRef: a.fileRef });

/** `all` lets the viewer step through the files of the same message. */
export function AttachmentPreview({ att, all }: { att: ChatAttachmentInfo; all: ChatAttachmentInfo[] }) {
  const viewer = useFileViewer();
  const viewable = isViewable(att);
  const kind = attachmentKind(att);
  const media = viewable && (kind === 'image' || kind === 'audio');
  const link = useFileLink(media ? att.fileRef : undefined);
  const [failed, setFailed] = useState(false);
  const open = () => {
    const list = all.filter(isViewable);
    viewer.open(list.map(attachmentItem), Math.max(0, list.indexOf(att)));
  };
  const name = attachmentItem(att).name;
  const row = 'mt-1.5 flex w-full items-center gap-2 rounded-xl border border-black/10 bg-black/[0.04] px-2.5 py-2 text-left text-xs font-medium text-ink transition hover:bg-black/[0.08]';

  if (!viewable) {
    if (!/^https?:\/\//i.test(att.url)) return null;
    return (
      <a href={att.url} target="_blank" rel="noreferrer" className={row}>
        <ExternalLink className="h-4 w-4 shrink-0 text-forest" />
        <span className="min-w-0 flex-1 truncate">{att.name || (att.type === 'share' ? 'Shared post / link' : 'Open link')}</span>
      </a>
    );
  }
  if (kind === 'image' && !failed)
    return (
      <button type="button" onClick={open} aria-label={`Open ${name}`} className="mt-1.5 block min-h-[96px] min-w-[120px] overflow-hidden rounded-xl border border-black/10 bg-black/[0.04]">
        {link?.thumb && <img src={link.thumb} alt={name} loading="lazy" onError={() => setFailed(true)} className="max-h-64 w-full max-w-[280px] object-cover transition hover:opacity-95" />}
      </button>
    );
  if (kind === 'audio' && !failed)
    return (
      <div className="mt-1.5">
        <audio src={link?.view} controls preload="none" onError={() => link?.view && setFailed(true)} className="max-w-[260px]" />
        <button type="button" onClick={open} className="text-[11px] font-semibold underline opacity-80 hover:opacity-100">
          Open player
        </button>
      </div>
    );
  if (kind === 'video')
    return (
      <button type="button" onClick={open} aria-label={`Play ${name}`} className="mt-1.5 flex h-32 w-56 max-w-full flex-col items-center justify-center gap-2 rounded-xl bg-navy px-3 text-xs text-white hover:brightness-125">
        <span className="grid h-11 w-11 place-items-center rounded-full bg-white/20">
          <Play className="h-5 w-5 fill-current" />
        </span>
        <span className="max-w-full truncate">{name}</span>
      </button>
    );
  const Icon = failed ? FileX : FILE_ICON[kind];
  return (
    <button type="button" onClick={open} className={row}>
      <Icon className="h-4 w-4 shrink-0 text-forest" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
    </button>
  );
}
