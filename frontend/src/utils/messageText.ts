/** Messages without words are stored as a marker ("[image]", "[sticker message]", "[video: a.mp4]"): this is what people read instead. */
const LABEL: Record<string, string> = {
  image: '📷 Photo',
  video: '🎥 Video',
  audio: '🎤 Voice note',
  voice: '🎤 Voice note',
  document: '📄 Document',
  file: '📄 File',
  sticker: '🖼️ Sticker',
  gif: '🎥 GIF',
  media: '📎 Photo, video or file',
  media_placeholder: '📎 Photo, video or file',
  attachment: '📎 Attachment',
  location: '📍 Location',
  contacts: '👤 Contact card',
  order: '🛒 Order',
  reaction: '🙂 Reaction',
  edit: '✏️ Edited a message',
  revoke: '🚫 Deleted a message',
  share: '🔗 Shared post',
  fallback: '🔗 Shared link',
  reel: '🎥 Reel',
  ig_reel: '🎥 Reel',
  story_mention: '📷 Mentioned you in a story',
  template: '💬 Template message',
  interactive: '💬 Reply to a button or form',
  unsupported: '⚠️ Message type not supported by WhatsApp for CRMs',
  unknown: '⚠️ Message type not supported by WhatsApp for CRMs',
};
const FILES = new Set(['image', 'video', 'audio', 'voice', 'document', 'file', 'sticker', 'gif', 'media', 'media_placeholder', 'attachment']);
const ONE = /\[(\w+)( message)?(?::\s*([^\]]*))?\]/g;
const ALL = /^(\s*\[\w+(?: message)?(?::\s*[^\]]*)?\]\s*)+$/;

/** null when the text is something a person wrote. `file`: it stands for a file. */
export function markerLabel(body?: string | null): { label: string; file: boolean } | null {
  if (!body || !ALL.test(body)) return null;
  const parts = [...body.matchAll(ONE)];
  // "[anything]" typed by a customer is left alone
  if (!parts.every((p) => LABEL[p[1]] || p[2])) return null;
  const label = [...new Set(parts.map((p) => (p[3] ? `${(LABEL[p[1]] ?? '📎').split(' ')[0]} ${p[3]}` : (LABEL[p[1]] ?? `💬 ${p[1].replace(/_/g, ' ')} message`))))].join(', ');
  return { label, file: parts.every((p) => FILES.has(p[1])) };
}

export const messageText = (body?: string | null) => markerLabel(body)?.label ?? body ?? '';
