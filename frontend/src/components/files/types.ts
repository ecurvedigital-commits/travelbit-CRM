/** Shared by everything that shows a file. The server decides what a stored file is; the map here serves files not uploaded yet. */
import { FileArchive, FileAudio, FileCode, FileImage, FileQuestion, FileSpreadsheet, FileText, FileVideo, Presentation, type LucideIcon } from 'lucide-react';

export type FileCategory = 'pdf' | 'word' | 'slides' | 'sheet' | 'image' | 'audio' | 'video' | 'text' | 'archive' | 'other';

/** A file to open: one stored in the CRM (`fileRef`), a PDF the API makes (`apiPath`), or one just picked (`local`). */
export interface FileItem {
  name: string;
  /** doc:<id> · msg:<messageId>:<n> · followup:<id>:<n> · quote:<id> */
  fileRef?: string;
  apiPath?: string;
  local?: File;
}

export interface OpenedFile {
  name: string;
  ext: string;
  mime: string;
  category: FileCategory;
  /** Signature found in the content, e.g. "ole" for a password-protected .docx. */
  kind?: string | null;
  size: number;
  locked?: boolean;
  pages?: number;
  /** A picture that is cut off or broken: the browser may show part of it, or nothing. */
  damaged?: boolean;
  convert?: 'pdf' | 'media' | null;
  fileRef?: string;
  urls: { view: string; download: string; image?: string };
  /** Content already in the browser (generated PDFs, local files). */
  blob?: Blob;
}

const EXT: Record<Exclude<FileCategory, 'other'>, string> = {
  pdf: 'pdf',
  word: 'doc docx odt rtf',
  slides: 'ppt pptx odp',
  sheet: 'xls xlsx ods csv',
  image: 'png jpg jpeg gif webp bmp svg tif tiff ico heic heif',
  audio: 'mp3 wav m4a aac ogg oga opus flac wma amr',
  video: 'mp4 m4v webm mov mkv avi 3gp',
  text: 'txt log md json xml html htm css js ts jsx tsx sql yaml yml',
  archive: 'zip rar 7z tar gz tgz',
};
const BY_EXT = new Map(Object.entries(EXT).flatMap(([c, l]) => l.split(' ').map((e) => [e, c as FileCategory] as const)));

export const extOf = (name: string) => (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? '').toLowerCase();
export const categoryOf = (name: string, mime = ''): FileCategory => BY_EXT.get(extOf(name)) ?? (mime.includes('pdf') ? 'pdf' : /^(image|audio|video)\//.test(mime) ? (mime.split('/')[0] as FileCategory) : 'other');
export const isSupported = (name: string) => BY_EXT.has(extOf(name));
export const ACCEPT = [...BY_EXT.keys()].map((e) => `.${e}`).join(',');

export const FILE_ICON: Record<FileCategory, LucideIcon> = {
  pdf: FileText,
  word: FileText,
  slides: Presentation,
  sheet: FileSpreadsheet,
  image: FileImage,
  audio: FileAudio,
  video: FileVideo,
  text: FileCode,
  archive: FileArchive,
  other: FileQuestion,
};

export function formatSize(n: number) {
  if (n < 1024) return `${n} bytes`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < 2) [v, i] = [v / 1024, i + 1];
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

/** What went wrong, in words for the user; viewers throw it and the shell shows it with a download button. */
export class PreviewError extends Error {}

export async function readBytes(f: OpenedFile, maxBytes: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (f.size > maxBytes) throw new PreviewError(`This file is too large to preview (${formatSize(f.size)}). Download it to open it.`);
  if (f.blob) return f.blob.arrayBuffer();
  const res = await fetch(f.urls.view, { signal });
  if (!res.ok) throw new PreviewError(await errorText(res));
  return res.arrayBuffer();
}

export async function errorText(res: Response) {
  const body = await res.json().catch(() => null);
  return (body?.error?.message as string | undefined) ?? `The file could not be loaded (${res.status})`;
}
