/**
 * Public endpoints called by travelbitholidays.co and by customers' browsers.
 * No user session; protected by website API key, CORS allow-list, honeypot,
 * honeypot fields and a per-IP rate limit.
 */
import { Router, type Request } from 'express';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { ah, badRequest, HttpError, notFound } from '../lib/http';
import { sha256 } from '../lib/crypto';
import { publicEnquiryLimiter } from '../middleware/rateLimits';
import { normaliseSubmission, BUILTIN_FORM_MAP, type FormKind } from '../services/formMapping';
import { createEnquiryFromSubmission, createWhatsAppClickStub, type Attribution } from '../services/enquiry.service';
import { quotationPdf } from '../pdf/documents';
import { chatMediaAllowed } from '../services/files/links';
import { logActivity, notify } from '../lib/audit';
import { logger } from '../lib/logger';
import { emitAutomationEvent } from '../services/automation';

const r = Router();

r.get('/tb-crm.js', (_req, res) => {
  const candidates = [
    path.resolve(__dirname, '../../../docs/website-snippet/tb-crm.js'),
    path.resolve(process.cwd(), '../docs/website-snippet/tb-crm.js'),
    path.resolve(process.cwd(), 'docs/website-snippet/tb-crm.js'),
  ];
  const file = candidates.find((p) => fs.existsSync(p));
  if (!file) return res.sendStatus(404);
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.sendFile(file);
});

const str = (max = 500) => z.union([z.string(), z.number()]).transform(String).pipe(z.string().max(max)).optional();

/** Meta fields; all other keys are form fields handled by formMapping. */
const metaSchema = z
  .object({
    form_id: str(80),
    page_url: str(1000),
    referrer: str(1000),
    utm_source: str(200),
    utm_medium: str(200),
    utm_campaign: str(200),
    utm_term: str(200),
    utm_content: str(200),
    gclid: str(300),
    fbclid: str(300),
    consent: z.union([z.boolean(), z.string()]).optional(),
    // honeypots: real visitors never fill these
    _hp: str(500),
    botcheck: z.union([z.string(), z.boolean()]).optional(),
    website_url: str(500),
  })
  .passthrough();

async function websiteFromKey(req: Request) {
  const key = (req.headers['x-api-key'] as string) || (req.body?.api_key as string);
  if (!key) throw new HttpError(401, 'Missing API key');
  const site = await prisma.website.findUnique({ where: { apiKeyHash: sha256(key) } });
  if (!site || !site.isActive) throw new HttpError(401, 'Invalid API key');
  return site;
}

function parseBody(req: Request): Record<string, unknown> {
  // navigator.sendBeacon / no-preflight fetch send JSON as text/plain
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      throw badRequest('Body must be JSON');
    }
  }
  return req.body || {};
}

r.post(
  '/enquiries',
  publicEnquiryLimiter,
  ah(async (req, res) => {
    req.body = parseBody(req);
    await websiteFromKey(req);
    const body = metaSchema.parse(req.body);

    // Honeypot hit: answer 200 so bots learn nothing, store nothing.
    const botcheck = body.botcheck === true || (typeof body.botcheck === 'string' && body.botcheck !== '' && body.botcheck !== 'false');
    if (body._hp || body.website_url || botcheck) {
      logger.warn({ ip: req.ip }, 'honeypot triggered on public enquiry');
      return res.status(200).json({ ok: true });
    }

    const formKey = body.form_id || 'unknown';
    const registered = await prisma.websiteForm.findUnique({ where: { formKey } });
    if (registered && !registered.isActive) return res.status(200).json({ ok: true, ignored: true });
    const builtin = BUILTIN_FORM_MAP.get(formKey);

    const payload: Record<string, unknown> = { ...body };
    delete payload.api_key;
    const sub = normaliseSubmission(payload, {
      formKey,
      pageUrl: body.page_url,
      fieldMap: (registered?.fieldMap as Record<string, string>) || {},
      kind: (registered?.kind as FormKind) || builtin?.kind,
      formName: registered?.name,
      defaultDestination: registered?.defaultDestination || undefined,
    });

    const attribution: Attribution = {
      pageUrl: body.page_url,
      referrer: body.referrer,
      utmSource: body.utm_source,
      utmMedium: body.utm_medium,
      utmCampaign: body.utm_campaign,
      utmTerm: body.utm_term,
      utmContent: body.utm_content,
      gclid: body.gclid,
      fbclid: body.fbclid,
    };
    const consent = body.consent === true || body.consent === 'true' || body.consent === 'on' || body.consent === '1';

    if (sub.kind === 'NEWSLETTER') {
      if (!sub.email) throw badRequest('A valid email is required');
      await prisma.subscriber.upsert({
        where: { email: sub.email },
        create: { email: sub.email, source: formKey, pageUrl: body.page_url },
        update: { optedOutAt: null },
      });
      return res.status(201).json({ ok: true, type: 'subscriber' });
    }

    if (sub.kind === 'SEARCH_INTENT') {
      await prisma.searchIntent.create({
        data: {
          formId: formKey,
          pageUrl: body.page_url,
          destination: sub.destinationSlug || sub.packageInterest,
          duration: sub.durationText,
          payload: { ...sub.extra, travelMonth: sub.travelMonth, groupSize: sub.groupSize, season: sub.season } as object,
          utmSource: body.utm_source,
          utmCampaign: body.utm_campaign,
          gclid: body.gclid,
        },
      });
      return res.status(201).json({ ok: true, type: 'search_intent' });
    }

    if (sub.kind === 'WHATSAPP_CLICK') {
      const stub = await createWhatsAppClickStub(sub, attribution, payload);
      return res.status(201).json({ ok: true, type: 'whatsapp_click', ref: stub.code });
    }

    const out = await createEnquiryFromSubmission(sub, attribution, { consent, rawPayload: payload });
    res.status(out.merged ? 200 : 201).json({ ok: true, type: 'enquiry', ref: out.code, merged: out.merged });
  }),
);

