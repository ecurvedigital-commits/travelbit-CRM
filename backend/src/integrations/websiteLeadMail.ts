/**
 * The enquiry forms of the TravelBit websites and ad landing pages (Kerala, Kashmir, Uttarakhand …) mail each
 * enquiry to our own mailbox, from our own address. This reads those mails back into form fields, so the CRM
 * gets the real customer (name, phone, trip) instead of a mail "from TravelBit".
 */
import type { EnquirySource } from '@prisma/client';
import { detectDestination, normaliseSubmission, type NormalisedSubmission } from '../services/formMapping';

export interface WebsiteLead {
  /** The website's own reference, e.g. TBH-LEAD-261225-C8B8A9: the same enquiry is never imported twice. */
  ref: string;
  sub: NormalisedSubmission;
  source: EnquirySource;
  payload: Record<string, string>;
  /** Readable version for the chat. */
  text: string;
}

const REF = /\bTBH-(?:LEAD-\d{6}-|[A-Z]{2,8}-)?[A-F0-9]{6}\b/;
const OWN_DOMAIN = /@([a-z0-9-]+\.)*travelbitholidays\.(co|co\.in|com)$/i;

export const websiteLeadRef = (subject: string | undefined) => subject?.match(REF)?.[0] ?? null;
export const isOwnSender = (from: string, mailboxes: Set<string>) => mailboxes.has(from) || OWN_DOMAIN.test(from);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(+dec) : (ENTITIES[name.toLowerCase()] ?? m)));
const plain = (html: string) =>
  decode(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\r]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim();

/** Row label in the mail → field name understood by formMapping. */
const FIELDS: [RegExp, string][] = [
  [/^(customer|client) name/i, 'name'],
  [/^mobile/i, 'phone'],
  [/^email/i, 'email'],
  [/package/i, 'package'],
  [/^(estimated )?travel date/i, 'travel_date'],
  [/^(travell?ers|group size)/i, 'adults'],
  [/^departure city/i, 'departure_city'],
  [/^special (notes|requests)/i, 'message'],
];
/** What the websites write when the visitor left a field empty. */
const NOT_GIVEN = /^(not provided|none|guest traveler|custom \/ unspecified tour|flexible|flexible \/ to be decided|2 persons)$/i;

export function parseWebsiteLead(subject: string | undefined, html: string | false | undefined): WebsiteLead | null {
  const ref = websiteLeadRef(subject);
  if (!ref || !html) return null;
  const payload: Record<string, string> = {};
  for (const [, label, value] of html.matchAll(/<td[^>]*class=["'][^"']*\blabel\b[^"']*["'][^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)) {
    const field = FIELDS.find(([re]) => re.test(plain(label)))?.[1];
    const v = plain(value);
    if (field && v && !NOT_GIVEN.test(v)) payload[field] ??= v;
  }
  const notes = html.match(/<div[^>]*class=["']notes-box["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
  if (notes) payload.message ??= plain(notes.replace(/<strong>[\s\S]*?<\/strong>/i, ''));
  if (payload.phone) payload.phone = payload.phone.replace(/^\+91\s*(?=(\+|91\d{10}|0)\s*\d)/, ''); // "+91 +9198…": the page added its own prefix
  if (!payload.phone && !payload.email) return null;

  const form = plain(html.match(/Source \/ Form:\s*<\/strong>([\s\S]*?)<\/p>/i)?.[1] ?? '');
  const place = detectDestination(payload.package, form, subject);
  const formName = form && !/^website (inquiry|form)$/i.test(form) ? `Website – ${form.replace(/_/g, ' ')}` : `Website enquiry${place ? ` – ${place.replace(/-/g, ' ')}` : ''}`;
  const sub = normaliseSubmission(payload, { formKey: 'websiteLeadMail', formName, kind: 'ENQUIRY', defaultDestination: place });
  const source: EnquirySource = /google|adwords|gclid|\bppc\b/i.test(form) ? 'GOOGLE_ADS' : /facebook|fbclid|\bmeta\b/i.test(form) ? 'FACEBOOK' : /instagram/i.test(form) ? 'INSTAGRAM' : 'WEBSITE_FORM';
  const line = (label: string, v?: string) => (v ? `${label}: ${v}` : '');
  const text = [
    `Website enquiry ${ref}`,
    line('Name', payload.name),
    line('Phone', payload.phone),
    line('Email', payload.email),
    line('Package', payload.package),
    line('Travel date', payload.travel_date),
    line('Travellers', payload.adults),
    line('From', payload.departure_city),
    line('Message', payload.message),
    line('Form', form),
  ].filter(Boolean).join('\n');
  return { ref, sub, source, payload: { ...payload, ...(form ? { form } : {}), websiteRef: ref }, text };
}
