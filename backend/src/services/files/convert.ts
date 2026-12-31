/**
 * Previews the browser cannot make itself, created only when somebody opens the file:
 *   thumb / image  sharp        (thumbnails; TIFF → PNG)
 *   pdf            LibreOffice  (Word, PowerPoint, OpenDocument, RTF)
 *   media          ffmpeg       (AVI, WMA, codecs the browser lacks)
 * LibreOffice and ffmpeg are optional programs on the server. Without them the viewer falls
 * back to its built-in Office renderers, or offers the download.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { pathToFileURL } from 'url';
import { env } from '../../config/env';
import { HttpError } from '../../lib/http';
import { logger } from '../../lib/logger';
import { cached, putCache, readAll, readHead, withPlainFile, type DiskFile } from './store';
import { sniff, type DetectedType } from './types';

type Sharp = typeof import('sharp').default;
let sharpLib: Sharp | null | undefined;
/** sharp ships a native library; on a host where it cannot load, images are simply shown unscaled. */
function sharp(): Sharp | null {
  if (sharpLib === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const m = require('sharp') as Sharp & { default?: Sharp };
      sharpLib = m.default ?? m;
      sharpLib.cache(false);
      sharpLib.concurrency(1);
    } catch (e) {
      logger.warn({ err: e }, 'sharp not available: no thumbnails or TIFF previews');
      sharpLib = null;
    }
  }
  return sharpLib;
}

function findProgram(configured: string | undefined, names: string[], places: string[]): string | null {
  if (configured) return fs.existsSync(configured) ? configured : null;
  const exts = process.platform === 'win32' ? ['.exe', '.com'] : [''];
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const c of [...dirs.flatMap((d) => names.flatMap((n) => exts.map((x) => path.join(d, n + x)))), ...places]) if (fs.existsSync(c)) return c;
  return null;
}
let programs: { office: string | null; ffmpeg: string | null } | undefined;
export function converters() {
  programs ??= {
    office: findProgram(env.SOFFICE_PATH, ['soffice', 'libreoffice'], ['/opt/libreoffice/program/soffice', 'C:\\Program Files\\LibreOffice\\program\\soffice.com', '/Applications/LibreOffice.app/Contents/MacOS/soffice']),
    ffmpeg: findProgram(env.FFMPEG_PATH, ['ffmpeg'], []),
  };
  return programs;
}

export type Conversion = 'pdf' | 'media';
export const conversionFor = (t: DetectedType): Conversion | null =>
  t.category === 'word' || t.category === 'slides' ? (converters().office ? 'pdf' : null) : t.category === 'audio' || t.category === 'video' ? (converters().ffmpeg ? 'media' : null) : null;

// ── Images ──
const SHARP_KINDS = new Set(['png', 'jpg', 'gif', 'webp', 'tiff']);
const LIMITS = { limitInputPixels: 100_000_000, failOn: 'error' as const };

/** A small WebP, or null when the original has to be used (SVG, ICO, BMP, HEIC). */
export async function thumbnail(ref: string, f: DiskFile): Promise<DiskFile | null> {
  const hit = await cached(ref, 'thumb', f.encrypted);
  if (hit) return hit;
  const lib = sharp();
  if (!lib || !SHARP_KINDS.has(sniff(await readHead(f)) ?? '')) return null;
  try {
    const out = await lib(await readAll(f), LIMITS).rotate().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    return await putCache(ref, 'thumb', f.encrypted, out);
  } catch {
    return null; // damaged image: the viewer reports it
  }
}

/** Browsers show the start of a cut-off picture (or nothing at all) without an error, so the viewer has to be told. */
export async function imageDamaged(ref: string, f: DiskFile): Promise<boolean> {
  const lib = sharp();
  if (!lib || (await thumbnail(ref, f))) return false;
  const m = await lib(await readAll(f), { limitInputPixels: false })
    .metadata()
    .catch(() => null);
  return !m || (m.width ?? 0) * (m.height ?? 0) <= LIMITS.limitInputPixels; // a huge picture is only too big for a thumbnail
}

export async function imagePages(f: DiskFile): Promise<number> {
  const lib = sharp();
  if (!lib) return 0;
  return lib(await readAll(f), LIMITS)
    .metadata()
    .then((m) => m.pages ?? 1)
    .catch(() => 0);
}

