import { describe, expect, it } from 'vitest';
import { assertUploadable, cleanName, contentDisposition, detectType, sniff, uniqueName, utf8Name } from '../../src/services/files/types';

const b = (s: string, pad = 64) => Buffer.concat([Buffer.from(s, 'latin1'), Buffer.alloc(pad)]);

describe('file types', () => {
  it('recognises a file by its first bytes, whatever its name says', () => {
    expect(sniff(b('%PDF-1.7'))).toBe('pdf');
    expect(sniff(b('\xFF\xD8\xFF\xE0'))).toBe('jpg');
    expect(sniff(b('RIFF\0\0\0\0WAVE'))).toBe('wav');
    expect(sniff(b('\0\0\0\x18ftypheic'))).toBe('heic');
    expect(sniff(b('\0\0\0\x18ftypisom'))).toBe('mp4');
    expect(detectType('photo.pdf', 'application/pdf', b('\x89PNG\r\n\x1a\n')).category).toBe('image');
    expect(detectType('voice', 'audio/ogg; codecs=opus').category).toBe('audio');
  });

  it('does not take ordinary text for a binary format', () => {
    expect(sniff(Buffer.from('BMW booking for 4 guests'))).toBeNull();
    expect(sniff(Buffer.from('MZ road trip'))).toBeNull();
    expect(detectType('utf16.txt', '', Buffer.from('\uFEFFनमस्ते', 'utf16le')).category).toBe('text');
  });

  it('refuses programs, empty, unknown and disguised files', () => {
    const no = (name: string, h: Buffer) => () => assertUploadable(name, h);
    expect(no('a.pdf', Buffer.alloc(0))).toThrow(/empty/);
    expect(no('a.pdf', b('MZ\x90'))).toThrow(/program/);
    expect(no('a.exe', Buffer.from('x'))).toThrow(/not supported/);
    expect(no('a', Buffer.from('x'))).toThrow(/no file extension/);
    expect(no('a.jpg', Buffer.from('<script>alert(1)</script>'))).toThrow(/does not match/);
    expect(no('a.txt', b('\x89PNG\r\n\x1a\n'))).toThrow(/does not match/);
    expect(no('a.svg', Buffer.from('<html></html>'))).toThrow(/valid .svg/);
    expect(assertUploadable('old.xls', Buffer.from('<table><tr><td>1')).category).toBe('sheet'); // HTML saved as .xls is common
  });

  it('keeps original names, without folders and tricks', () => {
    expect(utf8Name(Buffer.from('टिकट.pdf', 'utf8').toString('latin1'))).toBe('टिकट.pdf');
    expect(utf8Name('café.pdf')).toBe('café.pdf');
    expect(cleanName('..\\..\\etc/pass\u202Ewd.pdf')).toBe('passwd.pdf');
    expect(cleanName(`${'a'.repeat(300)}.docx`)).toHaveLength(200);
    expect(cleanName(`${'a'.repeat(300)}.docx`)).toMatch(/\.docx$/);
    expect(uniqueName('Ticket.pdf', ['ticket.PDF', 'Ticket (2).pdf'])).toBe('Ticket (3).pdf');
    expect(contentDisposition('attachment', 'a"\r\nX: 1.pdf')).not.toMatch(/[\r\n]/);
  });
});
