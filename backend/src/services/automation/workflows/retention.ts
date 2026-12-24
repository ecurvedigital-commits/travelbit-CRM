/**
 * Phase 4 – retention: review routing (4–5★ → public review link, 1–3★ → manager),
 * referral codes, birthday / anniversary wishes and yatra season opening alerts.
 * Wishes, referral offers and launch alerts are MARKETING: they need marketingOptIn.
 */
import crypto from 'crypto';
import { prisma } from '../../../lib/prisma';
import { getSetting } from '../../../lib/settings';
import { enqueueScheduledAction } from '../queue';
import { registerAction, registerJob, registerWorkflow } from '../registry';
import { processEvent } from '../rulesEngine';
import { resolveChannels, sendForCtx } from '../actions';
import { registerDailyScan } from '../daily';
import { addDaysToKey, dateKey } from '../time';
import type { ExecCtx, JobOutcome } from '../types';

registerWorkflow('reviewInvite', async (_p, ctx) => {
  const a = await getSetting('automation');
  const link = a.reviews.googleReviewUrl || a.reviews.tripAdvisorUrl;
  if (!link) return { status: 'SKIPPED', summary: 'No Google / TripAdvisor review URL in Settings → Automations → Reviews' };
  if (!ctx.reviewId) return { status: 'SKIPPED', summary: 'No review' };
  const rv = await prisma.review.findUnique({ where: { id: ctx.reviewId }, select: { externalReviewSentAt: true } });
  if (rv?.externalReviewSentAt) return { status: 'SKIPPED', summary: 'Review invite already sent' };
  const out = await sendForCtx(ctx, { template: 'review_google_invite', channels: resolveChannels(['WHATSAPP', 'EMAIL'], ctx.facts.originChannel), category: 'SERVICE', extraVars: { reviewLink: link } });
  if (out.status === 'DONE') await prisma.review.update({ where: { id: ctx.reviewId }, data: { externalReviewSentAt: new Date() } });
  return out;
});

async function uniqueReferralCode(prefix: string) {
  for (let i = 0; i < 8; i++) {
    const code = `${prefix}${crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5)}`;
    if (!(await prisma.review.findFirst({ where: { referralCode: code }, select: { id: true } }))) return code;
  }
  return `${prefix}${Date.now().toString(36).toUpperCase()}`;
}

registerAction('GENERATE_REFERRAL', async (_p, ctx) => {
  const a = await getSetting('automation');
  if (!a.reviews.referralEnabled) return { status: 'SKIPPED', summary: 'Referral programme is off (Settings → Automations → Reviews)' };
  if (!ctx.reviewId) return { status: 'SKIPPED', summary: 'No review' };
  const rv = await prisma.review.findUnique({ where: { id: ctx.reviewId } });
  if (!rv) return { status: 'SKIPPED', summary: 'Review not found' };
  if (ctx.dryRun) return { status: 'DRY_RUN', summary: `Dry run: would create a referral code and send it in ${a.reviews.referralDelayDays} day(s)` };
  const code = rv.referralCode ?? (await uniqueReferralCode(a.reviews.referralCodePrefix || 'TBREF'));
  if (!rv.referralCode) await prisma.review.update({ where: { id: rv.id }, data: { referralCode: code } });
  const { created } = await enqueueScheduledAction({ key: `referral:${rv.id}`, actionType: 'REFERRAL_OFFER', entityType: 'Review', entityId: rv.id, runAt: new Date(Date.now() + Math.max(0, a.reviews.referralDelayDays) * 86_400_000), payload: { trigger: 'REVIEW_SUBMITTED', ctx: { entityType: 'Review', entityId: rv.id, reviewId: rv.id, bookingId: rv.bookingId, customerId: rv.customerId } } });
  return { status: 'DONE', summary: created ? `Referral code ${code} created; offer scheduled in ${a.reviews.referralDelayDays} day(s)` : `Referral code ${code} (offer already scheduled)` };
});

