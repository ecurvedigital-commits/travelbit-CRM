import { describe, it, expect } from 'vitest';
import { normaliseSubmission, parseTravellers, parseTravelDate, detectDestination, destinationFromUrl, parsePackageType } from '../../src/services/formMapping';
import { WEBSITE_PAYLOADS } from '../fixtures/websitePayloads';

describe('website form payloads → normalised enquiry', () => {
  it('Home "Get a quote on WhatsApp" (heroLeadForm)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.heroLeadForm, { formKey: 'heroLeadForm' });
    expect(n.kind).toBe('ENQUIRY');
    expect(n.phoneRaw).toBe('98765 43210');
    expect(n.packageInterest).toBe('Char Dham Yatra');
    expect(n.destinationSlug).toBe('char-dham');
  });

  it('"Help me choose" is not stored as a package', () => {
    const n = normaliseSubmission({ phone: '9876543210', package: 'Help me choose' }, { formKey: 'heroLeadForm' });
    expect(n.packageInterest).toBeUndefined();
    expect(n.destinationSlug).toBeUndefined();
  });

  it('Home hero search is search intent, not an enquiry', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.holidifyHeroSearchForm, { formKey: 'holidifyHeroSearchForm' });
    expect(n.kind).toBe('SEARCH_INTENT');
    expect(n.durationText).toBe('4-6 days');
    expect(n.destinationSlug).toBe('kashmir');
  });

  it('Quick Tour Inquiry (landingBookingForm → api/enquiry.php fields)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.landingBookingForm, { formKey: 'landingBookingForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', name: 'Ramesh Sharma', email: 'ramesh@example.com', groupSize: 'FAMILY_3_4', paxCount: 3, destinationSlug: 'char-dham' });
    expect(n.travelDateText).toBe('May 2026 or 15th June');
    expect(n.travelMonth).toBe('2026-05');
    expect(n.travelDate).toBeUndefined(); // ambiguous text keeps month only
    expect(n.specialRequirements).toContain('Kedarnath helicopter');
  });

  it('Booking page form uses the same mapping', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.bookingPageForm, { formKey: 'bookingPageForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', groupSize: 'LARGE_9_PLUS', paxCount: 9, destinationSlug: 'uttarakhand' });
  });

  it('Plan-My-Trip modal', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.planMyTripForm, { formKey: 'planMyTripForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', name: 'Anita Rao', groupSize: 'COUPLE', paxCount: 2, travelMonth: '2026-10' });
  });

  it('Welcome popup (phone + destination only)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.welcomePopupForm, { formKey: 'welcomePopupForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', destinationSlug: 'himachal' });
  });

  it('Contact page form', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.contactPageForm, { formKey: 'contactPageForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', name: 'Vikram Singh', packageInterest: 'Kerala holiday', destinationSlug: 'kerala' });
    expect(n.specialRequirements).toContain('houseboat');
  });

  it('Char Dham enquiry (Web3Forms field names: person, dateoftravel, requirement)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.chardhamEnquiryForm, { formKey: 'chardhamEnquiryForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', destinationSlug: 'char-dham', paxCount: 6, groupSize: 'GROUP_5_8' });
    expect(n.travelDate?.toISOString().slice(0, 10)).toBe('2026-05-20');
    expect(n.specialRequirements).toContain('Ex Delhi');
  });

  it('Char Dham search (yatra type, departure city, month, group)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.chardhamSearchForm, { formKey: 'chardhamSearchForm' });
    expect(n).toMatchObject({ kind: 'SEARCH_INTENT', destinationSlug: 'char-dham', groupSize: 'SENIOR_GROUP', departureCity: 'Haridwar/Rishikesh' });
  });

  it('Kashmir quote modal (travelers, travelDate, departureCity)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.kashmirQuoteForm, { formKey: 'kashmirQuoteForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', destinationSlug: 'kashmir', groupSize: 'FAMILY_WITH_SENIORS', departureCity: 'Mumbai' });
  });

  it('Himachal and Uttarakhand quote modals', () => {
    expect(normaliseSubmission(WEBSITE_PAYLOADS.himachalQuoteForm, { formKey: 'himachalQuoteForm' })).toMatchObject({ destinationSlug: 'himachal', groupSize: 'FRIENDS_6_PLUS' });
    expect(normaliseSubmission(WEBSITE_PAYLOADS.uttarakhandQuoteForm, { formKey: 'uttarakhandQuoteForm' })).toMatchObject({ destinationSlug: 'uttarakhand', groupSize: 'SOLO', paxCount: 1 });
  });

  it('Kashmir search (region, season, traveller type)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.kashmirSearchForm, { formKey: 'kashmirSearchForm' });
    expect(n).toMatchObject({ kind: 'SEARCH_INTENT', destinationSlug: 'kashmir', season: 'Apr–May Tulip' });
  });

  it('Thailand quick quote (package + phone)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.thailandQuickQuote, { formKey: 'thailandQuickQuote' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', destinationSlug: 'thailand', packageInterest: 'Phuket & Krabi (6N/7D)' });
  });

  it('Ayodhya "Get Quote" (10-digit mobile only)', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.ayodhyaQuoteForm, { formKey: 'ayodhyaQuoteForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', destinationSlug: 'ayodhya', phoneRaw: '9123456780' });
  });

  it('Tours "Plan Trip" without contact is search intent; package type parsed', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.toursPlanTripForm, { formKey: 'toursPlanTripForm' });
    expect(n.kind).toBe('SEARCH_INTENT');
    expect(n.packageTypePref).toBe('VIP Darshan');
  });

  it('Services "Plan Trip" with a phone is an enquiry', () => {
    const n = normaliseSubmission(WEBSITE_PAYLOADS.servicesPlanTripForm, { formKey: 'servicesPlanTripForm' });
    expect(n).toMatchObject({ kind: 'ENQUIRY', hotelCategory: 'LUXURY_4_STAR', destinationSlug: 'uttarakhand' });
  });

  it('Newsletter → subscriber', () => {
    expect(normaliseSubmission(WEBSITE_PAYLOADS.newsletterForm, { formKey: 'newsletterForm' })).toMatchObject({ kind: 'NEWSLETTER', email: 'reader@example.com' });
  });

  it('WhatsApp button click → stub with package name', () => {
    expect(normaliseSubmission(WEBSITE_PAYLOADS.whatsappClick, { formKey: 'whatsappClick' })).toMatchObject({ kind: 'WHATSAPP_CLICK', packageInterest: 'Kedarnath Yatra', destinationSlug: 'char-dham' });
  });

  it('custom field map from Settings overrides aliases', () => {
    const n = normaliseSubmission({ cust_mob: '9876543210', cust_nm: 'Test', yatra: 'Do Dham' }, { formKey: 'newForm', fieldMap: { cust_mob: 'phone', cust_nm: 'name', yatra: 'package' } });
    expect(n).toMatchObject({ kind: 'ENQUIRY', phoneRaw: '9876543210', name: 'Test', packageInterest: 'Do Dham', destinationSlug: 'char-dham' });
  });

  it('meta fields (utm, gclid, honeypot) are not copied into extra', () => {
    const n = normaliseSubmission({ phone: '9876543210', utm_source: 'google', gclid: 'abc', _hp: '' }, { formKey: 'x' });
    expect(n.extra).toEqual({ phone: '9876543210' });
  });
});

