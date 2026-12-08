import { prisma } from '../lib/prisma';
import { randomToken } from '../lib/crypto';
import { env } from '../config/env';
import { renderTemplate, sendWhatsAppToCustomer } from './messaging.service';
import { logActivity } from '../lib/audit';

/** Creates the feedback request after trip completion and sends the link (real status logged). */
export async function requestReview(bookingId: string) {
  const b = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { customer: true, review: true } });
  if (b.review) return b.review;
  const review = await prisma.review.create({
    data: { bookingId: b.id, customerId: b.customerId, packageId: b.packageId, consultantId: b.consultantId, token: randomToken(20) },
  });
  const link = `${env.APP_URL}/feedback/${review.token}`;
  const tpl = await prisma.messageTemplate.findUnique({ where: { key: 'feedback_request' } });
  const text = renderTemplate(tpl?.body || 'Namaste {{customerName}}, thank you for travelling with TravelBit Holidays! Please rate your {{tour}} experience: {{link}}', {
    customerName: b.customer.name.split(' ')[0],
    tour: b.title,
    link,
  });
  if (b.customer.phone || b.customer.whatsapp) {
    const r = await sendWhatsAppToCustomer(b.customer, text, { templateName: 'feedback_request' });
    await logActivity({ type: 'REVIEW_REQUEST', title: r.sent ? 'Feedback request sent on WhatsApp' : `Feedback link ready – not sent automatically (${r.reason})`, bookingId: b.id, customerId: b.customerId });
  }
  return review;
}
