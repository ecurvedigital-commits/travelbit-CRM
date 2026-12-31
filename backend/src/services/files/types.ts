/**
 * What a file really is. The browser's MIME type and the extension are only claims, so the
 * first bytes are compared with them: on upload a mismatch is refused, and when a file is
 * opened its detected type picks the viewer.
 */
import path from 'path';
import { badRequest } from '../../lib/http';

export type FileCategory = 'pdf' | 'word' | 'slides' | 'sheet' | 'image' | 'audio' | 'video' | 'text' | 'archive' | 'other';
type Kind =
  | 'pdf' | 'zip' | 'ole' | 'rtf' | 'png' | 'jpg' | 'gif' | 'webp' | 'bmp' | 'tiff' | 'ico' | 'heic' | 'mp3' | 'wav' | 'ogg' | 'flac'
  | 'aac' | 'asf' | 'mp4' | 'ebml' | 'avi' | 'rar' | '7z' | 'gz' | 'tar' | 'exe';

interface TypeDef {
  mime: string;
  category: FileCategory;
  /** Signatures this extension may have. */
  kinds?: Kind[];
  /** Plain text is fine (scripts, CSV, and the HTML / CSV that many tools save as .xls or .doc). */
  text?: boolean;
  /** Older variants have no recognisable signature. */
  loose?: boolean;
}

const text = (mime: string): TypeDef => ({ mime, category: 'text', text: true });
const OOXML = 'application/vnd.openxmlformats-officedocument.';
const ODF = 'application/vnd.oasis.opendocument.';

export const FILE_TYPES: Record<string, TypeDef> = {
  pdf: { mime: 'application/pdf', category: 'pdf', kinds: ['pdf'] },
  doc: { mime: 'application/msword', category: 'word', kinds: ['ole', 'rtf', 'zip'], text: true },
  docx: { mime: `${OOXML}wordprocessingml.document`, category: 'word', kinds: ['zip', 'ole'] }, // ole = password-protected
  odt: { mime: `${ODF}text`, category: 'word', kinds: ['zip'] },
  rtf: { mime: 'application/rtf', category: 'word', kinds: ['rtf'] },
  xls: { mime: 'application/vnd.ms-excel', category: 'sheet', kinds: ['ole', 'zip'], text: true },
  xlsx: { mime: `${OOXML}spreadsheetml.sheet`, category: 'sheet', kinds: ['zip', 'ole'] },
  ods: { mime: `${ODF}spreadsheet`, category: 'sheet', kinds: ['zip'] },
  csv: { mime: 'text/csv', category: 'sheet', text: true },
  ppt: { mime: 'application/vnd.ms-powerpoint', category: 'slides', kinds: ['ole', 'zip'] },
  pptx: { mime: `${OOXML}presentationml.presentation`, category: 'slides', kinds: ['zip', 'ole'] },
  odp: { mime: `${ODF}presentation`, category: 'slides', kinds: ['zip'] },

  png: { mime: 'image/png', category: 'image', kinds: ['png'] },
  jpg: { mime: 'image/jpeg', category: 'image', kinds: ['jpg'] },
  jpeg: { mime: 'image/jpeg', category: 'image', kinds: ['jpg'] },
  gif: { mime: 'image/gif', category: 'image', kinds: ['gif'] },
  webp: { mime: 'image/webp', category: 'image', kinds: ['webp'] },
  bmp: { mime: 'image/bmp', category: 'image', kinds: ['bmp'] },
  svg: { mime: 'image/svg+xml', category: 'image', text: true },
  tif: { mime: 'image/tiff', category: 'image', kinds: ['tiff'] },
  tiff: { mime: 'image/tiff', category: 'image', kinds: ['tiff'] },
  ico: { mime: 'image/x-icon', category: 'image', kinds: ['ico', 'png'] },
  heic: { mime: 'image/heic', category: 'image', kinds: ['heic'] },
  heif: { mime: 'image/heif', category: 'image', kinds: ['heic'] },

  mp3: { mime: 'audio/mpeg', category: 'audio', kinds: ['mp3'], loose: true },
  wav: { mime: 'audio/wav', category: 'audio', kinds: ['wav'] },
  m4a: { mime: 'audio/mp4', category: 'audio', kinds: ['mp4'] },
  aac: { mime: 'audio/aac', category: 'audio', kinds: ['aac', 'mp4'], loose: true },
  ogg: { mime: 'audio/ogg', category: 'audio', kinds: ['ogg'] },
  oga: { mime: 'audio/ogg', category: 'audio', kinds: ['ogg'] },
  opus: { mime: 'audio/ogg', category: 'audio', kinds: ['ogg'] },
  flac: { mime: 'audio/flac', category: 'audio', kinds: ['flac'] },
  wma: { mime: 'audio/x-ms-wma', category: 'audio', kinds: ['asf'] },
  amr: { mime: 'audio/amr', category: 'audio', loose: true },

  mp4: { mime: 'video/mp4', category: 'video', kinds: ['mp4'] },
  m4v: { mime: 'video/x-m4v', category: 'video', kinds: ['mp4'] },
  webm: { mime: 'video/webm', category: 'video', kinds: ['ebml'] },
  mov: { mime: 'video/quicktime', category: 'video', kinds: ['mp4'] },
  mkv: { mime: 'video/x-matroska', category: 'video', kinds: ['ebml'] },
  avi: { mime: 'video/x-msvideo', category: 'video', kinds: ['avi'] },
  '3gp': { mime: 'video/3gpp', category: 'video', kinds: ['mp4'] },

  txt: text('text/plain'),
  log: text('text/plain'),
  md: text('text/markdown'),
  json: text('application/json'),
  xml: text('application/xml'),
  html: text('text/html'),
  htm: text('text/html'),
  css: text('text/css'),
  js: text('text/javascript'),
  ts: text('text/plain'),
  jsx: text('text/plain'),
  tsx: text('text/plain'),
  sql: text('application/sql'),
  yaml: text('application/yaml'),
  yml: text('application/yaml'),

  zip: { mime: 'application/zip', category: 'archive', kinds: ['zip'] },
  rar: { mime: 'application/vnd.rar', category: 'archive', kinds: ['rar'] },
  '7z': { mime: 'application/x-7z-compressed', category: 'archive', kinds: ['7z'] },
  tar: { mime: 'application/x-tar', category: 'archive', kinds: ['tar'], loose: true },
  gz: { mime: 'application/gzip', category: 'archive', kinds: ['gz'] },
  tgz: { mime: 'application/gzip', category: 'archive', kinds: ['gz'] },
};

