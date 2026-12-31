/** Text in whatever encoding: UTF-8 and UTF-16 with a mark, UTF-8 without, else Windows Western. */
export function decodeText(buf: ArrayBuffer, partial = false): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try {
    // stream: a character cut off at the end of a partial read is no error
    return new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: partial });
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}
