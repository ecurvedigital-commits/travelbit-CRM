import { prisma } from '../lib/prisma';
import { getSetting } from '../lib/settings';
import { num } from '../lib/money';
import { notFound } from '../lib/http';
import { C, bullets, createDoc, d, eyebrow, footer, header, keyValueGrid, paragraph, rs, table, toBuffer, totalsBox, ensureSpace } from './brand';

const SERVICE_LABEL: Record<string, string> = {
  HOTEL: 'Hotel',
  TRANSPORT: 'Transport',
  DARSHAN_PASS: 'Darshan pass',
  HELICOPTER: 'Helicopter',
  GUIDE: 'Guide',
  PERMIT: 'Permits',
  MEALS: 'Meals',
  ACTIVITY: 'Activity',
  GONDOLA: 'Gondola',
  HOUSEBOAT: 'Houseboat',
  FLIGHT: 'Flight',
  TRAIN: 'Train',
  INSURANCE: 'Insurance',
  OTHER: 'Other',
};
const HOTEL_LABEL: Record<string, string> = {
  BUDGET: 'Budget',
  STANDARD: 'Standard',
  DELUXE_3_STAR: 'Deluxe 3-Star',
  LUXURY_4_STAR: 'Luxury 4-Star',
  LUXURY_5_STAR: 'Luxury 5-Star',
  SWISS_CAMP: 'Swiss camps',
  HOUSEBOAT: 'Houseboat',
};

interface ItinDay {
  dayNumber: number;
  title: string;
  description?: string;
  overnightAt?: string;
  meals?: string;
}