registerJob('REFERRAL_OFFER', async (sa, { dryRun }): Promise<JobOutcome> => {
  const p = sa.payload as unknown as { ctx: ExecCtx };
  const a = await getSetting('automation');
  if (!a.reviews.referralEnabled) return { status: 'SKIPPED', summary: 'Referral programme switched off', trigger: 'REVIEW_SUBMITTED' };
  const rv = await prisma.review.findUnique({ where: { id: sa.entityId } });
  if (!rv?.referralCode) return { status: 'SKIPPED', summary: 'No referral code', trigger: 'REVIEW_SUBMITTED' };
  if (rv.referralSentAt) return { status: 'SKIPPED', summary: 'Referral offer already sent', trigger: 'REVIEW_SUBMITTED' };
  const ctx: ExecCtx = { ...p.ctx, trigger: 'REVIEW_SUBMITTED', rule: { id: '', key: 'retention.referral', name: 'Referral offer', requireApproval: false }, dryRun, scheduledActionId: sa.id, idempotencyKey: sa.idempotencyKey, facts: {} };
  const offer = a.reviews.referralOfferText || 'Aapke dost ko unki pehli booking par special discount milega, aur aapko agli trip par bhi!';
  const out = await sendForCtx(ctx, { template: 'referral_offer', channels: ['WHATSAPP', 'EMAIL'], category: 'MARKETING', extraVars: { referralOffer: offer } });
  if (out.status === 'DONE') await prisma.review.update({ where: { id: rv.id }, data: { referralSentAt: new Date() } });
  return { status: out.status === 'DONE' ? 'SUCCESS' : out.status === 'DRY_RUN' ? 'DRY_RUN' : 'SKIPPED', summary: `Referral offer: ${out.summary}`, details: out.details, trigger: 'REVIEW_SUBMITTED' };
});

// ───────────── wishes & yatra launch (daily) ─────────────

export async function scanWishes(now = new Date()) {
  const a = await getSetting('automation');
  const today = dateKey(now, a.officeHours.timezone);
  const [, mm, dd] = today.split('-').map(Number);
  let n = 0;
  for (const kind of ['birthday', 'anniversary'] as const) {
    if (!(kind === 'birthday' ? a.wishes.birthdayEnabled : a.wishes.anniversaryEnabled)) continue;
    const col = kind === 'birthday' ? 'dob' : 'anniversary';
    // DATE columns: month/day match regardless of the year of birth
    const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id FROM "Customer" WHERE "deletedAt" IS NULL AND "marketingOptIn" = true AND "optOutAt" IS NULL AND "${col}" IS NOT NULL AND EXTRACT(MONTH FROM "${col}") = $1 AND EXTRACT(DAY FROM "${col}") = $2 LIMIT 2000`,
      mm,
      dd,
    );
    for (const c of rows) {
      await processEvent('SCHEDULED_DAILY', { entityType: 'Customer', entityId: c.id, customerId: c.id, dedupeKey: `${c.id}:${kind}:${today.slice(0, 4)}`, facts: { scan: kind } });
      n++;
    }
  }
  return `${n} wish(es)`;
}

export async function scanYatraLaunch(now = new Date()) {
  const a = await getSetting('automation');
  if (!a.wishes.yatraLaunchEnabled || !a.wishes.yatraOpenings.length) return 'yatra launch alerts off';
  const today = dateKey(now, a.officeHours.timezone);
  let n = 0;
  for (const o of a.wishes.yatraOpenings) {
    if (addDaysToKey(o.openingDate, -Math.max(1, a.wishes.yatraNoticeDays)) !== today) continue;
    const word = o.shrine.split(/\s+/)[0];
    const match = { OR: [{ packageInterest: { contains: word, mode: 'insensitive' as const } }, { packageInterest: { contains: 'dham', mode: 'insensitive' as const } }, { destination: { name: { contains: 'Uttarakhand', mode: 'insensitive' as const } } }] };
    const customers = await prisma.customer.findMany({
      where: { deletedAt: null, marketingOptIn: true, optOutAt: null, OR: [{ enquiries: { some: { deletedAt: null, ...match } } }, { bookings: { some: { deletedAt: null, title: { contains: word, mode: 'insensitive' } } } }] },
      select: { id: true },
      take: 2000,
    });
    const pretty = new Date(`${o.openingDate}T00:00:00.000Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'long' });
    for (const c of customers) {
      await processEvent('SCHEDULED_DAILY', { entityType: 'Customer', entityId: c.id, customerId: c.id, dedupeKey: `${c.id}:yatra:${o.shrine}:${o.openingDate}`, facts: { scan: 'yatra_launch', shrine: o.shrine, openingDate: pretty } });
      n++;
    }
  }
  return `${n} launch alert(s)`;
}

registerDailyScan({ name: 'wishes', time: '09:30', run: () => scanWishes() });
registerDailyScan({ name: 'yatra_launch', time: '11:00', run: () => scanYatraLaunch() });
