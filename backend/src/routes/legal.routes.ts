/**
 * Public legal pages Meta (and other platforms) link to from the app settings:
 * /privacy-policy, /data-deletion and /terms. Plain server-rendered HTML so crawlers that
 * do not run JavaScript can read them. Company details come from Settings → Company.
 */
import { Router } from 'express';
import { ah } from '../lib/http';
import { getSetting } from '../lib/settings';

const r = Router();

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function company() {
  const c = await getSetting('company');
  return {
    name: esc(c.name || 'TravelBit Holidays Pvt. Ltd.'),
    short: esc(c.shortName || c.name || 'TravelBit Holidays'),
    address: esc(c.address || ''),
    email: esc(c.email || ''),
    phone: esc(c.mobile || c.tollFree || ''),
    website: esc(c.website || ''),
  };
}

function page(title: string, short: string, body: string) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${short}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:780px;margin:0 auto;padding:32px 20px 64px;color:#1f2937;line-height:1.65}
h1{font-size:28px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 6px}.muted{color:#6b7280;font-size:14px}
a{color:#0f766e}ul{padding-left:20px}nav{margin-top:40px;font-size:14px}nav a{margin-right:16px}
</style></head><body>${body}
<nav><a href="/privacy-policy">Privacy policy</a><a href="/data-deletion">Data deletion</a><a href="/terms">Terms</a></nav>
</body></html>`;
}

const UPDATED = '10 December 2026';

r.get(
  '/privacy-policy',
  ah(async (_req, res) => {
    const c = await company();
    res.type('html').send(
      page(
        'Privacy policy',
        c.short,
        `<h1>Privacy policy</h1><p class="muted">${c.name} · Last updated ${UPDATED}</p>
<p>${c.name} ("we", "us") runs this customer-relationship system to answer travel enquiries and manage bookings. This policy explains what personal data we process, why, and your rights.</p>
<h2>Data we collect</h2>
<ul>
<li>Contact details you share with us: name, phone number, WhatsApp number, email address, city.</li>
<li>Messages you send us on WhatsApp, Facebook Messenger, Instagram, email, our website forms or phone, including attachments.</li>
<li>Enquiry and booking details: destinations, travel dates, number of travellers, preferences, quotations, payments and travel documents you provide.</li>
<li>Lead form answers you submit through Facebook or Instagram lead ads.</li>
<li>Basic technical data from our website forms (page address, campaign tags).</li>
</ul>
<h2>How we use it</h2>
<ul>
<li>To reply to your enquiries and messages, prepare quotations and manage your bookings.</li>
<li>To send booking updates, reminders and, where you agreed, travel offers. You can opt out at any time by replying STOP or writing to us.</li>
<li>To meet legal, tax and accounting obligations.</li>
</ul>
<h2>Meta platforms (WhatsApp, Facebook, Instagram)</h2>
<p>When you message us on WhatsApp, Messenger or Instagram, or submit a lead ad, Meta passes the message and your public profile name to us through its official APIs. We use this data only to communicate with you about your enquiry. We do not sell it and do not use it to build advertising profiles.</p>
<h2>Sharing</h2>
<p>We share only what is needed with hotels, transport operators, airlines and other suppliers that deliver your trip, with payment providers, and with service providers that host our systems. Authorities receive data only where the law requires it. We never sell personal data.</p>
<h2>Storage and security</h2>
<p>Data is stored on secured servers with encrypted connections and access limited to our staff on a need-to-know basis. We keep enquiry and booking records for as long as needed for the purposes above and for statutory record-keeping periods, then delete or anonymise them.</p>
<h2>Your rights</h2>
<p>You can ask to see, correct or delete your personal data, or withdraw consent to marketing. See <a href="/data-deletion">how to delete your data</a>.</p>
<h2>Contact</h2>
<p>${c.name}<br>${c.address}<br>Email: <a href="mailto:${c.email}">${c.email}</a>${c.phone ? `<br>Phone: ${c.phone}` : ''}${c.website ? `<br>Website: <a href="${c.website}">${c.website}</a>` : ''}</p>`,
      ),
    );
  }),
);

r.get(
  '/data-deletion',
  ah(async (_req, res) => {
    const c = await company();
    res.type('html').send(
      page(
        'Data deletion',
        c.short,
        `<h1>Delete your data</h1><p class="muted">${c.name} · Last updated ${UPDATED}</p>
<p>You can ask us to delete the personal data we hold about you, including messages received through WhatsApp, Facebook Messenger or Instagram and data from Facebook / Instagram lead forms.</p>
<h2>How to request deletion</h2>
<ul>
<li>Email <a href="mailto:${c.email}?subject=Data%20deletion%20request">${c.email}</a> with the subject "Data deletion request", or</li>
<li>Send "DELETE MY DATA" to us on WhatsApp, Messenger or Instagram from the account you used to contact us.</li>
</ul>
<p>Please include the phone number, email or social profile you used so we can find your records.</p>
<h2>What happens next</h2>
<p>We confirm your request within 7 days and delete your contact details, conversations and enquiry records within 30 days. Records we must keep by law (for example invoices and tax records for completed bookings) are kept only for the legally required period and then deleted.</p>
<h2>Contact</h2>
<p>${c.name}<br>${c.address}${c.phone ? `<br>Phone: ${c.phone}` : ''}</p>`,
      ),
    );
  }),
);

r.get(
  '/terms',
  ah(async (_req, res) => {
    const c = await company();
    res.type('html').send(
      page(
        'Terms of service',
        c.short,
        `<h1>Terms of service</h1><p class="muted">${c.name} · Last updated ${UPDATED}</p>
<p>This system is operated by ${c.name} for its staff to manage customer enquiries and bookings. Access is limited to authorised users.</p>
<p>Customers who contact us through WhatsApp, Facebook, Instagram, email or our website agree that we may use their details to respond and to provide the services they ask for, as described in our <a href="/privacy-policy">privacy policy</a>. Bookings are governed by the terms and cancellation policy shared with each quotation.</p>
<p>Questions: <a href="mailto:${c.email}">${c.email}</a>.</p>`,
      ),
    );
  }),
);

export default r;