export async function quotationPdf(id: string): Promise<{ buffer: Buffer; filename: string }> {
  const q = await prisma.quotation.findUnique({
    where: { id },
    include: { items: { orderBy: [{ sortOrder: 'asc' }] }, enquiry: { include: { customer: true, assignedTo: true } }, package: true },
  });
  if (!q) throw notFound('Quotation');
  const company = await getSetting('company');
  const qs = await getSetting('quotation');
  const cancel = await getSetting('cancellation');
  const doc = createDoc();
  header(doc, company, 'Quotation', `${q.code}  ·  Version ${q.version}  ·  ${d(q.createdAt)}`);

  doc.fillColor(C.forest).font('Helvetica-Bold').fontSize(16).text(q.title, 40, doc.y, { width: doc.page.width - 80 });
  doc.moveDown(0.4);
  keyValueGrid(
    doc,
    [
      ['Prepared for', q.enquiry.customer?.name],
      ['Travel dates', q.travelStart ? `${d(q.travelStart)} – ${d(q.travelEnd)}` : q.enquiry.travelDateText],
      ['Travellers', `${q.adults} adult${q.adults === 1 ? '' : 's'}${q.children ? `, ${q.children} child` : ''}`],
      ['Hotel category', q.hotelCategory ? HOTEL_LABEL[q.hotelCategory] : undefined],
      ['Departure', q.departureCity],
      ['Valid until', d(q.validUntil)],
      ['Your consultant', q.enquiry.assignedTo?.name],
      ['Enquiry', q.enquiry.code],
    ],
    4,
  );

  const itinerary = (q.itinerary as ItinDay[] | null) || [];
  if (itinerary.length) {
    eyebrow(doc, 'Day-wise itinerary', C.saffronDark);
    for (const day of itinerary) {
      ensureSpace(doc, 50);
      const y = doc.y;
      doc.save().roundedRect(40, y, 46, 18, 9).fill(C.saffron).restore();
      doc.fillColor(C.navy).font('Helvetica-Bold').fontSize(8).text(`DAY ${day.dayNumber}`, 40, y + 5, { width: 46, align: 'center' });
      doc.fillColor(C.forest).font('Helvetica-Bold').fontSize(10.5).text(day.title, 96, y + 3, { width: doc.page.width - 136 });
      if (day.description) doc.fillColor(C.body).font('Helvetica').fontSize(9).text(day.description, 96, doc.y + 2, { width: doc.page.width - 136, lineGap: 1 });
      const meta = [day.overnightAt && `Overnight: ${day.overnightAt}`, day.meals && `Meals: ${day.meals}`].filter(Boolean).join('   ·   ');
      if (meta) doc.fillColor(C.muted).font('Helvetica-Oblique').fontSize(8).text(meta, 96, doc.y + 2);
      doc.moveDown(0.6);
      doc.x = 40;
    }
  }

  eyebrow(doc, 'Price breakdown');
  table(
    doc,
    [
      { label: 'Service', width: 90 },
      { label: 'Description', width: 245 },
      { label: 'Qty', width: 50, align: 'right' },
      { label: 'Amount', width: 130, align: 'right' },
    ],
    q.items.map((it) => [SERVICE_LABEL[it.type] || it.type, it.description + (it.dayNumber ? ` (Day ${it.dayNumber})` : ''), String(num(it.quantity)), rs(num(it.totalSell))]),
  );
  const lines: [string, string, boolean?][] = [['Sub-total', rs(num(q.subtotalSell))]];
  if (num(q.discountAmount) > 0) lines.push([`Discount`, '- ' + rs(num(q.discountAmount))]);
  lines.push([`GST @ ${num(q.gstPct)}%`, rs(num(q.gstAmount))]);
  if (num(q.tcsAmount) > 0) lines.push([`TCS @ ${num(q.tcsPct)}%`, rs(num(q.tcsAmount))]);
  lines.push(['Total', rs(num(q.grandTotal)), true]);
  const pax = q.adults + q.children;
  if (pax > 1) lines.push([`Per person (${pax} pax)`, rs(num(q.grandTotal) / pax)]);
  totalsBox(doc, lines);

  if (q.inclusions.length) {
    eyebrow(doc, 'Inclusions', C.forest);
    bullets(doc, q.inclusions, '#198754');
  }
  if (q.exclusions.length) {
    eyebrow(doc, 'Exclusions', C.forest);
    bullets(doc, q.exclusions, '#DC3545');
  }
  eyebrow(doc, 'Why travel with TravelBit', C.saffronDark);
  bullets(doc, qs.usps, C.saffron);
  eyebrow(doc, 'Payment terms');
  paragraph(doc, q.paymentTerms || qs.paymentTerms);
  if (company.bank.accountNumber || company.bank.upiId) {
    paragraph(
      doc,
      [
        company.bank.accountName && `A/c name: ${company.bank.accountName}`,
        company.bank.accountNumber && `A/c no: ${company.bank.accountNumber}`,
        company.bank.ifsc && `IFSC: ${company.bank.ifsc}`,
        company.bank.bankName,
        company.bank.upiId && `UPI: ${company.bank.upiId}`,
      ]
        .filter(Boolean)
        .join('   ·   '),
    );
  }
  eyebrow(doc, 'Cancellation policy');
  paragraph(doc, q.cancellationPolicy || cancel.policyText);
  bullets(
    doc,
    [...cancel.slabs]
      .sort((a, b) => b.minDaysBefore - a.minDaysBefore)
      .map((s) => (s.minDaysBefore > 0 ? `${s.minDaysBefore}+ days before departure: ${s.chargePct}% of tour cost` : `Less than the above / no-show: ${s.chargePct}% of tour cost`)),
  );
  eyebrow(doc, 'Terms & conditions');
  paragraph(doc, q.terms || qs.terms);
  footer(doc, company);
  return { buffer: await toBuffer(doc), filename: `${q.code}-v${q.version}.pdf` };
}

