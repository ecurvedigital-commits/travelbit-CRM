/**
 * Signed, expiring links to private files. <img>, <video> and PDF.js cannot send the access
 * token, so the link itself carries the proof: which user, which file, what for, until when.
 * It is no session: the content route loads the user and checks access to the record every time.
 */
import crypto from 'crypto';
import { env } from '../../config/env';
import { HttpError } from '../../lib/http';
import { safeEqual } from '../../lib/crypto';

export type LinkUse = 'view' | 'download' | 'thumb' | 'image' | 'pdf' | 'media' | 'entry';
export interface FileLink {
  u: string; // user id
  r: string; // file reference
  v: LinkUse;
  e: number; // expiry, seconds
  p?: string; // path inside an archive
}

export const LINK_TTL = 60 * 60;

// A key of its own: a file link can never pass as an access token, nor the other way round.
const key = (purpose: string) => crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update(purpose).digest();
const mac = (purpose: string, data: string) => crypto.createHmac('sha256', key(purpose)).update(data).digest('base64url');

export function signLink(l: Omit<FileLink, 'e'>, ttl = LINK_TTL): string {
  const data = Buffer.from(JSON.stringify({ ...l, e: Math.floor(Date.now() / 1000) + ttl })).toString('base64url');
  return `/api/files/c/${data}.${mac('file-link', data)}`;
}

export function readLink(token: string): FileLink {
  const [data, sig] = token.split('.');
  if (!data || !sig || !safeEqual(sig, mac('file-link', data))) throw new HttpError(403, 'This file link is not valid');
  const l = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as FileLink;
  if (l.e < Date.now() / 1000) throw new HttpError(410, 'This file link has expired. Open the file again.', undefined, 'LINK_EXPIRED');
  return l;
}

/** Query string that lets Meta's servers fetch one chat file for a day (Messenger / Instagram need a URL). */
export function signChatMedia(file: string, ttl = 86_400): string {
  const e = Math.floor(Date.now() / 1000) + ttl;
  return `?e=${e}&s=${mac('chat-media', `${file}:${e}`)}`;
}
export function chatMediaAllowed(file: string, e: unknown, s: unknown): boolean {
  return typeof e === 'string' && typeof s === 'string' && Number(e) > Date.now() / 1000 && safeEqual(s, mac('chat-media', `${file}:${e}`));
}
