import { describe, it, expect } from 'vitest';
import { brandedEmailHtml, textToGmailHtml } from '../../src/lib/emailHtml';

const COMPANY = {
  name: 'TravelBit Holidays Pvt. Ltd.',
  shortName: 'TravelBit Holidays',
  website: 'https://travelbitholidays.co',
  email: 'info@travelbitholidays.co.in',
  mobile: '+91 88517 70775',
  whatsapp: '+91 87507 64165',
  tollFree: '1800-8890-379',
  address: 'Janakpuri, New Delhi 110058',
  supportHours: 'Mon–Sun, 24/7',
  logoUrl: '/img/travelbit-logo.png', // relative – must NOT emit a broken <img>
};

describe('brandedEmailHtml', () => {
  it('renders TravelBit branding, highlights, CTA, attachment note, and escapes HTML', () => {
    const html = brandedEmailHtml({
      subject: 'Your quotation',
      text: 'Namaste **Rahul** <script>alert(1)</script>\n\n- 4 Nights Hotel\n- Private Cab\n\nSee https://travelbitholidays.co',
      company: COMPANY,
      badge: 'Tour Quotation',
      heading: 'Kedarnath Yatra 5D/4N',
      highlights: [
        { label: 'Reference', value: 'TB-QT-001 v1' },
        { label: 'Total', value: '₹60,000', accent: true },
      ],
      cta: { label: 'View Quotation', url: 'https://crm.example/api/public/quotations/abc' },
      attachmentNote: 'PDF attached',
      footerNote: 'Prepared by Admin',
    });

    expect(html).toContain('#08342C');
    expect(html).toContain('#FEA116');
    expect(html).toContain('Tour Quotation');
    expect(html).toContain('Kedarnath Yatra 5D/4N');
    expect(html).toContain('<strong style="color:#0F172B;font-weight:700">Rahul</strong>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('4 Nights Hotel');
    expect(html).toContain('₹60,000');
    expect(html).toContain('View Quotation');
    expect(html).toContain('PDF attached');
    expect(html).toContain('Prepared by Admin');
    expect(html).toContain('1800-8890-379');
    expect(html).toContain('https://wa.me/918750764165');
    // relative logoUrl must be skipped so email clients don't show a broken image
    expect(html).not.toContain('<img ');
    expect(html).toContain('>TH<');
  });

  it('uses an inline cid logoSrc when provided (works in Gmail & localhost)', () => {
    const html = brandedEmailHtml({
      text: 'Hello',
      company: COMPANY,
      logoSrc: 'cid:travelbit-logo',
    });
    expect(html).toContain('<img src="cid:travelbit-logo"');
    const compact = brandedEmailHtml({
      text: 'Reply',
      company: COMPANY,
      logoSrc: 'cid:travelbit-logo',
      compact: true,
    });
    expect(compact).toContain('<img src="cid:travelbit-logo"');
  });

  it('uses an https logoUrl when configured', () => {
    const html = brandedEmailHtml({
      text: 'Hello',
      company: { ...COMPANY, logoUrl: 'https://travelbitholidays.co/logo.png' },
    });
    expect(html).toContain('<img src="https://travelbitholidays.co/logo.png"');
  });

  it('renders compact layout for threaded replies', () => {
    const html = brandedEmailHtml({
      text: 'Sure, we can upgrade your hotel.',
      company: COMPANY,
      compact: true,
    });
    expect(html).toContain('border-top:3px solid #FEA116');
    expect(html).toContain('Sure, we can upgrade your hotel.');
    expect(html).toContain('TravelBit Holidays');
    expect(html).not.toContain('Curated Pilgrimage');
  });

  it('keeps textToGmailHtml backward compatible', () => {
    expect(textToGmailHtml('Hi <b>')).toBe('<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:small;color:#222222"><div>Hi &lt;b&gt;</div></div>');
  });
});
