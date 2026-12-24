/**
 * Rule-based lead score (0–100). Always available – Gemini, when configured, only refines it.
 * Tiers: ≥ 70 HOT, ≥ 40 WARM, otherwise COLD.
 */
import type { LeadTier } from '@prisma/client';

export interface ScoreInput {
  hasPhone: boolean;
  hasEmail: boolean;
  source?: string | null;
  hasDestinationOrPackage: boolean;
  /** days from today to the travel date (negative = past), null when unknown */
  daysToTravel: number | null;
  budget: number | null;
  pax: number | null;
  pastBookings: number;
  recentInbound: number;
  status?: string | null;
  intent?: string | null;
  urgency?: string | null;
}

export const tierFor = (score: number): LeadTier => (score >= 70 ? 'HOT' : score >= 40 ? 'WARM' : 'COLD');

export function ruleBasedLeadScore(i: ScoreInput): { score: number; tier: LeadTier; reasons: string[] } {
  let s = 20;
  const why: string[] = [];
  const add = (n: number, r: string) => {
    s += n;
    if (n) why.push(`${n > 0 ? '+' : ''}${n} ${r}`);
  };
  if (i.hasPhone) add(15, 'phone');
  if (i.hasEmail) add(5, 'email');
  if (i.hasDestinationOrPackage) add(10, 'destination/package known');
  if (i.daysToTravel !== null) {
    if (i.daysToTravel < 0) add(-10, 'travel date passed');
    else if (i.daysToTravel <= 30) add(15, 'travelling within 30 days');
    else if (i.daysToTravel <= 90) add(10, 'travelling within 90 days');
    else add(3, 'travel date set');
  }
  if (i.budget !== null && i.budget > 0) add(i.budget >= 100_000 ? 15 : i.budget >= 40_000 ? 10 : 5, 'budget shared');
  if (i.pax !== null) add(i.pax >= 9 ? 8 : i.pax >= 4 ? 5 : 0, 'group size');
  const src = (i.source || '').toUpperCase();
  if (src === 'REFERRAL' || src === 'PARTNER') add(10, 'referral');
  else if (['WHATSAPP', 'CALL', 'WALK_IN', 'MISSED_CALL'].includes(src)) add(5, 'direct contact');
  if (i.pastBookings > 0) add(10, 'repeat customer');
  if (i.recentInbound > 0) add(5, 'replied recently');
  if (['QUOTE_SENT', 'NEGOTIATION', 'ADVANCE_PENDING'].includes((i.status || '').toUpperCase())) add(5, 'in negotiation');
  if (i.intent === 'BOOKING') add(10, 'wants to book');
  else if (i.intent === 'PRICE_QUERY') add(5, 'asked for price');
  if (i.urgency === 'HIGH') add(5, 'urgent');
  const score = Math.max(0, Math.min(100, Math.round(s)));
  return { score, tier: tierFor(score), reasons: why };
}

/** Rule score blended with the AI score (AI cannot swing it by more than ±25). */
export function blendScores(rule: number, ai: number | null): number {
  if (ai === null || !Number.isFinite(ai)) return rule;
  const clampedAi = Math.max(rule - 25, Math.min(rule + 25, ai));
  return Math.max(0, Math.min(100, Math.round((rule + clampedAi) / 2)));
}

const RANK = { LOW: 0, MEDIUM: 1, HIGH: 2, URGENT: 3 } as const;
type P = keyof typeof RANK;
/** HOT may raise priority to HIGH; COLD may lower MEDIUM to LOW; URGENT/HIGH set by people are never lowered. */
export function priorityForTier(current: P, tier: LeadTier): P {
  if (current === 'URGENT') return current;
  if (tier === 'HOT') return RANK[current] < RANK.HIGH ? 'HIGH' : current;
  if (tier === 'COLD') return current === 'MEDIUM' ? 'LOW' : current;
  return current;
}
