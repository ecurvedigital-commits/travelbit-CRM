import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { exportText, parseWhatsAppExport, partnerFromFilename, phoneLike } from '../../src/services/waImport';

const ANDROID = `10/12/26, 3:45 pm - Messages and calls are end-to-end encrypted. No one outside of this chat can read them.
10/12/26, 3:45 pm - Rahul Sharma: Hi, Kashmir package for 4?
10/12/26, 3:47 pm - TravelBit Holidays: Namaste Rahul!
Sharing options now.
13/12/26, 9:05 am - Rahul Sharma: <Media omitted>`;

const IPHONE = `[12/10/26, 3:45:12 PM] Rahul Sharma: Hi
‎[12/13/26, 9:05:00 AM] TravelBit Holidays: ‎<attached: 00000012-PHOTO-2026-12-13.jpg>`;

describe('WhatsApp "Export chat" import', () => {
  it('reads Android exports: senders, multi-line messages, media and IST times', () => {
    const c = parseWhatsAppExport(ANDROID);
    expect(c.messages.map((m) => m.sender)).toEqual(['Rahul Sharma', 'TravelBit Holidays', 'Rahul Sharma']);
    expect(c.messages[1].text).toBe('Namaste Rahul!\nSharing options now.');
    expect(c.messages[2].text).toBe('[media]');
    expect(c.messages[0].at.toISOString()).toBe('2026-12-10T10:15:00.000Z'); // 3:45 pm IST
    expect(c.senders[0]).toEqual({ name: 'Rahul Sharma', count: 2 });
  });

  it('reads iPhone exports with month-first dates and attachment markers', () => {
    const c = parseWhatsAppExport(IPHONE);
    expect(c.messages).toHaveLength(2);
    expect(c.messages[0].at.toISOString()).toBe('2026-12-10T10:15:12.000Z');
    expect(c.messages[1].text).toBe('[attachment: 00000012-PHOTO-2026-12-13.jpg]');
  });

  it('takes the chat out of the zip WhatsApp makes when media is included', () => {
    const zip = Buffer.from(zipSync({ '_chat.txt': strToU8(ANDROID), 'IMG-1.jpg': new Uint8Array([1, 2, 3]) }));
    expect(parseWhatsAppExport(exportText(zip, 'WhatsApp Chat - Rahul Sharma.zip')).messages).toHaveLength(3);
    expect(partnerFromFilename('WhatsApp Chat with Rahul Sharma.txt')).toBe('Rahul Sharma');
    expect(phoneLike('+91 98765 43210')).toBe(true);
    expect(phoneLike('Rahul Sharma')).toBe(false);
  });
});
