import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import { verifyMetaSignature } from '../../src/integrations/whatsapp';
import { verifyRazorpaySignature } from '../../src/integrations/razorpay';
import { encrypt, decrypt, encryptBuffer, decryptBuffer } from '../../src/lib/crypto';
import { ROLE_PERMISSIONS } from '../../src/config/permissions';
import { toCsv } from '../../src/lib/export';
import { renderTemplate } from '../../src/services/messaging.service';

const body = Buffer.from(JSON.stringify({ entry: [{ id: '1' }] }));
const sign = (secret: string, b: Buffer) => crypto.createHmac('sha256', secret).update(b).digest('hex');

describe('webhook signature verification', () => {
  it('WhatsApp / Meta X-Hub-Signature-256', () => {
    expect(verifyMetaSignature(body, `sha256=${sign('app-secret', body)}`, 'app-secret')).toBe(true);
    expect(verifyMetaSignature(body, `sha256=${sign('wrong', body)}`, 'app-secret')).toBe(false);
    expect(verifyMetaSignature(Buffer.from(body.toString() + ' '), `sha256=${sign('app-secret', body)}`, 'app-secret')).toBe(false);
    expect(verifyMetaSignature(body, undefined, 'app-secret')).toBe(false);
    expect(verifyMetaSignature(body, `sha256=${sign('', body)}`, '')).toBe(false); // no secret configured → never valid
  });

  it('Razorpay X-Razorpay-Signature', () => {
    expect(verifyRazorpaySignature(body, sign('whsec', body), 'whsec')).toBe(true);
    expect(verifyRazorpaySignature(body, sign('whsec', body).replace(/^./, '0'), 'whsec')).toBe(false);
    expect(verifyRazorpaySignature(undefined, 'x', 'whsec')).toBe(false);
  });
});

describe('encryption at rest', () => {
  it('round-trips strings and buffers; ciphertext differs every time', () => {
    const a = encrypt('1234-5678-9012');
    expect(a).not.toBe(encrypt('1234-5678-9012'));
    expect(decrypt(a)).toBe('1234-5678-9012');
    const buf = crypto.randomBytes(2048);
    expect(decryptBuffer(encryptBuffer(buf)).equals(buf)).toBe(true);
  });
  it('detects tampering', () => {
    const a = Buffer.from(encrypt('secret'), 'base64');
    a[a.length - 1] ^= 1;
    expect(() => decrypt(a.toString('base64'))).toThrow();
  });
});

describe('RBAC matrix', () => {
  it('consultants only see their own enquiries; partner agents only the portal', () => {
    expect(ROLE_PERMISSIONS.CONSULTANT).toContain('enquiry.read.own');
    expect(ROLE_PERMISSIONS.CONSULTANT).not.toContain('enquiry.read.all');
    expect(ROLE_PERMISSIONS.CONSULTANT).not.toContain('quotation.approve_discount');
    expect(ROLE_PERMISSIONS.PARTNER_AGENT).toEqual(['agent.portal']);
    expect(ROLE_PERMISSIONS.ADMIN).not.toContain('settings.system');
    expect(ROLE_PERMISSIONS.ACCOUNTS).toContain('refund.manage');
    expect(ROLE_PERMISSIONS.OPERATIONS).not.toContain('payment.manage');
  });
});

describe('CSV export safety', () => {
  it('escapes quotes and neutralises formula injection', () => {
    const csv = toCsv([{ a: '=HYPERLINK("x")', b: 'He said "hi", ok' }], [
      { header: 'A', value: (r) => r.a },
      { header: 'B', value: (r) => r.b },
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"He said ""hi"", ok"');
  });
});

describe('message templates', () => {
  it('fills variables and blanks unknown ones', () => {
    expect(renderTemplate('Namaste {{customerName}}, {{ packageName }} {{missing}}!', { customerName: 'Ramesh', packageName: 'Do Dham' })).toBe('Namaste Ramesh, Do Dham !');
  });
});