describe('parsers', () => {
  it.each([
    ['1 Person', 'SOLO', 1],
    ['2 Adults (Couple)', 'COUPLE', 2],
    ['3–4 (Family)', 'FAMILY_3_4', 3],
    ['5–8 (Group/Innova)', 'GROUP_5_8', 5],
    ['9+ (Tempo/Large group)', 'LARGE_9_PLUS', 9],
    ['Group 8+', 'LARGE_9_PLUS', 8],
    ['Family 4–6', 'FAMILY_3_4', 4],
    ['Friends 6+', 'FRIENDS_6_PLUS', 6],
    ['Solo', 'SOLO', 1],
    ['12', 'LARGE_9_PLUS', 12],
  ])('travellers "%s" → %s', (input, bucket, pax) => {
    expect(parseTravellers(input)).toMatchObject({ groupSize: bucket, paxCount: pax });
  });

  it('family with seniors / kids have no fixed head-count', () => {
    expect(parseTravellers('Family with seniors')).toEqual({ groupSize: 'FAMILY_WITH_SENIORS', seniors: 1 });
    expect(parseTravellers('Family with kids')).toEqual({ groupSize: 'FAMILY_WITH_KIDS' });
  });

  it('travel dates', () => {
    const now = new Date(Date.UTC(2026, 11, 5));
    expect(parseTravelDate('2026-05-15', now).travelDate?.toISOString().slice(0, 10)).toBe('2026-05-15');
    expect(parseTravelDate('15/06/2027', now).travelMonth).toBe('2027-06');
    expect(parseTravelDate('2027-05', now)).toEqual({ travelMonth: '2027-05' });
    expect(parseTravelDate('May 2027', now)).toEqual({ travelMonth: '2027-05' });
    expect(parseTravelDate('15th June', now).travelDate?.toISOString().slice(0, 10)).toBe('2027-06-15');
    expect(parseTravelDate('next year sometime', now)).toEqual({});
  });

  it('destination detection', () => {
    expect(detectDestination('Kedarnath helicopter')).toBe('char-dham');
    expect(detectDestination('Gulmarg gondola')).toBe('kashmir');
    expect(detectDestination('Nainital lake')).toBe('uttarakhand');
    expect(destinationFromUrl('https://travelbitholidays.co/chardham/?utm=x')).toBe('char-dham');
  });

  it('package type → hotel category', () => {
    expect(parsePackageType('Deluxe 3-Star')).toEqual({ hotelCategory: 'DELUXE_3_STAR', packageTypePref: 'Deluxe 3-Star' });
    expect(parsePackageType('VIP Darshan')).toEqual({ packageTypePref: 'VIP Darshan' });
  });
});
