/**
 * ⚠️  DEMO DATA ONLY – never run against production.
 * Adds sample staff, customers, enquiries, quotations, bookings and payments so
 * the dashboard and reports have something to show during training.
 * Every demo record is identifiable: staff emails end in @demo.travelbit.local,
 * customers carry the tag "DEMO".  Remove with:  npm run db:seed:demo -- --remove
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient, type Channel, type EnquirySource, type EnquiryStatus, type GroupSize, type RoleKey } from '@prisma/client';

const prisma = new PrismaClient();
const DEMO_DOMAIN = '@demo.travelbit.local';

if (process.env.NODE_ENV === 'production' && !process.argv.includes('--i-know-this-is-production')) {
  console.error('Refusing to load demo data with NODE_ENV=production.');
  process.exit(1);
}

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000 - Math.floor(rand() * 8) * 3_600_000);

async function remove() {
  const customers = await prisma.customer.findMany({ where: { tags: { has: 'DEMO' } }, select: { id: true } });
  const ids = customers.map((c) => c.id);
  const bookings = await prisma.booking.findMany({ where: { customerId: { in: ids } }, select: { id: true } });
  const bIds = bookings.map((b) => b.id);
  const enquiries = await prisma.enquiry.findMany({ where: { customerId: { in: ids } }, select: { id: true } });
  const eIds = enquiries.map((e) => e.id);
  await prisma.$transaction([
    prisma.payment.deleteMany({ where: { bookingId: { in: bIds } } }),
    prisma.refund.deleteMany({ where: { bookingId: { in: bIds } } }),
    prisma.invoice.deleteMany({ where: { bookingId: { in: bIds } } }),
    prisma.supplierPayable.deleteMany({ where: { bookingId: { in: bIds } } }),
    prisma.review.deleteMany({ where: { bookingId: { in: bIds } } }),
    prisma.activity.deleteMany({ where: { OR: [{ bookingId: { in: bIds } }, { enquiryId: { in: eIds } }, { customerId: { in: ids } }] } }),
    prisma.followUp.deleteMany({ where: { OR: [{ bookingId: { in: bIds } }, { enquiryId: { in: eIds } }] } }),
    prisma.bookingService.deleteMany({ where: { bookingId: { in: bIds } } }),
    prisma.bookingTraveller.deleteMany({ where: { bookingId: { in: bIds } } }),
    prisma.booking.deleteMany({ where: { id: { in: bIds } } }),
    prisma.agentQuote.deleteMany({ where: { enquiryId: { in: eIds } } }),
    prisma.enquiryShare.deleteMany({ where: { enquiryId: { in: eIds } } }),
    prisma.quotation.deleteMany({ where: { enquiryId: { in: eIds } } }),
    prisma.enquiry.deleteMany({ where: { id: { in: eIds } } }),
    prisma.conversation.deleteMany({ where: { customerId: { in: ids } } }),
    prisma.traveller.deleteMany({ where: { customerId: { in: ids } } }),
    prisma.customer.deleteMany({ where: { id: { in: ids } } }),
    prisma.campaign.deleteMany({ where: { name: { startsWith: '[DEMO]' } } }),
    prisma.supplier.deleteMany({ where: { name: { startsWith: '[DEMO]' } } }),
  ]);
  const users = await prisma.user.findMany({ where: { email: { endsWith: DEMO_DOMAIN } }, select: { id: true, partnerAgentId: true } });
  await prisma.notification.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
  await prisma.refreshToken.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
  await prisma.partnerAgent.deleteMany({ where: { email: { endsWith: DEMO_DOMAIN } } });
  console.log(`Removed demo data (${ids.length} customers, ${users.length} users).`);
}

async function main() {
  if (process.argv.includes('--remove')) return remove();
  if (await prisma.user.findFirst({ where: { email: { endsWith: DEMO_DOMAIN } } })) {
    console.log('Demo data already loaded. Run with --remove first to reload.');
    return;
  }
  const pw = await bcrypt.hash('Demo@12345', 10);
  const role = async (k: RoleKey) => (await prisma.role.findUniqueOrThrow({ where: { key: k } })).id;
  const mk = async (name: string, k: RoleKey, extra: Record<string, unknown> = {}) =>
    prisma.user.create({ data: { name, email: `${name.split(' ')[0].toLowerCase()}${DEMO_DOMAIN}`, passwordHash: pw, roleId: await role(k), acceptsLeads: k === 'CONSULTANT', ...extra } });

  const dests = await prisma.destination.findMany();
  const charDham = dests.find((d) => d.slug === 'char-dham')!;
  const manager = await mk('Neha Kapoor', 'SALES_MANAGER');
  const consultants = [await mk('Amit Rawat', 'CONSULTANT', { specialities: [charDham.id] }), await mk('Pooja Negi', 'CONSULTANT'), await mk('Sahil Bisht', 'CONSULTANT')];
  const ops = await mk('Deepak Thapa', 'OPERATIONS', { phone: '+919000000001' });
  await mk('Ritu Arora', 'ACCOUNTS');
  const agent = await prisma.partnerAgent.create({ data: { companyName: '[DEMO] Himalayan Trails DMC', contactName: 'Karan Mehta', email: `karan${DEMO_DOMAIN}`, city: 'Dehradun', specialities: ['char-dham'] } });
  await prisma.user.create({ data: { name: 'Karan Mehta', email: `karan${DEMO_DOMAIN}`, passwordHash: pw, roleId: await role('PARTNER_AGENT'), partnerAgentId: agent.id, acceptsLeads: false } });

  const campaign = await prisma.campaign.create({ data: { name: '[DEMO] Char Dham 2027 – Search', platform: 'GOOGLE_ADS', utmCampaign: 'demo-chardham-2027', spend: 85000, startDate: daysAgo(90) } });
  await prisma.campaign.create({ data: { name: '[DEMO] Kashmir Tulip – Instagram', platform: 'INSTAGRAM', utmCampaign: 'demo-kashmir-tulip', spend: 32000, startDate: daysAgo(60) } });
  const hotel = await prisma.supplier.create({ data: { name: '[DEMO] Hotel Shivalik Guptkashi', type: 'HOTEL', city: 'Guptkashi', phone: '+919000000010' } });
  const cab = await prisma.supplier.create({ data: { name: '[DEMO] Doon Travels (Innova/Tempo)', type: 'TRANSPORT', city: 'Dehradun', phone: '+919000000011' } });
  const heli = await prisma.supplier.create({ data: { name: '[DEMO] Kedar Heli Services', type: 'HELICOPTER', city: 'Phata' } });

  const packages = await prisma.package.findMany({ where: { isActive: true }, include: { destination: true } });
  const names = ['Ramesh Sharma', 'Sunita Verma', 'Anil Gupta', 'Kavita Iyer', 'Rajesh Patel', 'Meena Joshi', 'Suresh Reddy', 'Priya Nair', 'Vikram Singh', 'Anjali Desai', 'Harish Chandra', 'Lata Kulkarni', 'Manoj Tiwari', 'Rekha Bansal', 'Gopal Krishnan', 'Neelam Saxena', 'Arjun Malhotra', 'Pooja Agarwal', 'Deepa Menon', 'Sanjay Mishra', 'Usha Pandey', 'Kiran Shah', 'Mohan Lal', 'Shalini Rao', 'Ashok Jain', 'Geeta Bhatt', 'Naveen Kumar', 'Sarita Devi', 'Rohit Khanna', 'Bhavna Trivedi'];
  const cities = ['Delhi', 'Mumbai', 'Ahmedabad', 'Pune', 'Bangalore', 'Kolkata', 'Jaipur', 'Lucknow', 'Indore', 'Surat'];
  const sources: EnquirySource[] = ['WEBSITE_FORM', 'WEBSITE_FORM', 'WEBSITE_FORM', 'WHATSAPP', 'CALL', 'GOOGLE_ADS', 'GOOGLE_ADS', 'INSTAGRAM', 'FACEBOOK', 'REFERRAL', 'WALK_IN'];
  const forms = ['landingBookingForm', 'heroLeadForm', 'chardhamEnquiryForm', 'kashmirQuoteForm', 'planMyTripForm', 'contactPageForm'];
  const statuses: EnquiryStatus[] = ['NEW', 'NEW', 'CONTACTED', 'REQUIREMENT_GATHERED', 'QUOTE_SENT', 'QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING', 'BOOKED', 'BOOKED', 'LOST', 'NOT_INTERESTED'];
  const groups: GroupSize[] = ['COUPLE', 'FAMILY_3_4', 'GROUP_5_8', 'FAMILY_WITH_SENIORS', 'SOLO', 'LARGE_9_PLUS'];
  let enq = 0;
  let bkg = 0;
  let rct = 0;
  const counter = async (key: string) => (await prisma.counter.upsert({ where: { key }, create: { key, value: 1 }, update: { value: { increment: 1 } } })).value;

  for (let i = 0; i < 60; i++) {
    const name = names[i % names.length];
    const phone = `+9198${String(70000000 + i * 7919).slice(0, 8)}`;
    const customer = await prisma.customer.upsert({
      where: { phone },
      create: { name, phone, whatsapp: phone, email: `${name.split(' ')[0].toLowerCase()}${i}@example.com`, city: pick(cities), tags: ['DEMO', ...(rand() > 0.6 ? ['Pilgrim'] : []), ...(rand() > 0.8 ? ['Senior Citizen'] : [])], marketingOptIn: rand() > 0.5 },
      update: {},
    });
    const pkg = rand() > 0.35 ? pick(packages.filter((p) => p.destination.slug === 'char-dham')) : pick(packages);
    const createdAt = daysAgo(Math.floor(rand() * 170));
    const status = pick(statuses);
    const source = pick(sources);
    const consultant = pkg.destinationId === charDham.id && rand() > 0.4 ? consultants[0] : pick(consultants);
    const group = pick(groups);
    const pax = { SOLO: 1, COUPLE: 2, FAMILY_3_4: 4, GROUP_5_8: 6, LARGE_9_PLUS: 12, FAMILY_WITH_SENIORS: 5 }[group as string] ?? 2;
    const responded = status !== 'NEW' || rand() > 0.5;
    const e = await prisma.enquiry.create({
      data: {
        code: `TB-ENQ-${String(await counter('enquiry')).padStart(6, '0')}`,
        customerId: customer.id,
        source,
        formId: source === 'WEBSITE_FORM' || source === 'GOOGLE_ADS' ? pick(forms) : null,
        formName: source === 'WEBSITE_FORM' || source === 'GOOGLE_ADS' ? 'Website form' : source.replace('_', ' '),
        sourcePageUrl: source === 'WEBSITE_FORM' ? `https://travelbitholidays.co/${pkg.destination.slug === 'char-dham' ? 'chardham' : pkg.destination.slug}/` : null,
        utmSource: source === 'GOOGLE_ADS' ? 'google' : source === 'INSTAGRAM' ? 'instagram' : null,
        utmMedium: source === 'GOOGLE_ADS' ? 'cpc' : null,
        utmCampaign: source === 'GOOGLE_ADS' ? 'demo-chardham-2027' : source === 'INSTAGRAM' ? 'demo-kashmir-tulip' : null,
        campaignId: source === 'GOOGLE_ADS' ? campaign.id : null,
        gclid: source === 'GOOGLE_ADS' ? `demo-gclid-${i}` : null,
        destinationId: pkg.destinationId,
        packageId: pkg.id,
        packageInterest: pkg.name,
        travelDateText: pick(['May 2027', 'June 2027', 'Mid September', 'October 2027', '15th May', 'Next month']),
        travelMonth: pick(['2027-05', '2027-06', '2027-09', '2027-10']),
        paxCount: pax,
        groupSize: group,
        adults: pax,
        departureCity: pick(['Ex-Delhi', 'Ex-Haridwar', 'Mumbai', 'Ahmedabad']),
        hotelCategory: pick(['STANDARD', 'DELUXE_3_STAR', 'LUXURY_4_STAR'] as const),
        specialRequirements: pick([null, 'VIP Darshan', 'Kedarnath helicopter', 'Senior citizen – ground floor room', 'Jain meals']),
        status,
        lostReason: status === 'LOST' ? pick(['PRICE_TOO_HIGH', 'BOOKED_ELSEWHERE', 'PLAN_POSTPONED', 'DARSHAN_UNAVAILABLE'] as const) : status === 'NOT_INTERESTED' ? 'NOT_REACHABLE' : null,
        assignedToId: consultant.id,
        assignedAt: createdAt,
        createdAt,
        lastActivityAt: createdAt,
        firstResponseAt: responded ? new Date(createdAt.getTime() + Math.floor(rand() * 90 + 3) * 60_000) : null,
        nextFollowUpAt: ['CONTACTED', 'QUOTE_SENT', 'NEGOTIATION'].includes(status) ? new Date(Date.now() + Math.floor(rand() * 5 - 2) * 86_400_000) : null,
      },
    });
    enq++;
    await prisma.activity.create({ data: { enquiryId: e.id, customerId: customer.id, type: 'CREATED', title: `Enquiry received via ${e.formName}`, createdAt } });
    if (e.nextFollowUpAt) await prisma.followUp.create({ data: { enquiryId: e.id, customerId: customer.id, type: pick(['CALL', 'WHATSAPP'] as const), dueAt: e.nextFollowUpAt, assignedToId: consultant.id, notes: 'Discuss quotation' } });

    if (['QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING', 'BOOKED'].includes(status)) {
      const pp = Number(pkg.startingPrice) || 14999;
      const sell = pp * pax;
      const cost = Math.round(sell * 0.8);
      const gst = Math.round(sell * 0.05);
      const quote = await prisma.quotation.create({
        data: {
          code: `TB-QT-${String(await counter('quotation')).padStart(6, '0')}`,
          version: 1,
          enquiryId: e.id,
          packageId: pkg.id,
          title: pkg.name,
          adults: pax,
          subtotalCost: cost,
          subtotalSell: sell,
          taxableAmount: sell,
          gstPct: 5,
          gstAmount: gst,
          grandTotal: sell + gst,
          marginAmount: sell - cost,
          status: status === 'BOOKED' ? 'ACCEPTED' : 'SENT',
          sentAt: new Date(createdAt.getTime() + 86_400_000),
          sentVia: ['WHATSAPP_MANUAL'],
          viewToken: `demo-${i}-${Math.floor(rand() * 1e9)}`,
          createdById: consultant.id,
          validUntil: new Date(Date.now() + 7 * 86_400_000),
          items: { create: [{ type: 'OTHER', description: `${pkg.name} – per person`, quantity: pax, unitCost: Math.round(cost / pax), unitSell: pp, totalCost: cost, totalSell: sell }] },
        },
      });
      if (status === 'BOOKED') {
        const start = new Date(Date.now() + Math.floor(rand() * 60 - 20) * 86_400_000);
        start.setUTCHours(0, 0, 0, 0);
        const end = new Date(start.getTime() + (pkg.nights || 3) * 86_400_000);
        const total = sell + gst;
        const paid = rand() > 0.4 ? total : Math.round(total * 0.25);
        const past = end < new Date();
        const b = await prisma.booking.create({
          data: {
            code: `TB-BKG-${String(await counter('booking')).padStart(6, '0')}`,
            enquiryId: e.id,
            quotationId: quote.id,
            customerId: customer.id,
            packageId: pkg.id,
            title: pkg.name,
            startDate: start,
            endDate: end,
            paxCount: pax,
            totalAmount: total,
            paidAmount: paid,
            balanceAmount: total - paid,
            costAmount: cost,
            status: past ? 'COMPLETED' : start <= new Date() ? 'ON_TRIP' : rand() > 0.5 ? 'VOUCHERED' : 'CONFIRMED',
            paymentStatus: paid >= total ? 'FULLY_PAID' : 'PARTIALLY_PAID',
            consultantId: consultant.id,
            opsUserId: ops.id,
            pickupPoint: pick(['Haridwar Railway Station', 'Dehradun Airport (Jolly Grant)', 'Delhi – Majnu Ka Tilla', 'Rishikesh Bus Stand']),
            pickupTime: pick(['06:00', '07:30', '09:00']),
            createdAt: new Date(createdAt.getTime() + 3 * 86_400_000),
          },
        });
        bkg++;
        const services = [
          { type: 'HOTEL' as const, description: 'Deluxe rooms, twin sharing', supplierId: hotel.id, status: 'CONFIRMED' as const, confirmationNo: `HS-${1000 + i}` },
          { type: 'TRANSPORT' as const, description: pax > 6 ? 'Tempo Traveller 12-seater' : 'Innova Crysta', supplierId: cab.id, status: 'CONFIRMED' as const, driverName: 'Mahesh', driverPhone: '+919000000020', vehicleNo: 'UK07 TA 1234' },
          ...(pkg.destinationId === charDham.id ? [{ type: 'HELICOPTER' as const, description: 'Phata → Kedarnath return', supplierId: heli.id, status: rand() > 0.5 ? ('CONFIRMED' as const) : ('REQUESTED' as const) }] : []),
          ...(pkg.destinationId === charDham.id ? [{ type: 'DARSHAN_PASS' as const, description: 'VIP darshan – Kedarnath', status: rand() > 0.5 ? ('CONFIRMED' as const) : ('PENDING' as const) }] : []),
        ];
        for (const s of services) await prisma.bookingService.create({ data: { ...s, bookingId: b.id, serviceDate: start, costAmount: Math.round(cost / services.length) } });
        const pays = paid >= total ? [Math.round(total * 0.25), total - Math.round(total * 0.25)] : [paid];
        for (const [k, amt] of pays.entries()) {
          await prisma.payment.create({
            data: { bookingId: b.id, amount: amt, mode: pick(['UPI', 'BANK_TRANSFER', 'CARD'] as const), reference: `DEMO-UTR-${i}-${k}`, paidAt: new Date(b.createdAt.getTime() + k * 10 * 86_400_000), receiptNo: `TB-RCT-${String(await counter('receipt')).padStart(6, '0')}` },
          });
          rct++;
        }
        await prisma.customer.update({ where: { id: customer.id }, data: { lifetimeValue: { increment: paid } } });
        if (past && rand() > 0.3) {
          const rating = pick([5, 5, 5, 4, 4, 3, 2]);
          await prisma.review.create({ data: { bookingId: b.id, customerId: customer.id, packageId: pkg.id, consultantId: consultant.id, token: `demo-review-${i}`, rating, comment: rating >= 4 ? 'Very well organised yatra, the driver was excellent.' : 'Hotel in Guptkashi was not as expected.', submittedAt: end, flagged: rating <= 3 } });
        }
      }
    }
  }
  console.log(`⚠️  DEMO data loaded: ${enq} enquiries, ${bkg} bookings, ${rct} payments.`);
  console.log(`   Demo logins (password Demo@12345): neha${DEMO_DOMAIN} (manager), amit${DEMO_DOMAIN} (consultant), deepak${DEMO_DOMAIN} (ops), ritu${DEMO_DOMAIN} (accounts), karan${DEMO_DOMAIN} (partner agent)`);
  void manager;
}

/**
 * Demo chat history for the Inbox / channel tabs: WhatsApp chats, outreach to Instagram and
 * Facebook leads, email threads, call logs and internal notes, some with unread replies.
 * Runs at the end of a full demo load, or on its own:  npm run db:seed:demo -- --chats
 * Customers that already have a conversation are skipped, so it is safe to run again.
 */