export async function invoicePdf(invoiceId: string) {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: { booking: { include: { customer: true, package: true } } } });
  if (!inv) throw notFound('Invoice');
  const company = await getSetting('company');
  const doc = createDoc();
  header(doc, company, 'Tax Invoice', `${inv.number}  ·  ${d(inv.issuedAt)}`);
  const b = inv.booking;
  keyValueGrid(doc, [
    ['Billed to', b.customer.name],
    ['Customer GSTIN', inv.customerGstin],
    ['Phone', b.customer.phone],
    ['Place of supply', inv.placeOfSupply],
    ['Booking', b.code],
    ['Travel dates', `${d(b.startDate)} – ${d(b.endDate)}`],
    ['Supplier GSTIN', company.gstin || 'Not configured'],
    ['SAC', '998555 – Tour operator services'],
  ]);
  table(
    doc,
    [
      { label: 'Description', width: 335 },
      { label: 'Taxable value', width: 180, align: 'right' },
    ],
    [[`${b.title} – ${b.paxCount} pax`, rs(num(inv.taxableAmount))]],
  );
  const lines: [string, string, boolean?][] = [['Taxable value', rs(num(inv.taxableAmount))]];
  if (num(inv.cgst) > 0) lines.push(['CGST', rs(num(inv.cgst))], ['SGST', rs(num(inv.sgst))]);
  if (num(inv.igst) > 0) lines.push(['IGST', rs(num(inv.igst))]);
  if (num(inv.tcs) > 0) lines.push(['TCS', rs(num(inv.tcs))]);
  lines.push(['Invoice total', rs(num(inv.total)), true]);
  totalsBox(doc, lines);
  if (inv.isCancelled) {
    doc.fillColor('#DC3545').font('Helvetica-Bold').fontSize(28).text('CANCELLED', 40, doc.y + 10, { align: 'center' });
  }
  paragraph(doc, 'This is a computer-generated invoice. GST charged on tour operator services as per applicable notification.');
  footer(doc, company);
  return { buffer: await toBuffer(doc), filename: `${inv.number.replace(/\//g, '-')}.pdf` };
}

export async function receiptPdf(paymentId: string) {
  const p = await prisma.payment.findUnique({ where: { id: paymentId }, include: { booking: { include: { customer: true } }, receivedBy: true } });
  if (!p) throw notFound('Payment');
  const company = await getSetting('company');
  const doc = createDoc();
  header(doc, company, 'Payment Receipt', `${p.receiptNo}  ·  ${d(p.paidAt)}`);
  keyValueGrid(doc, [
    ['Received from', p.booking.customer.name],
    ['Booking', `${p.booking.code} – ${p.booking.title}`],
    ['Amount', rs(num(p.amount))],
    ['Mode', p.mode.replace(/_/g, ' ')],
    ['Reference / UTR', p.reference],
    ['Received by', p.receivedBy?.name],
    ['Booking total', rs(num(p.booking.totalAmount))],
    ['Balance after this payment', rs(num(p.booking.balanceAmount))],
  ]);
  if (p.isVoid) doc.fillColor('#DC3545').font('Helvetica-Bold').fontSize(28).text('VOID', { align: 'center' });
  paragraph(doc, 'Thank you for choosing TravelBit Holidays. Please keep this receipt for your records.');
  footer(doc, company);
  return { buffer: await toBuffer(doc), filename: `${p.receiptNo}.pdf` };
}