const KIND_EXT: Record<Exclude<Kind, 'exe'>, string> = {
  pdf: 'pdf', zip: 'zip', ole: 'doc', rtf: 'rtf', png: 'png', jpg: 'jpg', gif: 'gif', webp: 'webp', bmp: 'bmp', tiff: 'tiff', ico: 'ico', heic: 'heic', mp3: 'mp3',
  wav: 'wav', ogg: 'ogg', flac: 'flac', aac: 'aac', asf: 'wma', mp4: 'mp4', ebml: 'mkv', avi: 'avi', rar: 'rar', '7z': '7z', gz: 'gz', tar: 'tar',
};

/** Bytes needed from the start of a file to recognise it (a tar's mark sits at 257). */
export const HEAD_BYTES = 4096;

export const extOf = (name: string) => path.extname(name).slice(1).toLowerCase();

/** The signature in the first bytes, or null. */
export function sniff(h: Buffer): Kind | null {
  const at = (s: string, off = 0) => h.length >= off + s.length && h.toString('latin1', off, off + s.length) === s;
  if (h.length < 4) return null;
  if (at('%PDF-') || h.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (at('PK\x03\x04') || at('PK\x05\x06') || at('PK\x07\x08')) return 'zip';
  if (at('\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1')) return 'ole';
  if (at('{\\rtf')) return 'rtf';
  if (at('\x89PNG\r\n\x1a\n')) return 'png';
  if (at('\xFF\xD8\xFF')) return 'jpg';
  if (at('GIF87a') || at('GIF89a')) return 'gif';
  if (at('RIFF')) return at('WEBP', 8) ? 'webp' : at('WAVE', 8) ? 'wav' : at('AVI ', 8) ? 'avi' : null;
  if (at('BM') && h.length >= 18 && [12, 40, 52, 56, 64, 108, 124].includes(h.readUInt32LE(14))) return 'bmp';
  if (at('II*\0') || at('MM\0*') || at('II+\0') || at('MM\0+')) return 'tiff';
  if (at('ftyp', 4)) return /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)/.test(h.toString('latin1', 8, 12)) ? 'heic' : 'mp4';
  if (/^(moov|mdat|wide|free|skip)$/.test(h.toString('latin1', 4, 8))) return 'mp4'; // QuickTime before ftyp
  if (at('\x1A\x45\xDF\xA3')) return 'ebml';
  if (at('OggS')) return 'ogg';
  if (at('fLaC')) return 'flac';
  if (at('\x30\x26\xB2\x75\x8E\x66\xCF\x11')) return 'asf';
  if (at('Rar!\x1A\x07')) return 'rar';
  if (at("7z\xBC\xAF\x27\x1C")) return '7z';
  if (at('\x1F\x8B\x08')) return 'gz';
  if (at('ustar', 257)) return 'tar';
  if (at('ID3') && h[3] < 0x10) return 'mp3';
  if (at('\x7FELF')) return 'exe';
  if (at('MZ') && h.subarray(0, 128).includes(0)) return 'exe';
  if (at('\0\0\x01\0') && h[4] > 0 && h[5] === 0) return 'ico';
  if (h[0] === 0xff && h[1] !== 0xfe && (h[1] & 0xe0) === 0xe0) return (h[1] & 0x06) === 0 ? 'aac' : 'mp3';
  return null;
}

