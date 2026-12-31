/** Reading stored files (with ranges, encrypted or not) and the private cache of previews made from them. */
import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { Readable } from 'stream';
import { env } from '../../config/env';
import { decryptBuffer, encryptBuffer } from '../../lib/crypto';
import { HttpError, notFound } from '../../lib/http';
import { logger } from '../../lib/logger';
import { HEAD_BYTES } from './types';

export interface DiskFile {
  path: string;
  size: number; // of the readable content
  encrypted: boolean;
}

const GCM_OVERHEAD = 28; // iv + tag, see lib/crypto
const root = () => path.resolve(env.UPLOAD_DIR);
const cacheDir = () => path.join(root(), 'preview-cache');

/** A stored path, refused when it points outside the upload folder. */
export function storagePath(relative: string): string {
  const full = path.resolve(root(), relative);
  if (!full.startsWith(root() + path.sep)) throw notFound('File');
  return full;
}

export async function openDisk(full: string, encrypted: boolean): Promise<DiskFile> {
  const st = await fsp.stat(full).catch(() => null);
  if (!st?.isFile()) throw new HttpError(404, 'This file is missing on the server. It may have been deleted.');
  return { path: full, size: encrypted ? Math.max(0, st.size - GCM_OVERHEAD) : st.size, encrypted };
}

export async function readAll(f: DiskFile): Promise<Buffer> {
  const buf = await fsp.readFile(f.path);
  return f.encrypted ? decryptBuffer(buf) : buf;
}

export async function readHead(f: DiskFile): Promise<Buffer> {
  if (f.encrypted) return (await readAll(f)).subarray(0, HEAD_BYTES);
  return headOf(f.path);
}
export async function headOf(file: string): Promise<Buffer> {
  const h = await fsp.open(file, 'r');
  try {
    const { buffer, bytesRead } = await h.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await h.close();
  }
}

/** Plain files are streamed; encrypted ones must be decrypted whole before a part can be sent. */
export async function streamRange(f: DiskFile, start: number, end: number): Promise<Readable> {
  if (!f.encrypted) return fs.createReadStream(f.path, { start, end });
  return Readable.from([(await readAll(f)).subarray(start, end + 1)]);
}

/** Runs `fn` with a readable path: the file itself, or a decrypted copy that is removed afterwards. */
export async function withPlainFile<T>(f: DiskFile, ext: string, fn: (file: string, workDir: string) => Promise<T>): Promise<T> {
  const work = path.join(cacheDir(), 'tmp', crypto.randomUUID());
  await fsp.mkdir(work, { recursive: true });
  try {
    // A plain name with the detected extension: converters must not see (or trust) the user's file name.
    const input = path.join(work, `input.${ext || 'bin'}`);
    if (f.encrypted) await fsp.writeFile(input, await readAll(f), { mode: 0o600 });
    else await fsp.link(f.path, input).catch(() => fsp.copyFile(f.path, input));
    return await fn(input, work);
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch((e) => logger.warn({ err: e }, 'preview work folder not removed'));
  }
}

// ── Cache of downloaded and converted files ──
const stem = (ref: string) => crypto.createHash('sha256').update(ref).digest('hex');
const cachePath = (ref: string, variant: string, encrypted: boolean) => path.join(cacheDir(), `${stem(ref)}-${variant}${encrypted ? '.enc' : ''}`);

export async function cached(ref: string, variant: string, encrypted: boolean): Promise<DiskFile | null> {
  const p = cachePath(ref, variant, encrypted);
  const st = await fsp.stat(p).catch(() => null);
  if (!st) return null;
  const now = new Date();
  await fsp.utimes(p, now, now).catch(() => undefined); // used recently: the cleanup keeps it
  return openDisk(p, encrypted);
}

/** Stores a result; a preview of an encrypted file is encrypted too. */
export async function putCache(ref: string, variant: string, encrypted: boolean, data: Buffer | { file: string }): Promise<DiskFile> {
  const p = cachePath(ref, variant, encrypted);
  await fsp.mkdir(cacheDir(), { recursive: true });
  const part = `${p}.${crypto.randomUUID()}.part`;
  if (encrypted) await fsp.writeFile(part, encryptBuffer(Buffer.isBuffer(data) ? data : await fsp.readFile(data.file)), { mode: 0o600 });
  else if (Buffer.isBuffer(data)) await fsp.writeFile(part, data, { mode: 0o600 });
  else await fsp.copyFile(data.file, part);
  await fsp.rename(part, p);
  return openDisk(p, encrypted);
}

export async function dropCache(ref: string) {
  const names = await fsp.readdir(cacheDir()).catch(() => [] as string[]);
  await Promise.all(names.filter((n) => n.startsWith(stem(ref))).map((n) => fsp.rm(path.join(cacheDir(), n), { force: true })));
}

/** Previews nobody opened for a week, and leftovers of interrupted uploads and conversions. */
export async function cleanPreviewCache(maxAgeMs = 7 * 86_400_000) {
  const sweep = async (dir: string, age: number) => {
    for (const n of await fsp.readdir(dir).catch(() => [] as string[])) {
      const p = path.join(dir, n);
      if (p === path.join(cacheDir(), 'tmp')) continue;
      const st = await fsp.stat(p).catch(() => null);
      if (st && Date.now() - st.mtimeMs > age) await fsp.rm(p, { recursive: true, force: true }).catch(() => undefined);
    }
  };
  await sweep(cacheDir(), maxAgeMs);
  await sweep(path.join(cacheDir(), 'tmp'), 3_600_000);
  await sweep(path.join(root(), 'incoming'), 3_600_000);
}
