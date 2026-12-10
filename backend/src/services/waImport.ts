/**
 * Reads a WhatsApp "Export chat" file (the .txt, or the .zip WhatsApp makes when media is
 * included) so old phone chats can be added to a customer's chat in the CRM.
 *
 * Handles the Android ("10/12/26, 3:45 pm - Name: text") and iPhone
 * ("[10/12/26, 3:45:12 PM] Name: text") layouts, 12/24-hour clocks, day-first or
 * month-first dates, multi-line messages, and the invisible marks WhatsApp adds.
 * The encrypted Google Drive / iCloud backup cannot be read by anyone but WhatsApp.
 */
import { unzipSync, strFromU8 } from 'fflate';

export interface ParsedLine {
  at: Date;
  sender: string;
  text: string;
}

export interface ParsedChat {
  messages: ParsedLine[];
  senders: { name: string; count: number }[];
  from: Date | null;
  to: Date | null;
}

const INVISIBLE = /[‎‏‪-‮﻿]/g;
const SPACES = /[  ]/g;
const DATE = String.raw`(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([ap]\.?\s?m\.?)?`;
const IOS = new RegExp(String.raw`^\[${DATE}\]\s+(.*)$`, 'i');
const ANDROID = new RegExp(String.raw`^${DATE}\s+[-–]\s+(.*)$`, 'i');

interface Raw {
  p: [number, number, number];
  y4first: boolean;
  h: number;
  mi: number;
  s: number;
  ampm: string | undefined;
  rest: string;
}

function head(line: string): Raw | null {
  const m = IOS.exec(line) ?? ANDROID.exec(line);
  if (!m) return null;
  return {
    p: [Number(m[1]), Number(m[2]), Number(m[3])],
    y4first: m[1].length === 4,
    h: Number(m[4]),
    mi: Number(m[5]),
    s: Number(m[6] ?? 0),
    ampm: m[7]?.toLowerCase().replace(/[.\s]/g, ''),
    rest: m[8],
  };
}

function mediaText(t: string): string {
  const s = t.trim();
  if (/^<?(media|image|video|audio|sticker|gif|document|contact card|video note)\s+omitted>?$/i.test(s)) return '[media]';
  const attached = s.match(/<attached:\s*(.+?)>/i) ?? s.match(/^(\S+\.\w{2,5})\s+\(file attached\)/i);
  if (attached) return `[attachment: ${attached[1]}]${s.replace(attached[0], '').trim() ? ` ${s.replace(attached[0], '').trim()}` : ''}`;
  return t;
}

/**
 * @param tzOffsetMinutes the phone's time zone (export times have no zone); India = 330.
 */
export function parseWhatsAppExport(input: string, tzOffsetMinutes = 330): ParsedChat {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const entries: { raw: Raw; sender: string | null; text: string }[] = [];
  for (const original of lines) {
    const line = original.replace(INVISIBLE, '').replace(SPACES, ' ');
    const h = head(line);
    if (h) {
      const colon = h.rest.indexOf(': ');
      // "Name: text" is a message; anything else ("Messages are end-to-end encrypted", "X added Y") is a system line
      const sender = colon > 0 && colon < 80 ? h.rest.slice(0, colon).trim() : null;
      entries.push({ raw: h, sender, text: sender ? h.rest.slice(colon + 2) : h.rest });
    } else if (entries.length) {
      entries[entries.length - 1].text += `\n${line}`;
    }
  }

  // day-first unless a date proves month-first (Indian phones are day-first)
  const dmy = entries.some((e) => !e.raw.y4first && e.raw.p[0] > 12) || !entries.some((e) => !e.raw.y4first && e.raw.p[1] > 12);

  const messages: ParsedLine[] = [];
  for (const e of entries) {
    if (!e.sender) continue;
    const [a, b, c] = e.raw.p;
    let y: number, mo: number, d: number;
    if (e.raw.y4first) [y, mo, d] = [a, b, c];
    else [d, mo, y] = dmy ? [a, b, c] : [b, a, c];
    if (y < 100) y += 2000;
    let h = e.raw.h;
    if (e.raw.ampm?.startsWith('p') && h < 12) h += 12;
    if (e.raw.ampm?.startsWith('a') && h === 12) h = 0;
    const at = new Date(Date.UTC(y, mo - 1, d, h, e.raw.mi, e.raw.s) - tzOffsetMinutes * 60_000);
    if (Number.isNaN(at.getTime())) continue;
    const text = mediaText(e.text.trim());
    if (!text) continue;
    messages.push({ at, sender: e.sender, text: text.slice(0, 4000) });
  }

  const counts = new Map<string, number>();
  for (const m of messages) counts.set(m.sender, (counts.get(m.sender) ?? 0) + 1);
  return {
    messages,
    senders: [...counts.entries()].map(([name, count]) => ({ name, count })).sort((x, y) => y.count - x.count),
    from: messages[0]?.at ?? null,
    to: messages[messages.length - 1]?.at ?? null,
  };
}

/** The chat text from an uploaded export: the .txt itself, or the .txt inside WhatsApp's .zip. */
export function exportText(buffer: Buffer, filename: string): string {
  const isZip = /\.zip$/i.test(filename) || (buffer[0] === 0x50 && buffer[1] === 0x4b);
  if (!isZip) return buffer.toString('utf8');
  const files = unzipSync(new Uint8Array(buffer), { filter: (f) => /\.txt$/i.test(f.name) });
  const name = Object.keys(files).sort((x, y) => Number(/_chat\.txt$/i.test(y)) - Number(/_chat\.txt$/i.test(x)))[0];
  if (!name) throw new Error('No chat .txt file found inside the zip');
  return strFromU8(files[name]);
}

/** "WhatsApp Chat with Rahul Sharma.txt" → "Rahul Sharma" (the person the chat was with). */
export function partnerFromFilename(filename: string): string | null {
  const m = filename.replace(/\.(txt|zip)$/i, '').match(/WhatsApp Chat (?:with|-)\s*(.+)$/i);
  return m?.[1]?.trim() || null;
}

/** A sender shown as a phone number ("+91 98765 43210") rather than a saved name. */
export const phoneLike = (s: string) => /^\+?[\d\s\-()]{8,20}$/.test(s.trim());
