/** Files staff send to customers: stored once under UPLOAD_DIR/chat-media, linked from messages and follow-ups. */
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { env } from '../config/env';
import type { ChatAttachment } from './messaging.service';

export interface StoredFile {
  name: string;
  url: string; // /api/public/chat-media/<random name>
  mimeType: string;
  size: number;
}

const PREFIX = '/api/public/chat-media/';
const dir = () => path.resolve(env.UPLOAD_DIR, 'chat-media');

export async function storeChatFile(file: { originalname: string; mimetype: string; buffer: Buffer }): Promise<StoredFile> {
  const ext = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  const saved = `${crypto.randomUUID()}${ext}`;
  await fs.mkdir(dir(), { recursive: true });
  await fs.writeFile(path.join(dir(), saved), file.buffer);
  return { name: file.originalname || saved, url: PREFIX + saved, mimeType: file.mimetype || 'application/octet-stream', size: file.buffer.length };
}

export async function loadChatFile(f: StoredFile): Promise<ChatAttachment> {
  const buffer = await fs.readFile(path.join(dir(), path.basename(f.url)));
  return { buffer, filename: f.name, mimeType: f.mimeType, localUrl: f.url, publicUrl: `${env.APP_URL.replace(/\/$/, '')}${f.url}` };
}

export const storedFiles = (v: unknown): StoredFile[] => (Array.isArray(v) ? (v as StoredFile[]).filter((f) => typeof f?.url === 'string' && f.url.startsWith(PREFIX)) : []);
