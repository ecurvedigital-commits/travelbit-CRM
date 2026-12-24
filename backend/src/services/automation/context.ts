/**
 * Loads the records an automation refers to and turns them into template variables.
 * One place builds {{customerName}}, {{packageName}}, {{balanceAmount}} … for every workflow.
 */
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { getSetting } from '../../lib/settings';
import { num } from '../../lib/money';
import { formatIST, IST } from './time';

export interface EntityRefs {
  customerId?: string | null;
  enquiryId?: string | null;
  quotationId?: string | null;
  bookingId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  reviewId?: string | null;
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const day = (d?: Date | null) => (d ? d.toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }) : '');
const firstName = (n?: string | null) => (n || '').trim().split(/\s+/)[0] || 'ji';

export async function loadRefs(refs: EntityRefs) {
  const payment = refs.paymentId ? await prisma.payment.findUnique({ where: { id: refs.paymentId } }) : null;
  const refund = refs.refundId ? await prisma.refund.findUnique({ where: { id: refs.refundId } }) : null;
  const review = refs.reviewId ? await prisma.review.findUnique({ where: { id: refs.reviewId } }) : null;
  const quotation = refs.quotationId ? await prisma.quotation.findUnique({ where: { id: refs.quotationId } }) : null;
  const bookingId = refs.bookingId ?? payment?.bookingId ?? refund?.bookingId ?? review?.bookingId ?? null;
  const booking = bookingId
    ? await prisma.booking.findUnique({ where: { id: bookingId }, include: { services: { orderBy: [{ serviceDate: 'asc' }, { dayNumber: 'asc' }] }, consultant: true, opsUser: true, package: { include: { destination: true } } } })
    : null;
  const enquiryId = refs.enquiryId ?? quotation?.enquiryId ?? booking?.enquiryId ?? null;
  const enquiry = enquiryId ? await prisma.enquiry.findUnique({ where: { id: enquiryId }, include: { destination: true, package: true, assignedTo: true } }) : null;
  const customerId = refs.customerId ?? enquiry?.customerId ?? booking?.customerId ?? review?.customerId ?? null;
  const customer = customerId ? await prisma.customer.findUnique({ where: { id: customerId } }) : null;
  return { customer, enquiry, quotation, booking, payment, refund, review };
}
export type Loaded = Awaited<ReturnType<typeof loadRefs>>;

export async function buildVars(l: Loaded, extra: Record<string, unknown> = {}): Promise<Record<string, string>> {
  const company = await getSetting('company');
  const consultant = l.enquiry?.assignedTo ?? l.booking?.consultant ?? null;
  const transport = l.booking?.services.find((s) => s.type === 'TRANSPORT' && s.status !== 'CANCELLED' && (s.driverName || s.driverPhone || s.vehicleNo));
  const hotels = l.booking?.services.filter((s) => s.type === 'HOTEL' && s.status !== 'CANCELLED').map((s) => s.description) ?? [];
  const q = l.quotation;
  const v: Record<string, string | undefined> = {
    customerName: firstName(l.customer?.name),
    customerFullName: l.customer?.name,
    companyName: company.shortName,
    companyPhone: company.tollFree,
    companyWhatsapp: company.whatsapp,
    consultantName: consultant?.name ?? `${company.shortName} team`,
    enquiryCode: l.enquiry?.code,
    enquiryId: l.enquiry?.id,
    bookingId: l.booking?.id,
    packageName: q?.title ?? l.enquiry?.package?.name ?? l.enquiry?.packageInterest ?? (l.enquiry?.destination ? `${l.enquiry.destination.name} trip` : 'your trip'),
    destination: l.enquiry?.destination?.name ?? l.booking?.package?.destination?.name,
    travelDate: l.enquiry?.travelDateText ?? day(l.enquiry?.travelDate),
    link: q ? `${env.API_URL}/api/public/quotations/${q.viewToken}` : undefined,
    total: q ? rupees(num(q.grandTotal)) : undefined,
    validUntil: q?.validUntil ? q.validUntil.toLocaleDateString('en-IN', { timeZone: IST, day: '2-digit', month: 'short' }) : undefined,
    bookingCode: l.booking?.code,
    tour: l.booking?.title,
    startDate: day(l.booking?.startDate),
    endDate: day(l.booking?.endDate),
    paxCount: l.booking ? String(l.booking.paxCount) : undefined,
    pickupPoint: l.booking?.pickupPoint ?? undefined,
    pickupTime: l.booking?.pickupTime ?? undefined,
    driverName: transport?.driverName ?? undefined,
    driverPhone: transport?.driverPhone ?? undefined,
    vehicleNo: transport?.vehicleNo ?? undefined,
    hotelSummary: hotels.length ? hotels.join('; ') : 'as per itinerary',
    totalAmount: l.booking ? rupees(num(l.booking.totalAmount)) : undefined,
    paidAmount: l.booking ? rupees(num(l.booking.paidAmount)) : undefined,
    balanceAmount: l.booking ? rupees(num(l.booking.balanceAmount)) : undefined,
    amount: l.payment ? rupees(num(l.payment.amount)) : l.refund ? rupees(num(l.refund.amount)) : undefined,
    mode: (l.payment?.mode ?? l.refund?.mode ?? '').replace(/_/g, ' ') || undefined,
    reference: l.payment?.reference ?? l.refund?.reference ?? undefined,
    receiptNo: l.payment?.receiptNo,
    rating: l.review?.rating ? String(l.review.rating) : undefined,
    referralCode: l.review?.referralCode ?? undefined,
    reviewFormLink: l.review ? `${env.APP_URL}/feedback/${l.review.token}` : undefined,
    today: formatIST(new Date(), { day: '2-digit', month: 'short', year: 'numeric' }),
  };
  for (const [k, val] of Object.entries(extra)) if (val !== undefined && val !== null) v[k] = String(val);
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== '')) as Record<string, string>;
}

/** The {{variables}} of a template body, in order of first appearance (Meta template params). */
export function templateVarOrder(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}