export async function voucherPdf(bookingId: string) {
  const b = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      customer: true,
      services: { include: { supplier: true }, orderBy: [{ serviceDate: 'asc' }, { dayNumber: 'asc' }] },
      travellers: { include: { traveller: true } },
      opsUser: true,
      quotation: true,
    },
  });
  if (!b) throw notFound('Booking');
  const company = await getSetting('company');
  const doc = createDoc();
  header(doc, company, 'Travel Voucher', `${b.code}  ·  ${d(b.startDate)} – ${d(b.endDate)}`);
  doc.fillColor(C.forest).font('Helvetica-Bold').fontSize(15).text(b.title);
  doc.moveDown(0.3);
  keyValueGrid(doc, [
    ['Lead guest', b.customer.name],
    ['Phone', b.customer.phone],
    ['Travellers', String(b.paxCount)],
    ['Pickup', [b.pickupPoint, b.pickupTime].filter(Boolean).join(' at ')],
    ['Operations contact', b.opsUser ? `${b.opsUser.name} ${b.opsUser.phone ?? ''}` : company.whatsapp],
    ['24/7 helpline', `${company.tollFree} / ${company.whatsapp}`],
    ['Emergency contact', [b.emergencyContactName, b.emergencyContactPhone].filter(Boolean).join(' ')],
    ['Departure', b.departureCity],
  ]);
  if (b.travellers.length) {
    eyebrow(doc, 'Travellers');
    table(
      doc,
      [
        { label: 'Name', width: 170 },
        { label: 'Age', width: 50 },
        { label: 'Gender', width: 70 },
        { label: 'Meal', width: 90 },
        { label: 'Care notes', width: 135 },
      ],
      b.travellers.map(({ traveller: t }) => [t.name, t.age ? String(t.age) : '', t.gender || '', t.mealPreference || '', t.medicalNotes || '']),
    );
  }
  eyebrow(doc, 'Confirmed services', C.saffronDark);
  table(
    doc,
    [
      { label: 'Date', width: 70 },
      { label: 'Service', width: 80 },
      { label: 'Details', width: 200 },
      { label: 'Supplier', width: 95 },
      { label: 'Conf. no.', width: 70 },
    ],
    b.services
      .filter((s) => s.status !== 'CANCELLED')
      .map((s) => [
        d(s.serviceDate),
        SERVICE_LABEL[s.type] || s.type,
        [s.description, s.slotTime && `Slot ${s.slotTime}`, s.driverName && `Driver ${s.driverName} ${s.driverPhone ?? ''}`, s.vehicleNo && `Vehicle ${s.vehicleNo}`]
          .filter(Boolean)
          .join(' · '),
        s.supplier ? `${s.supplier.name}${s.supplier.phone ? ' ' + s.supplier.phone : ''}` : '',
        s.confirmationNo || s.status,
      ]),
  );
  eyebrow(doc, 'Important for your yatra');
  bullets(doc, [
    'Carry original photo ID for every traveller (mandatory for Char Dham registration, helicopter and darshan passes).',
    'Char Dham yatra registration (registrationandtouristcare.uk.gov.in) is mandatory for each pilgrim.',
    'Keep warm clothing, rain gear and personal medicines. Senior travellers should carry a medical fitness note.',
    'Mountain routes can close due to weather or landslides – your concierge will re-plan with you.',
  ]);
  footer(doc, company);
  return { buffer: await toBuffer(doc), filename: `${b.code}-voucher.pdf` };
}

export async function manifestPdf(date: Date) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const bookings = await prisma.booking.findMany({
    where: { startDate: start, status: { notIn: ['CANCELLED', 'REFUNDED'] }, deletedAt: null },
    include: { customer: true, services: { where: { type: 'TRANSPORT' } }, opsUser: true },
    orderBy: { pickupTime: 'asc' },
  });
  const company = await getSetting('company');
  const doc = createDoc();
  header(doc, company, 'Departure Manifest', d(start));
  table(
    doc,
    [
      { label: 'Booking', width: 75 },
      { label: 'Lead guest / phone', width: 120 },
      { label: 'Pax', width: 30, align: 'right' },
      { label: 'Tour', width: 110 },
      { label: 'Pickup', width: 95 },
      { label: 'Vehicle / driver', width: 85 },
    ],
    bookings.map((b) => {
      const t = b.services[0];
      return [
        b.code,
        `${b.customer.name}\n${b.customer.phone ?? ''}`,
        String(b.paxCount),
        b.title,
        [b.pickupPoint, b.pickupTime].filter(Boolean).join(' · '),
        t ? [t.vehicleNo, t.driverName, t.driverPhone].filter(Boolean).join('\n') : 'Not assigned',
      ];
    }),
  );
  doc.fillColor(C.muted).font('Helvetica').fontSize(9).text(`${bookings.length} departures · ${bookings.reduce((s, b) => s + b.paxCount, 0)} travellers`);
  footer(doc, company);
  return { buffer: await toBuffer(doc), filename: `manifest-${start.toISOString().slice(0, 10)}.pdf` };
}