async function seedChats() {
  type Msg = { dir: 'INBOUND' | 'OUTBOUND' | 'INTERNAL'; ch: Channel; body: string; subject?: string; meta?: object };
  const customers = await prisma.customer.findMany({
    where: { tags: { has: 'DEMO' }, conversations: { none: {} }, enquiries: { some: { isStub: false, deletedAt: null } } },
    include: { enquiries: { where: { isStub: false, deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, include: { assignedTo: true, package: true } } },
    orderBy: { createdAt: 'desc' },
    take: 24,
  });
  if (!customers.length) {
    console.log('Demo chats: nothing to add (no demo customers without conversations).');
    return;
  }
  const fallbackAgent = await prisma.user.findFirst({ where: { email: { endsWith: DEMO_DOMAIN }, role: { key: 'CONSULTANT' } } });
  const months = ['March', 'April', 'May', 'June', 'October'];
  let convs = 0;
  let msgs = 0;

  for (const [i, c] of customers.entries()) {
    const e = c.enquiries[0];
    const agent = e.assignedTo ?? fallbackAgent;
    const first = c.name.split(' ')[0];
    const pkg = e.package?.name ?? e.packageInterest ?? 'Char Dham Yatra';
    const pax = e.paxCount ?? e.adults ?? 4;
    const month = months[i % months.length];
    const from = e.departureCity ?? c.city ?? 'Delhi';
    const unreadEnding = i % 3 === 0;
    const thread: Msg[] = [];

    switch (e.source) {
      case 'INSTAGRAM':
      case 'FACEBOOK':
      case 'META_LEAD_AD': {
        const where = e.source === 'INSTAGRAM' ? 'Instagram' : 'Facebook';
        thread.push(
          { dir: 'OUTBOUND', ch: 'WHATSAPP', body: `Namaste ${first} ji 🙏 This is ${agent?.name ?? 'TravelBit Holidays'} from TravelBit Holidays. We received your enquiry for ${pkg} through our ${where} page. When are you planning to travel?` },
          { dir: 'INBOUND', ch: 'WHATSAPP', body: `Hi! Yes, we saw your post on ${where}. Planning for ${month}, ${pax} people from ${from}.` },
          { dir: 'OUTBOUND', ch: 'WHATSAPP', body: `Wonderful. Would you like 3-star hotels or deluxe? And should we include a private vehicle for the whole trip?` },
        );
        if (unreadEnding) thread.push({ dir: 'INBOUND', ch: 'WHATSAPP', body: 'Deluxe please. Can you send the price per person? My parents (68 and 65) are also coming.' });
        else thread.push({ dir: 'INBOUND', ch: 'WHATSAPP', body: 'Standard is fine, private Innova please.' }, { dir: 'OUTBOUND', ch: 'WHATSAPP', body: `Noted 👍 I'm preparing your quotation for ${pkg} and will share the PDF here shortly.` });
        break;
      }
      case 'CALL':
      case 'MISSED_CALL':
        thread.push(
          { dir: 'INBOUND', ch: 'CALL', body: e.source === 'MISSED_CALL' ? 'Missed call on toll-free number' : `Inbound call (3m 12s) – asked about ${pkg} dates and road conditions`, meta: { duration: e.source === 'MISSED_CALL' ? 0 : 192, direction: 'INBOUND' } },
          { dir: 'OUTBOUND', ch: 'CALL', body: 'No answer' },
          { dir: 'OUTBOUND', ch: 'CALL', body: `Spoke to customer – ${pax} travellers in ${month}, budget around ₹45,000 per person. Wants the itinerary on WhatsApp.` },
          { dir: 'OUTBOUND', ch: 'WHATSAPP', body: `Namaste ${first} ji, as discussed on the call, here is the day-wise plan for ${pkg}. I'll send the final quotation once you confirm the hotel category.` },
        );
        if (unreadEnding) thread.push({ dir: 'INBOUND', ch: 'WHATSAPP', body: 'Thank you. Please call me after 6 pm today.' });
        break;
      case 'WEBSITE_FORM':
      case 'GOOGLE_ADS':
      case 'EMAIL':
        if (i % 2 === 0 && c.email) {
          thread.push(
            { dir: 'INBOUND', ch: 'EMAIL', subject: `Enquiry: ${pkg}`, body: `Dear TravelBit team,\n\nWe are a group of ${pax} planning ${pkg} in ${month}, starting from ${from}. Please share the itinerary and the cost per person with hotel options.\n\nRegards,\n${c.name}` },
            { dir: 'OUTBOUND', ch: 'EMAIL', subject: `Re: Enquiry: ${pkg}`, body: `Dear ${first} ji,\n\nThank you for writing to TravelBit Holidays. Please find a suggested ${pkg} itinerary below. The package starts at ₹38,500 per person (3-star, private vehicle, all permits).\n\nShall I prepare a detailed quotation for your dates?\n\nWarm regards,\n${agent?.name ?? 'TravelBit Holidays'}` },
          );
          if (unreadEnding) thread.push({ dir: 'INBOUND', ch: 'EMAIL', subject: `Re: Enquiry: ${pkg}`, body: 'Yes please, and could you add one extra night in Rishikesh?' });
          break;
        }
      // falls through: WhatsApp for the other half
      default:
        thread.push(
          { dir: 'INBOUND', ch: 'WHATSAPP', body: `Hello TravelBit Holidays, I am interested in ${pkg}. Please share pricing for ${pax} people.` },
          { dir: 'OUTBOUND', ch: 'WHATSAPP', body: `Namaste ${first} ji, thank you for contacting TravelBit Holidays 🙏 Which month are you planning, and from which city will you start?` },
          { dir: 'INBOUND', ch: 'WHATSAPP', body: `${month}, from ${from}.` },
          { dir: 'OUTBOUND', ch: 'WHATSAPP', body: `Great, ${month} is a lovely time. I'm sharing a quotation with 3-star hotels and a private vehicle shortly.` },
        );
        if (unreadEnding) thread.push({ dir: 'INBOUND', ch: 'WHATSAPP', body: 'Does the price include helicopter tickets for Kedarnath?' });
    }
    if (i % 4 === 1) thread.push({ dir: 'INTERNAL', ch: 'NOTE', body: `Prefers calls after 6 pm. ${pax > 4 ? 'Seniors in the group – check pony/palki availability.' : 'Price-sensitive, offer the standard package first.'}` });

    // Spread conversations over the last few days; messages a few minutes apart.
    const end = Date.now() - i * 3 * 3_600_000 - 20 * 60_000;
    const unreadByChannel = new Map<Channel, number>();
    let trailingInbound = true;
    for (let k = thread.length - 1; k >= 0; k--) {
      const m = thread[k];
      if (m.dir === 'INBOUND' && trailingInbound && unreadEnding) unreadByChannel.set(m.ch, (unreadByChannel.get(m.ch) ?? 0) + 1);
      else if (m.dir !== 'INTERNAL') trailingInbound = false;
    }
    const convIds = new Map<Channel, string>();
    for (const [k, m] of thread.entries()) {
      const at = new Date(end - (thread.length - 1 - k) * 7 * 60_000);
      let convId = convIds.get(m.ch);
      if (!convId) {
        const conv = await prisma.conversation.create({ data: { customerId: c.id, channel: m.ch, externalId: m.ch === 'EMAIL' ? c.email : m.ch === 'WHATSAPP' ? c.whatsapp ?? c.phone : null, assignedToId: agent?.id, unreadCount: unreadByChannel.get(m.ch) ?? 0, createdAt: at } });
        convId = conv.id;
        convIds.set(m.ch, convId);
        convs++;
      }
      const isLast = k === thread.length - 1;
      await prisma.message.create({
        data: {
          conversationId: convId,
          direction: m.dir,
          channel: m.ch,
          body: m.body,
          subject: m.subject,
          status: m.dir === 'INBOUND' ? 'RECEIVED' : m.ch === 'CALL' || m.ch === 'NOTE' ? 'LOGGED' : isLast ? 'DELIVERED' : 'READ',
          sentById: m.dir === 'INBOUND' ? null : agent?.id,
          meta: m.meta,
          createdAt: at,
        },
      });
      await prisma.conversation.update({ where: { id: convId }, data: { lastMessageAt: at } });
      msgs++;
    }
    if (thread.some((m) => m.dir !== 'INBOUND') && !e.firstResponseAt) await prisma.enquiry.update({ where: { id: e.id }, data: { firstResponseAt: new Date(end - (thread.length - 1) * 7 * 60_000) } });
  }
  console.log(`⚠️  DEMO chats added: ${convs} conversations, ${msgs} messages for ${customers.length} customers.`);
}

(process.argv.includes('--chats') ? seedChats() : main().then(() => (process.argv.includes('--remove') ? undefined : seedChats())))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
