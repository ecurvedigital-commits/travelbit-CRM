/**
 * Pricing maths for quotations, cancellations and booking balances.
 * Pure functions – covered by tests/unit/pricing.test.ts.
 *
 * Quotation order of operations:
 *   1. line sell = unitSell (or unitCost × (1 + markup%) when no sell price given) × qty
 *   2. discount on subtotal sell (percent or flat, never more than the subtotal)
 *   3. taxable = subtotal sell − discount
 *   4. GST on taxable (default 5% for tour packages)
 *   5. TCS on (taxable + GST) for international packages, when enabled
 *   6. grand total = taxable + GST + TCS;   margin = taxable − subtotal cost
 */
import { round2 } from '../lib/money';

export interface PricingItemInput {
  quantity?: number;
  unitCost?: number;
  unitSell?: number | null;
}

export interface PricingInput {
  items: PricingItemInput[];
  markupPct?: number;
  discountType?: 'NONE' | 'PERCENT' | 'FLAT';
  discountValue?: number;
  gstPct?: number;
  tcsPct?: number;
  isInternational?: boolean;
  applyTcs?: boolean;
}

export interface PricedItem {
  quantity: number;
  unitCost: number;
  unitSell: number;
  totalCost: number;
  totalSell: number;
}

export interface PricingResult {
  items: PricedItem[];
  subtotalCost: number;
  subtotalSell: number;
  discountAmount: number;
  discountPct: number;
  taxableAmount: number;
  gstAmount: number;
  tcsAmount: number;
  tcsPct: number;
  grandTotal: number;
  marginAmount: number;
  marginPct: number;
}

export function calculateQuotation(input: PricingInput): PricingResult {
  const markup = Math.max(0, input.markupPct ?? 0);
  const items = input.items.map((it) => {
    const quantity = Math.max(0, it.quantity ?? 1);
    const unitCost = Math.max(0, it.unitCost ?? 0);
    const unitSell =
      it.unitSell !== undefined && it.unitSell !== null && it.unitSell > 0 ? it.unitSell : round2(unitCost * (1 + markup / 100));
    return { quantity, unitCost, unitSell, totalCost: round2(unitCost * quantity), totalSell: round2(unitSell * quantity) };
  });

  const subtotalCost = round2(items.reduce((s, i) => s + i.totalCost, 0));
  const subtotalSell = round2(items.reduce((s, i) => s + i.totalSell, 0));

  let discountAmount = 0;
  const dv = Math.max(0, input.discountValue ?? 0);
  if (input.discountType === 'PERCENT') discountAmount = round2((subtotalSell * Math.min(dv, 100)) / 100);
  else if (input.discountType === 'FLAT') discountAmount = round2(Math.min(dv, subtotalSell));
  const discountPct = subtotalSell > 0 ? round2((discountAmount / subtotalSell) * 100) : 0;

  const taxableAmount = round2(subtotalSell - discountAmount);
  const gstAmount = round2((taxableAmount * Math.max(0, input.gstPct ?? 0)) / 100);
  const tcsPct = input.isInternational && input.applyTcs !== false ? Math.max(0, input.tcsPct ?? 0) : 0;
  const tcsAmount = round2(((taxableAmount + gstAmount) * tcsPct) / 100);
  const grandTotal = round2(taxableAmount + gstAmount + tcsAmount);
  const marginAmount = round2(taxableAmount - subtotalCost);
  const marginPct = taxableAmount > 0 ? round2((marginAmount / taxableAmount) * 100) : 0;

  return { items, subtotalCost, subtotalSell, discountAmount, discountPct, taxableAmount, gstAmount, tcsAmount, tcsPct, grandTotal, marginAmount, marginPct };
}

/** True when the discount needs Sales Manager approval. */
export const needsDiscountApproval = (discountPct: number, limitPct: number) => discountPct > limitPct;

export interface CancellationSlab {
  minDaysBefore: number;
  chargePct: number;
}

/** Picks the slab for the days remaining before departure (slabs sorted by minDaysBefore desc). */
export function calculateCancellation(
  totalAmount: number,
  paidAmount: number,
  startDate: Date,
  slabs: CancellationSlab[],
  nonRefundable = 0,
  cancelDate = new Date(),
) {
  const dayMs = 86_400_000;
  const start = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate());
  const today = Date.UTC(cancelDate.getUTCFullYear(), cancelDate.getUTCMonth(), cancelDate.getUTCDate());
  const daysBefore = Math.floor((start - today) / dayMs);
  const sorted = [...slabs].sort((a, b) => b.minDaysBefore - a.minDaysBefore);
  const slab = sorted.find((s) => daysBefore >= s.minDaysBefore) ?? { minDaysBefore: 0, chargePct: 100 };
  const pctCharge = round2((totalAmount * slab.chargePct) / 100);
  const charge = round2(Math.min(totalAmount, Math.max(pctCharge, nonRefundable)));
  const refundable = round2(Math.max(0, paidAmount - charge));
  return { daysBefore, chargePct: slab.chargePct, charge, refundable };
}

export type PayState = 'UNPAID' | 'PARTIALLY_PAID' | 'FULLY_PAID' | 'REFUNDED';

/** Booking money state from its payments and refunds. */
export function bookingBalance(totalAmount: number, payments: { amount: number; isVoid?: boolean }[], refunds: { amount: number; status: string }[] = []) {
  const paid = round2(payments.filter((p) => !p.isVoid).reduce((s, p) => s + p.amount, 0));
  const refunded = round2(refunds.filter((r) => r.status === 'PROCESSED').reduce((s, r) => s + r.amount, 0));
  const netPaid = round2(paid - refunded);
  const balance = round2(Math.max(0, totalAmount - netPaid));
  let paymentStatus: PayState = 'UNPAID';
  if (refunded > 0 && netPaid <= 0) paymentStatus = 'REFUNDED';
  else if (netPaid >= totalAmount && totalAmount > 0) paymentStatus = 'FULLY_PAID';
  else if (netPaid > 0) paymentStatus = 'PARTIALLY_PAID';
  return { paid, refunded, netPaid, balance, paymentStatus };
}

/** GST split: CGST+SGST when the customer is in the company's state, otherwise IGST. */
export function gstSplit(taxable: number, gstPct: number, intraState: boolean) {
  const gst = round2((taxable * gstPct) / 100);
  if (intraState) {
    const half = round2(gst / 2);
    return { cgst: half, sgst: round2(gst - half), igst: 0, gst };
  }
  return { cgst: 0, sgst: 0, igst: gst, gst };
}