/** Quotation share link: tracks views, serves the PDF. */
r.get(
  '/quotations/:token',
  ah(async (req, res) => {
    const q = await prisma.quotation.findUnique({ where: { viewToken: req.params.token }, include: { enquiry: true } });
    if (!q || q.deletedAt) throw notFound('Quotation');
    const firstView = !q.viewedAt;
    await prisma.quotation.update({
      where: { id: q.id },
      data: { viewCount: { increment: 1 }, viewedAt: q.viewedAt ?? new Date(), status: q.status === 'SENT' ? 'VIEWED' : undefined },
    });
    if (firstView) {
      await logActivity({ type: 'QUOTE_VIEWED', title: `Customer opened quotation ${q.code} v${q.version}`, enquiryId: q.enquiryId, customerId: q.enquiry.customerId });
      if (q.enquiry.assignedToId)
        await notify(q.enquiry.assignedToId, { type: 'QUOTE_VIEWED', title: `${q.code} was viewed`, body: 'Good time to follow up', link: `/enquiries/${q.enquiryId}` });
      emitAutomationEvent('QUOTATION_VIEWED', { entityType: 'Quotation', entityId: q.id, quotationId: q.id, enquiryId: q.enquiryId, customerId: q.enquiry.customerId, dedupeKey: q.id, facts: { firstView: true } });
    }
    const pdf = await quotationPdf(q.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
    res.send(pdf.buffer);
  }),
);

/** Post-trip feedback (link sent on WhatsApp/email after completion). */
r.get(
  '/reviews/:token',
  ah(async (req, res) => {
    const rv = await prisma.review.findUnique({ where: { token: req.params.token }, include: { booking: { select: { title: true, code: true } }, customer: { select: { name: true } } } });
    if (!rv) throw notFound('Feedback link');
    res.json({ customerName: rv.customer.name, tour: rv.booking.title, bookingCode: rv.booking.code, submitted: !!rv.submittedAt, rating: rv.rating, comment: rv.comment });
  }),
);

r.post(
  '/reviews/:token',
  publicEnquiryLimiter,
  ah(async (req, res) => {
    const body = z.object({ rating: z.coerce.number().int().min(1).max(5), comment: z.string().max(3000).optional() }).parse(parseBody(req));
    const rv = await prisma.review.findUnique({ where: { token: req.params.token } });
    if (!rv) throw notFound('Feedback link');
    if (rv.submittedAt) throw badRequest('Feedback already submitted. Thank you!');
    const flagged = body.rating <= 3;
    await prisma.review.update({ where: { id: rv.id }, data: { rating: body.rating, comment: body.comment, submittedAt: new Date(), flagged } });
    await logActivity({ type: 'REVIEW', title: `Customer rated the trip ${body.rating}/5`, bookingId: rv.bookingId, customerId: rv.customerId });
    if (flagged) {
      const managers = await prisma.user.findMany({ where: { isActive: true, role: { key: { in: ['SALES_MANAGER', 'ADMIN'] } } }, select: { id: true } });
      for (const m of managers) await notify(m.id, { type: 'LOW_RATING', title: `Low rating (${body.rating}/5) received`, body: body.comment?.slice(0, 140), link: '/reviews' });
    }
    emitAutomationEvent('REVIEW_SUBMITTED', { entityType: 'Review', entityId: rv.id, reviewId: rv.id, bookingId: rv.bookingId, customerId: rv.customerId, dedupeKey: rv.id, facts: { rating: body.rating } });
    res.json({ ok: true });
  }),
);

/** DPDP-friendly marketing opt-out link. */
r.post(
  '/opt-out',
  publicEnquiryLimiter,
  ah(async (req, res) => {
    const body = z.object({ phone: z.string().optional(), email: z.string().email().optional() }).parse(parseBody(req));
    const { normalizePhone } = await import('../lib/phone');
    const phone = normalizePhone(body.phone);
    if (phone) await prisma.customer.updateMany({ where: { phone }, data: { marketingOptIn: false, optOutAt: new Date() } });
    if (body.email) {
      await prisma.customer.updateMany({ where: { email: body.email.toLowerCase() }, data: { marketingOptIn: false, optOutAt: new Date() } });
      await prisma.subscriber.updateMany({ where: { email: body.email.toLowerCase() }, data: { optedOutAt: new Date() } });
    }
    res.json({ ok: true });
  }),
);

/** Chat files for Meta's servers only: a signed link that works for a day. Staff open files through /api/files. */
r.get('/chat-media/:file', (req, res) => {
  const file = path.basename(String(req.params.file || ''));
  if (!/^[a-zA-Z0-9._-]+$/.test(file)) return res.sendStatus(400);
  if (!chatMediaAllowed(file, req.query.e, req.query.s)) return res.sendStatus(403);
  const full = path.resolve(env.UPLOAD_DIR, 'chat-media', file);
  if (!fs.existsSync(full)) return res.sendStatus(404);
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.sendFile(full);
});

export default r;
