/**
 * Turns every kind of WhatsApp message (text, media, sticker, location, contact card, order,
 * reaction, edit, delete…) into what the chat shows, and keeps WhatsApp's files, which Meta
 * deletes after a while.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { fetchWhatsAppMedia } from '../integrations/whatsapp';
import { storeChatFile } from './chatFiles';
import { detectType } from './files/types';

interface WaMedia {
  id?: string;
  mime_type?: string;
  caption?: string;
  filename?: string;
}
export interface WaBody {
  type: string;
  text?: { body: string };
  button?: { text: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string }; nfm_reply?: { response_json?: string; body?: string } };
  image?: WaMedia;
  video?: WaMedia;
  audio?: WaMedia;
  document?: WaMedia;
  sticker?: WaMedia;
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
  contacts?: { name?: { formatted_name?: string; first_name?: string }; phones?: { phone?: string; wa_id?: string }[]; emails?: { email?: string }[] }[];
  reaction?: { message_id?: string; emoji?: string };
  order?: { text?: string; product_items?: { product_retailer_id?: string; quantity?: number | string; item_price?: number | string; currency?: string }[] };
  system?: { body?: string };
  edit?: { original_message_id?: string; message?: WaBody };
  revoke?: { original_message_id?: string };
}
export interface WaMessage extends WaBody {
  id: string;
  from: string;
  to?: string;
  timestamp?: string;
}

interface Att {
  type: string;
  url: string;
  name?: string;
  mimeType?: string;
}
export interface WaContent {
  /** What is stored. Messages without words keep a "[image message]" style marker, which the chat shows as a label. */
  body: string;
  /** What lead detection and automations read: a marker for anything the customer did not type. */
  trigger: string;
  /** One line for notifications. */
  preview: string;
  mediaUrl?: string;
  attachments?: Att[];
  /** The message this one edits or deletes. */
  changeOf?: string;
}

const PREVIEW: Record<string, string> = { image: '📷 Photo', video: '🎥 Video', audio: '🎤 Voice note', document: '📄 Document', sticker: '🖼️ Sticker', location: '📍 Location', contacts: '👤 Contact', order: '🛒 Order', edit: '✏️ Edited a message', revoke: '🚫 Deleted a message', reaction: 'Reaction' };
const lines = (...v: (string | undefined | null | false)[]) => v.filter(Boolean).join('\n');

