import { describe, it, expect } from 'vitest';
import { simpleParser } from 'mailparser';
import { skipReason } from '../../src/integrations/emailSync';

const mail = (headers: string, subject = 'Trip to Bali', body = 'Hi, we are 2 adults looking for a Bali package in March.') =>
  simpleParser(Buffer.from(`${headers}\r\nSubject: ${subject}\r\nContent-Type: text/plain\r\n\r\n${body}`));

describe('email sync: only real enquiries become leads', () => {
  it('accepts a person writing in', async () => {
    const m = await mail('From: Riya Sharma <riya.sharma@example.com>');
    expect(skipReason(m, 'riya.sharma@example.com')).toBeNull();
  });

  it('skips newsletters, bulk and auto-replies', async () => {
    expect(skipReason(await mail('From: Shop <hello@shop.example>\r\nList-Unsubscribe: <mailto:u@shop.example>'), 'hello@shop.example')).toBe('mailing list');
    expect(skipReason(await mail('From: A <a@b.example>\r\nPrecedence: bulk'), 'a@b.example')).toBe('bulk');
    expect(skipReason(await mail('From: A <a@b.example>\r\nAuto-Submitted: auto-replied'), 'a@b.example')).toBe('auto-submitted');
  });

  it('skips no-reply senders, platform mail and OTP / bounce subjects', async () => {
    expect(skipReason(await mail('From: Bank <no-reply@bank.example>'), 'no-reply@bank.example')).toBe('automated sender');
    expect(skipReason(await mail('From: FB <notification@facebookmail.com>'), 'notification@facebookmail.com')).not.toBeNull();
    expect(skipReason(await mail('From: A <a@b.example>', 'Your OTP is 123456'), 'a@b.example')).toBe('automated subject');
    expect(skipReason(await mail('From: A <a@b.example>', 'Delivery Status Notification (Failure)'), 'a@b.example')).toBe('automated subject');
  });
});
