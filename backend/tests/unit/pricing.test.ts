import { describe, it, expect } from 'vitest';
import { calculateQuotation, needsDiscountApproval, calculateCancellation, bookingBalance, gstSplit } from '../../src/services/pricing';
import { normalizePhone, waMeLink } from '../../src/lib/phone';
import { responseStats, pct, costPer, lakhs } from '../../src/services/reportMath';
import { financialYear } from '../../src/lib/codes';

describe('quotation totals', () => {
  it('sums lines, applies 5% GST, no TCS for domestic', () => {
    const r = calculateQuotation({
      items: [
        { quantity: 4, unitCost: 3000, unitSell: 4000 }, // hotel nights
        { quantity: 1, unitCost: 20000, unitSell: 26000 }, // Innova
        { quantity: 2, unitCost: 5500, unitSell: 6500 }, // helicopter
      ],
      gstPct: 5,
      tcsPct: 5,
      isInternational: false,
    });
    expect(r.subtotalCost).toBe(43000);
    expect(r.subtotalSell).toBe(55000);
    expect(r.taxableAmount).toBe(55000);
    expect(r.gstAmount).toBe(2750);
    expect(r.tcsAmount).toBe(0);
    expect(r.grandTotal).toBe(57750);
    expect(r.marginAmount).toBe(12000);
  });

  it('applies markup only to lines without a sell price', () => {
    const r = calculateQuotation({ items: [{ unitCost: 10000 }, { unitCost: 5000, unitSell: 5000 }], markupPct: 20, gstPct: 0 });
    expect(r.items[0].unitSell).toBe(12000);
    expect(r.items[1].unitSell).toBe(5000);
    expect(r.subtotalSell).toBe(17000);
  });

  it('percent discount → GST on discounted value', () => {
    const r = calculateQuotation({ items: [{ unitSell: 100000 }], discountType: 'PERCENT', discountValue: 12, gstPct: 5 });
    expect(r.discountAmount).toBe(12000);
    expect(r.discountPct).toBe(12);
    expect(r.taxableAmount).toBe(88000);
    expect(r.gstAmount).toBe(4400);
    expect(r.grandTotal).toBe(92400);
  });

  it('flat discount cannot exceed subtotal', () => {
    const r = calculateQuotation({ items: [{ unitSell: 5000 }], discountType: 'FLAT', discountValue: 9000, gstPct: 5 });
    expect(r.discountAmount).toBe(5000);
    expect(r.grandTotal).toBe(0);
  });

  it('TCS on (taxable + GST) for international packages', () => {
    const r = calculateQuotation({ items: [{ quantity: 2, unitSell: 50000 }], gstPct: 5, tcsPct: 5, isInternational: true });
    expect(r.gstAmount).toBe(5000);
    expect(r.tcsAmount).toBe(5250);
    expect(r.grandTotal).toBe(110250);
  });

  it('TCS can be switched off in settings', () => {
    expect(calculateQuotation({ items: [{ unitSell: 1000 }], tcsPct: 5, isInternational: true, applyTcs: false }).tcsAmount).toBe(0);
  });

  it('rounds to paise without float drift', () => {
    const r = calculateQuotation({ items: [{ quantity: 3, unitSell: 33.33 }], gstPct: 5 });
    expect(r.subtotalSell).toBe(99.99);
    expect(r.gstAmount).toBe(5);
    expect(r.grandTotal).toBe(104.99);
  });

  it('discount approval threshold', () => {
    expect(needsDiscountApproval(10, 10)).toBe(false);
    expect(needsDiscountApproval(10.01, 10)).toBe(true);
  });
});

describe('cancellation policy', () => {
  const slabs = [
    { minDaysBefore: 30, chargePct: 10 },
    { minDaysBefore: 15, chargePct: 25 },
    { minDaysBefore: 7, chargePct: 50 },
    { minDaysBefore: 0, chargePct: 100 },
  ];
  const start = new Date(Date.UTC(2027, 4, 31));
  it.each([
    [new Date(Date.UTC(2027, 3, 1)), 10, 10000, 40000],
    [new Date(Date.UTC(2027, 4, 10)), 25, 25000, 25000],
    [new Date(Date.UTC(2027, 4, 24)), 50, 50000, 0],
    [new Date(Date.UTC(2027, 4, 30)), 100, 100000, 0],
  ])('cancel on %s → %i%%', (when, pctCharge, charge, refundable) => {
    const r = calculateCancellation(100000, 50000, start, slabs, 0, when);
    expect(r.chargePct).toBe(pctCharge);
    expect(r.charge).toBe(charge);
    expect(r.refundable).toBe(refundable);
  });
  it('non-refundable components (helicopter, passes) are the minimum charge', () => {
    const r = calculateCancellation(100000, 100000, start, slabs, 18000, new Date(Date.UTC(2027, 3, 1)));
    expect(r.charge).toBe(18000);
    expect(r.refundable).toBe(82000);
  });
});