/** One page of a TIFF as PNG. */
export async function imageAsPng(ref: string, f: DiskFile, page: number): Promise<DiskFile> {
  const hit = await cached(ref, `page${page}`, f.encrypted);
  if (hit) return hit;
  const lib = sharp();
  if (!lib) throw new HttpError(422, 'This image format cannot be shown on this server');
  try {
    const out = await lib(await readAll(f), { ...LIMITS, page }).rotate().resize(4000, 4000, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return await putCache(ref, `page${page}`, f.encrypted, out);
  } catch {
    throw new HttpError(422, 'This image is damaged and cannot be shown');
  }
}

// ── LibreOffice and ffmpeg: one at a time, in the background ──
interface Job {
  state: 'processing' | 'failed';
  error?: string;
  at: number;
}
const jobs = new Map<string, Job>();
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;
const MAX_WAITING = 20;
const REMEMBER_FAILURE = 10 * 60_000;

export type ConversionState = { status: 'ready' } | { status: 'processing' } | { status: 'failed'; message: string };

/** Starts the conversion or reports how far it is. The caller asks again until it is ready. */
export async function convert(ref: string, f: DiskFile, type: DetectedType, to: Conversion): Promise<ConversionState> {
  if (await cached(ref, to, f.encrypted)) return { status: 'ready' };
  const id = `${ref}|${to}`;
  const job = jobs.get(id);
  if (job?.state === 'processing') return { status: 'processing' };
  if (job && Date.now() - job.at < REMEMBER_FAILURE) return { status: 'failed', message: job.error! };
  if (waiting >= MAX_WAITING) return { status: 'failed', message: 'The server is busy preparing other previews. Try again in a minute.' };
  jobs.set(id, { state: 'processing', at: Date.now() });
  waiting++;
  queue = queue.then(async () => {
    try {
      await (to === 'pdf' ? officeToPdf(ref, f, type.ext) : toPlayable(ref, f, type));
      jobs.delete(id);
    } catch (e) {
      logger.warn({ err: e, ref, to }, 'preview conversion failed');
      jobs.set(id, { state: 'failed', at: Date.now(), error: e instanceof HttpError ? e.message : 'This file could not be converted. It may be damaged or password-protected.' });
      setTimeout(() => jobs.delete(id), REMEMBER_FAILURE).unref();
    } finally {
      waiting--;
    }
  });
  return { status: 'processing' };
}

/** Test hook: resolves when all queued conversions are done. */
export const conversionsIdle = () => queue;

const run = (bin: string, args: string[], timeout: number, cwd: string) =>
  new Promise<void>((resolve, reject) => {
    // Converters get no secrets: only what they need to start.
    const { PATH, SystemRoot, TEMP, TMP, LANG } = process.env;
    execFile(bin, args, { cwd, timeout, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { PATH, SystemRoot, TEMP, TMP, LANG, HOME: cwd } }, (e, _out, err) =>
      e ? reject(new Error(`${path.basename(bin)}: ${e.killed ? 'timed out' : String(err || e.message).slice(-600)}`)) : resolve(),
    );
  });

/** No macros, and no fetching of pictures or data that a document links to. */
const OFFICE_PROFILE = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop></item>
</oor:items>`;

async function officeToPdf(ref: string, f: DiskFile, ext: string) {
  await withPlainFile(f, ext, async (input, work) => {
    // Building a profile takes LibreOffice longer than the conversion, so this process keeps one (jobs run one
    // at a time). An encrypted file gets a throwaway one, so that nothing of it stays on the disk.
    const profile = f.encrypted ? path.join(work, 'profile') : path.join(path.dirname(work), `office-${process.pid}`);
    await fsp.mkdir(path.join(profile, 'user'), { recursive: true });
    await fsp.utimes(profile, new Date(), new Date()); // in use: the cleanup keeps it
    await fsp.writeFile(path.join(profile, 'user', 'registrymodifications.xcu'), OFFICE_PROFILE);
    try {
      await run(converters().office!, [`-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--convert-to', 'pdf', '--outdir', work, input], 120_000, work);
    } catch (e) {
      await fsp.rm(profile, { recursive: true, force: true }).catch(() => undefined); // it may be damaged or locked
      throw e;
    }
    const out = path.join(work, 'input.pdf');
    if (!fs.existsSync(out)) throw new Error('LibreOffice produced no PDF');
    await putCache(ref, 'pdf', f.encrypted, { file: out });
  });
}

const MEDIA_KINDS = new Set(['mp4', 'ebml', 'avi', 'asf', 'ogg', 'mp3', 'wav', 'flac', 'aac']);

async function toPlayable(ref: string, f: DiskFile, type: DetectedType) {
  // Playlists disguised as media could make ffmpeg read other files, so only real containers get in.
  if (!MEDIA_KINDS.has(sniff(await readHead(f)) ?? '')) throw new HttpError(422, 'This recording is damaged or not a media file');
  await withPlainFile(f, type.ext, async (input, work) => {
    const audio = type.category === 'audio';
    const out = path.join(work, audio ? 'out.m4a' : 'out.mp4');
    const common = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,matroska,webm,avi,asf,ogg,mp3,wav,flac,aac', '-i', input];
    const sound = ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'];
    const picture = ['-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-vf', "scale='min(1280,iw)':-2:force_divisible_by=2"];
    await run(converters().ffmpeg!, [...common, ...(audio ? ['-map', '0:a:0', '-vn'] : picture), ...sound, '-threads', '2', '-movflags', '+faststart', '-y', out], 15 * 60_000, work);
    await putCache(ref, 'media', f.encrypted, { file: out });
  });
}