/** Answers of a WhatsApp Flow form: {"travel_date":"…"} becomes "Travel date: …". */
function formAnswers(json?: string): string {
  try {
    return Object.entries(JSON.parse(json || '{}') as Record<string, unknown>)
      .filter(([k, v]) => k !== 'flow_token' && v !== null && v !== '')
      .map(([k, v]) => `${k.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase())}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
      .join('\n');
  } catch {
    return '';
  }
}

export function waContent(m: WaBody, line: string | null): WaContent {
  if (m.type === 'edit') {
    const inner = m.edit?.message;
    const c = inner?.type && inner.type !== 'edit' ? waContent(inner, line) : null;
    return { ...(c ?? { body: '[edit message]', trigger: '[edit message]', preview: PREVIEW.edit }), changeOf: m.edit?.original_message_id };
  }
  const marker = m.type === 'media_placeholder' ? '[media]' : `[${m.type} message]`;
  if (m.type === 'revoke') return { body: marker, trigger: marker, preview: PREVIEW.revoke, changeOf: m.revoke?.original_message_id };

  const media = m.image ?? m.video ?? m.audio ?? m.document ?? m.sticker;
  const typed = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? media?.caption;
  let shown: string | undefined;
  let attachments: Att[] | undefined;
  let mediaUrl: string | undefined;
  if (media?.id) {
    mediaUrl = `/api/inbox/wa-media/${encodeURIComponent(media.id)}${line ? `?line=${encodeURIComponent(line)}` : ''}`;
    attachments = [{ type: m.type === 'document' ? 'file' : m.type, url: mediaUrl, name: media.filename, mimeType: media.mime_type }];
  } else if (m.location) {
    const { latitude, longitude, name, address } = m.location;
    shown = lines(`📍 ${name || 'Location'}`, address);
    if (Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude))) attachments = [{ type: 'location', url: `https://www.google.com/maps?q=${Number(latitude)},${Number(longitude)}`, name: 'Open in Google Maps' }];
  } else if (m.contacts?.length) {
    shown = m.contacts.map((c) => lines(`👤 ${c.name?.formatted_name || c.name?.first_name || 'Contact'}`, ...(c.phones ?? []).map((p) => p.phone || (p.wa_id && `+${p.wa_id}`)), ...(c.emails ?? []).map((e) => e.email))).join('\n\n');
  } else if (m.type === 'reaction' && m.reaction) {
    shown = m.reaction.emoji ? `Reacted ${m.reaction.emoji}` : 'Removed a reaction';
  } else if (m.order) {
    shown = lines('🛒 Order', ...(m.order.product_items ?? []).map((i) => `${i.quantity ?? 1} × ${i.product_retailer_id ?? 'item'}${i.item_price ? ` – ${i.currency ?? ''} ${i.item_price}` : ''}`), m.order.text);
  } else if (m.interactive?.nfm_reply) {
    shown = formAnswers(m.interactive.nfm_reply.response_json) || m.interactive.nfm_reply.body;
  } else if (m.system?.body) shown = m.system.body;

  const body = typed || shown || marker;
  return { body, trigger: typed || marker, preview: typed || (shown ?? PREVIEW[m.type] ?? 'New message').replace(/\n+/g, ' · '), mediaUrl, attachments };
}

export const waMeta = (c: WaContent) => ({ ...(c.attachments ? { attachments: c.attachments } : {}), ...(c.changeOf ? { changeOf: c.changeOf } : {}) });

type Target = { id: string; body: string; mediaUrl: string | null; meta: Prisma.JsonValue };
const targetFields = { id: true, body: true, mediaUrl: true, meta: true } as const;

async function change(t: Target, type: string, c: WaContent, at: Date) {
  const meta = (t.meta ?? {}) as Record<string, unknown>;
  if (type === 'revoke') {
    // The team keeps what was agreed; the chat marks it as deleted.
    await prisma.message.update({ where: { id: t.id }, data: { meta: { ...meta, deleted: true } as never } });
    return;
  }
  if (typeof meta.editedAt === 'string' && meta.editedAt >= at.toISOString()) return; // a newer edit is already shown
  const known = c.body !== '[edit message]';
  const addFile = !!c.attachments && !Array.isArray(meta.attachments);
  await prisma.message.update({
    where: { id: t.id },
    data: {
      ...(known ? { body: c.body } : {}),
      ...(addFile ? { mediaUrl: c.mediaUrl } : {}),
      meta: { ...meta, ...(addFile ? { attachments: c.attachments } : {}), editedAt: at.toISOString(), ...(known && c.body !== t.body ? { bodyBefore: meta.bodyBefore ?? t.body } : {}) } as never,
    },
  });
}

/** Applies an edit or delete to the message it is about. False when that message is not in the CRM (yet). */
export async function applyChange(m: WaMessage, c: WaContent, direction: 'INBOUND' | 'OUTBOUND', at: Date): Promise<boolean> {
  if (!c.changeOf) return false;
  // Same side only: nobody may change what the other one wrote.
  const t = await prisma.message.findFirst({ where: { externalId: c.changeOf, channel: 'WHATSAPP', direction }, select: targetFields });
  if (!t) return false;
  await change(t, m.type, c, at);
  return true;
}

/** History arrives in any order: edits stored as rows of their own are folded into their message once both are here. */
export async function settleChanges(conversationId: string) {
  const rows = await prisma.message.findMany({
    where: { conversationId, channel: 'WHATSAPP', OR: ['edit', 'revoke'].map((type) => ({ meta: { path: ['type'], equals: type } })) },
    orderBy: { createdAt: 'asc' },
    select: { ...targetFields, direction: true, createdAt: true },
  });
  for (const r of rows) {
    const meta = r.meta as unknown as { type: string; changeOf?: string; attachments?: Att[] };
    if (!meta.changeOf) continue;
    const t = await prisma.message.findFirst({ where: { externalId: meta.changeOf, conversationId, direction: r.direction }, select: targetFields });
    if (!t) continue;
    await change(t, meta.type, { body: r.body, trigger: r.body, preview: r.body, mediaUrl: r.mediaUrl ?? undefined, attachments: meta.attachments }, r.createdAt);
    await prisma.message.delete({ where: { id: r.id } });
  }
}

/** Puts the photo, video or file Meta sends later in place of the history's "[media]". False when there is no such message. */
export async function fillMedia(m: WaMessage, line: string | null): Promise<boolean> {
  const t = await prisma.message.findUnique({ where: { externalId: m.id }, select: targetFields });
  if (!t) return false;
  const meta = (t.meta ?? {}) as Record<string, unknown>;
  if (Array.isArray(meta.attachments)) return true;
  const c = waContent(m, line);
  // An edit that came first already holds the newer caption.
  await prisma.message.update({ where: { id: t.id }, data: { ...(meta.editedAt ? {} : { body: c.body }), mediaUrl: c.mediaUrl, meta: { ...meta, type: m.type, ...waMeta(c) } as never } });
  return true;
}

/**
 * Messages stored before the CRM could read their type ("[media]", "[edit message]", "[sticker message]"…):
 * Meta's original deliveries are still in the webhook log, so the real content is read from there. Each is tried once.
 */
export async function repairWhatsAppMessages(): Promise<number> {
  const rows = await prisma.$queryRaw<{ id: string; externalId: string; conversationId: string }[]>`
    SELECT id, "externalId", "conversationId" FROM "Message"
    WHERE channel = 'WHATSAPP' AND "externalId" IS NOT NULL AND (body = '[media]' OR body LIKE '[% message]')
      AND NOT (COALESCE(meta, '{}'::jsonb) ?| ARRAY['attachments', 'repairTried', 'imported', 'changeOf']) LIMIT 5000`;
  if (!rows.length) return 0;
  const found = new Map<string, { m: WaMessage; line: string | null }>();
  const wanted = new Map(rows.map((r) => [r.externalId, r]));
  const keep = (m: WaMessage | undefined, line?: string | null) => {
    if (!m?.id || !wanted.has(m.id)) return;
    if (m.type === 'media_placeholder' || (found.has(m.id) && !(m.image ?? m.video ?? m.audio ?? m.document ?? m.sticker)?.id)) return;
    found.set(m.id, { m, line: line ?? null });
  };
  const ids = [...wanted.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    const evs = await prisma.webhookEvent.findMany({ where: { provider: 'whatsapp', signatureValid: true, eventId: { in: ids.slice(i, i + 500).flatMap((x) => [`msg:${x}`, `echo:${x}`, `media:${x}`]) } }, select: { payload: true } });
    for (const e of evs) keep((e.payload as { message?: WaMessage }).message, (e.payload as { line?: string }).line);
  }
  // Shared history is logged one chat part per row, and those are large: read a few at a time.
  for (let after = ''; ; ) {
    const evs = await prisma.webhookEvent.findMany({ where: { provider: 'whatsapp', type: 'history', signatureValid: true, id: { gt: after } }, orderBy: { id: 'asc' }, take: 20, select: { id: true, payload: true } });
    if (!evs.length) break;
    after = evs[evs.length - 1].id;
    for (const e of evs) {
      const p = e.payload as { line?: string; thread?: { messages?: WaMessage[] } };
      for (const m of p.thread?.messages ?? []) keep(m, p.line);
    }
  }
  let fixed = 0;
  const changed = new Set<string>();
  for (const r of rows) {
    const hit = found.get(r.externalId);
    const c = hit && waContent(hit.m, hit.line);
    const extra = JSON.stringify({ repairTried: true, ...(hit && c ? { type: hit.m.type, ...waMeta(c) } : {}) });
    await prisma.$executeRaw`UPDATE "Message" SET body = COALESCE(${c?.body ?? null}, body), "mediaUrl" = COALESCE(${c?.mediaUrl ?? null}, "mediaUrl"), meta = COALESCE(meta, '{}'::jsonb) || ${extra}::jsonb WHERE id = ${r.id}`;
    if (c && (c.attachments || c.changeOf || !/^\[.* message\]$/.test(c.body))) fixed++;
    if (c?.changeOf) changed.add(r.conversationId);
  }
  for (const id of changed) await settleChanges(id);
  logger.info({ checked: rows.length, fixed }, 'old WhatsApp messages repaired');
  return fixed;
}

const MAX_TRIES = 3;
/** Copies WhatsApp files into the CRM's private storage: Meta's own copy stops working after some days. */
export async function keepWhatsAppMedia(limit = 20): Promise<number> {
  const rows = await prisma.$queryRaw<{ id: string; meta: { type?: string; attachments: Att[] }; mediaUrl: string; account: string | null }[]>`
    SELECT m.id, m.meta, m."mediaUrl", c.account FROM "Message" m JOIN "Conversation" c ON c.id = m."conversationId"
    WHERE m."mediaUrl" LIKE '/api/inbox/wa-media/%' AND jsonb_typeof(m.meta->'attachments') = 'array'
      AND COALESCE((m.meta->>'mediaTries')::int, 0) < ${MAX_TRIES}
    ORDER BY COALESCE((m.meta->>'mediaTries')::int, 0), m."createdAt" DESC LIMIT ${limit}`;
  let kept = 0;
  for (const r of rows) {
    const [id, query] = r.mediaUrl.slice('/api/inbox/wa-media/'.length).split('?');
    const att = r.meta.attachments[0];
    try {
      const file = await fetchWhatsAppMedia(decodeURIComponent(id), new URLSearchParams(query).get('line') ?? r.account);
      const mime = att.mimeType || file.mimeType;
      const ext = detectType('', mime).ext;
      const saved = await storeChatFile({ originalname: att.name || `${r.meta.type ?? 'file'}${ext ? `.${ext}` : ''}`, mimetype: mime, buffer: file.buffer });
      const attachments = JSON.stringify({ attachments: [{ ...att, url: saved.url, mimeType: saved.mimeType }, ...r.meta.attachments.slice(1)] });
      await prisma.$executeRaw`UPDATE "Message" SET "mediaUrl" = ${saved.url}, meta = meta || ${attachments}::jsonb WHERE id = ${r.id}`;
      kept++;
    } catch (e) {
      if (/not connected/i.test((e as Error).message)) return kept; // not the file's fault: try again once connected
      logger.warn({ messageId: r.id, reason: (e as Error).message }, 'WhatsApp file could not be saved');
      await prisma.$executeRaw`UPDATE "Message" SET meta = meta || jsonb_build_object('mediaTries', COALESCE((meta->>'mediaTries')::int, 0) + 1) WHERE id = ${r.id}`;
    }
  }
  return kept;
}
