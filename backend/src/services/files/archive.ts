/**
 * Looks into ZIP, RAR, 7z, TAR and GZ files with 7-Zip compiled to WebAssembly. It runs in a
 * worker with a time and size limit and an in-memory file system, so an archive can neither
 * write to the server's disk ("../../x") nor block or fill it (zip bombs).
 */
import path from 'path';
import { Worker } from 'worker_threads';
import { HttpError } from '../../lib/http';
import { readAll, type DiskFile } from './store';

export interface ArchiveEntry {
  path: string;
  size: number;
  packed: number | null;
  modified: string | null;
  folder: boolean;
  encrypted: boolean;
}
export interface ArchiveListing {
  entries: ArchiveEntry[];
  total: number;
  totalSize: number;
  encrypted: boolean;
}

const WORKER = path.resolve(__dirname, '../../../assets/archive-worker.cjs');
const MAX_ENTRIES = 5000;
export const MAX_ENTRY_BYTES = 100 * 1024 * 1024;
const MAX_ARCHIVE = 200 * 1024 * 1024;

type Answer = { ok: true; listing?: ArchiveListing; data?: Uint8Array } | { ok: false; code: 'PASSWORD' | 'DAMAGED' | 'TOO_BIG' | 'MISSING' };
const MESSAGES = {
  PASSWORD: 'This archive is password-protected. Download it and open it with the password.',
  DAMAGED: 'This archive is damaged and cannot be read',
  TOO_BIG: 'This file is too large to unpack here. Download the whole archive instead.',
  MISSING: 'This file is not in the archive',
};

let running = 0;
async function ask(f: DiskFile, task: { list: true } | { extract: string }): Promise<Extract<Answer, { ok: true }>> {
  if (f.size > MAX_ARCHIVE) throw new HttpError(413, 'This archive is too large to look into. Download it instead.');
  if (running >= 3) throw new HttpError(503, 'The server is busy. Try again in a moment.');
  running++;
  try {
    const data = await readAll(f);
    const answer = await new Promise<Answer>((resolve, reject) => {
      const w = new Worker(WORKER, { workerData: { data, ...task, maxEntries: MAX_ENTRIES, maxBytes: MAX_ENTRY_BYTES }, env: {}, resourceLimits: { maxOldGenerationSizeMb: 256 } });
      const timer = setTimeout(() => {
        void w.terminate();
        reject(new HttpError(422, 'Reading this archive took too long. Download it instead.'));
      }, 30_000);
      w.once('message', (m: Answer) => (clearTimeout(timer), resolve(m), void w.terminate()));
      w.once('error', () => (clearTimeout(timer), resolve({ ok: false, code: 'DAMAGED' })));
      w.once('exit', () => (clearTimeout(timer), resolve({ ok: false, code: 'DAMAGED' })));
    });
    if (!answer.ok) throw new HttpError(422, MESSAGES[answer.code], undefined, answer.code);
    return answer;
  } finally {
    running--;
  }
}

export const listArchive = async (f: DiskFile): Promise<ArchiveListing> => (await ask(f, { list: true })).listing!;
export const extractEntry = async (f: DiskFile, entry: string): Promise<Buffer> => Buffer.from((await ask(f, { extract: entry })).data!);