/** Text has no NUL bytes, except UTF-16, which starts with a byte-order mark. */
export function looksLikeText(h: Buffer): boolean {
  if (h.length >= 2 && ((h[0] === 0xff && h[1] === 0xfe) || (h[0] === 0xfe && h[1] === 0xff))) return true;
  return !h.includes(0);
}

const fits = (d: TypeDef, h: Buffer, kind: Kind | null) => (kind ? !!d.kinds?.includes(kind) : (!!d.text && looksLikeText(h)) || !!d.loose);

export interface DetectedType {
  ext: string;
  mime: string;
  category: FileCategory;
}
const as = (ext: string): DetectedType => ({ ext, mime: FILE_TYPES[ext].mime, category: FILE_TYPES[ext].category });

/** Name, declared MIME type and (when at hand) first bytes → what to treat the file as. Bytes win. */
export function detectType(name: string, declared?: string | null, head?: Buffer): DetectedType {
  const ext = extOf(name);
  const known = FILE_TYPES[ext];
  const kind = head ? sniff(head) : null;
  if (known && (!head || fits(known, head, kind))) return as(ext);
  if (kind && kind !== 'exe') return as(KIND_EXT[kind]);
  if (kind === 'exe') return { ext, mime: 'application/octet-stream', category: 'other' };
  const mime = (declared ?? '').split(';')[0].trim().toLowerCase();
  const byMime = Object.keys(FILE_TYPES).find((e) => FILE_TYPES[e].mime === mime);
  if (byMime && (!head || fits(FILE_TYPES[byMime], head, kind))) return as(byMime);
  if (!head && /^(image|audio|video)\//.test(mime)) return { ext, mime, category: mime.split('/')[0] as FileCategory };
  if (head?.length && looksLikeText(head)) return { ext: ext || 'txt', mime: 'text/plain', category: 'text' };
  return { ext, mime: 'application/octet-stream', category: 'other' };
}

/** Refuses empty files, programs, unknown formats, and content that contradicts the extension. */
export function assertUploadable(name: string, head: Buffer): DetectedType {
  if (!head.length) throw badRequest(`"${name}" is empty`);
  const ext = extOf(name);
  const kind = sniff(head);
  if (kind === 'exe') throw badRequest(`"${name}" is a program. Executable files are not allowed`);
  const def = FILE_TYPES[ext];
  if (!def) throw badRequest(ext ? `.${ext} files are not supported` : `"${name}" has no file extension, so its format is unknown`);
  if (!fits(def, head, kind)) throw badRequest(`"${name}" is not a valid .${ext} file: its content does not match the extension`);
  if (ext === 'svg' && !/<svg[\s>]/i.test(head.toString('utf8'))) throw badRequest(`"${name}" is not a valid .svg file`);
  return as(ext);
}

/** Browsers send UTF-8 names, but the form parser reads them as Latin-1 (हिन्दी.pdf → à¤¹…). */
export function utf8Name(raw: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\xff]/.test(raw)) return raw;
  const s = Buffer.from(raw, 'latin1').toString('utf8');
  return s.includes('\uFFFD') ? raw : s;
}

/** The original name without folders or control characters, at most 200 characters, extension kept. */
export function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const base = raw.split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim() || 'file';
  if (base.length <= 200) return base;
  const ext = path.extname(base).slice(0, 12);
  return base.slice(0, 200 - ext.length) + ext;
}

/** "Ticket.pdf" → "Ticket (2).pdf" when the name is taken (compared without upper/lower case). */
export function uniqueName(name: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const next = `${stem} (${i})${ext}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

/** RFC 6266 header: an ASCII name for old clients and the real one in UTF-8. */
export function contentDisposition(type: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
