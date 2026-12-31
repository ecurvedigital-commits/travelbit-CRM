/** Files exchanged with customers: stored once under UPLOAD_DIR/chat-media, linked from messages and follow-ups. */
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { env } from '../config/env';
import { badRequest } from '../lib/http';
import type { ChatAttachment } from './messaging.service';
import { signChatMedia } from './files/links';
import { assertClean } from './files/scan';
import { detectType, HEAD_BYTES, sniff } from './files/types';

export interface StoredFile {
  name: string;
  url: string; // /api/public/chat-media/<random name>; served only with a signature (see chatMediaPublicUrl)
  mimeType: string;
  size: number;
}

const PREFIX = '/api/public/chat-media/';
const dir = () => path.resolve(env.UPLOAD_DIR, 'chat-media');

export async function storeChatFile(file: { originalname: string; mimetype: string; buffer: Buffer }): Promise<StoredFile> {
  const name = file.originalname || 'file';
  const head = file.buffer.subarray(0, HEAD_BYTES);
  if (!head.length) throw badRequest(`"${name}" is empty`);
  if (sniff(head) === 'exe') throw badRequest('Executable files are not allowed');
  await assertClean(file.buffer, name);
  const ext = path.extname(name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  const saved = `${crypto.randomUUID()}${ext}`;
  await fs.mkdir(dir(), { recursive: true });
  await fs.writeFile(path.join(dir(), saved), file.buffer);
  // The browser's MIME type is a claim; an unknown format keeps it.
  const type = detectType(name, file.mimetype, head);
  return { name, url: PREFIX + saved, mimeType: type.category === 'other' ? file.mimetype || type.mime : type.mime, size: file.buffer.length };
}

/** A link Meta's servers can fetch for a day. Messenger and Instagram accept files only as a URL. */
export const chatMediaPublicUrl = (url: string) => `${env.APP_URL.replace(/\/$/, '')}${url}${signChatMedia(path.basename(url))}`;

export async function loadChatFile(f: StoredFile): Promise<ChatAttachment> {
  const buffer = await fs.readFile(path.join(dir(), path.basename(f.url)));
  return { buffer, filename: f.name, mimeType: f.mimeType, localUrl: f.url, publicUrl: chatMediaPublicUrl(f.url) };
}

export const storedFiles = (v: unknown): StoredFile[] => (Array.isArray(v) ? (v as StoredFile[]).filter((f) => typeof f?.url === 'string' && f.url.startsWith(PREFIX)) : []);