describe('booking balance', () => {
  it('partial, full, void and refunds', () => {
    expect(bookingBalance(50000, [{ amount: 12500 }])).toMatchObject({ paid: 12500, balance: 37500, paymentStatus: 'PARTIALLY_PAID' });
    expect(bookingBalance(50000, [{ amount: 12500 }, { amount: 37500 }])).toMatchObject({ balance: 0, paymentStatus: 'FULLY_PAID' });
    expect(bookingBalance(50000, [{ amount: 12500 }, { amount: 37500, isVoid: true }])).toMatchObject({ paid: 12500, paymentStatus: 'PARTIALLY_PAID' });
    expect(bookingBalance(50000, [], [])).toMatchObject({ paymentStatus: 'UNPAID', balance: 50000 });
    expect(bookingBalance(50000, [{ amount: 20000 }], [{ amount: 20000, status: 'PROCESSED' }])).toMatchObject({ netPaid: 0, paymentStatus: 'REFUNDED' });
    expect(bookingBalance(50000, [{ amount: 20000 }], [{ amount: 20000, status: 'PENDING' }])).toMatchObject({ netPaid: 20000 });
  });
});

describe('GST split', () => {
  it('intra-state CGST+SGST, inter-state IGST', () => {
    expect(gstSplit(10000, 5, true)).toEqual({ cgst: 250, sgst: 250, igst: 0, gst: 500 });
    expect(gstSplit(10000, 5, false)).toEqual({ cgst: 0, sgst: 0, igst: 500, gst: 500 });
    expect(gstSplit(333.33, 5, true).cgst + gstSplit(333.33, 5, true).sgst).toBe(16.67);
  });
});

describe('phone normalisation', () => {
  it.each([
    ['98765 43210', '+919876543210'],
    ['098765-43210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+66 81 234 5678', '+66812345678'],
    ['0091 98765 43210', '+919876543210'],
    ['12345', null],
    ['5876543210', null], // Indian mobiles start with 6–9
    ['', null],
  ])('%s → %s', (input, out) => expect(normalizePhone(input)).toBe(out));

  it('wa.me fallback link', () => {
    expect(waMeLink('+918750764165', 'Hello TravelBit')).toBe('https://wa.me/918750764165?text=Hello%20TravelBit');
  });
});

describe('report maths', () => {
  it('response SLA', () => {
    const t = (m: number) => new Date(Date.UTC(2026, 0, 1, 10, m));
    const s = responseStats(
      [
        { createdAt: t(0), firstResponseAt: t(5) },
        { createdAt: t(0), firstResponseAt: t(15) },
        { createdAt: t(0), firstResponseAt: t(45) },
        { createdAt: t(0), firstResponseAt: null },
      ],
      15,
    );
    expect(s).toMatchObject({ responded: 3, pending: 1, avgMinutes: 21.67, medianMinutes: 15, withinSla: 2, slaPct: 66.67 });
    expect(s.buckets['≤15 min']).toBe(2);
  });
  it('percentages, cost per, lakhs', () => {
    expect(pct(3, 12)).toBe(25);
    expect(pct(1, 0)).toBe(0);
    expect(costPer(50000, 40)).toBe(1250);
    expect(costPer(50000, 0)).toBeNull();
    expect(lakhs(1250000)).toBe('₹12.5 L');
    expect(lakhs(23000000)).toBe('₹2.3 Cr');
  });
  it('financial year for invoice numbering', () => {
    expect(financialYear(new Date(2027, 2, 31))).toBe('2026-27');
    expect(financialYear(new Date(2027, 3, 1))).toBe('2027-28');
  });
});
