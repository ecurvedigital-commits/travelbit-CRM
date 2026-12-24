/**
 * Once-a-day work without trusting setInterval: every few minutes the scheduler enqueues
 * `daily:<scan>:<IST date>` once the IST clock passes the scan's time. The UNIQUE key makes
 * the scan run exactly once per date – across restarts, redeploys, idle-sleep wake-ups and
 * multiple instances. A scan whose time passed long ago (server was down) is skipped.
 */
import { getSetting } from '../../lib/settings';
import { enqueueScheduledAction } from './queue';
import { registerJob } from './registry';
import { kickWorker, runActionNow } from './worker';
import { IST, parseHHMM, zonedParts } from './time';
import type { JobOutcome } from './types';

export interface DailyScan {
  name: string;
  /** HH:MM IST, or a function reading it from settings */
  time: string | (() => Promise<string | null>);
  /** how late (minutes) the scan may still start */
  graceMinutes?: number;
  run: () => Promise<string | void>;
  /** internal reports that run even when automations are switched off (e.g. owner lead report) */
  always?: boolean;
}
const scans = new Map<string, DailyScan>();
export const registerDailyScan = (s: DailyScan) => scans.set(s.name, s);

export async function scheduleDailyScans(now = new Date()) {
  const a = await getSetting('automation');
  const p = zonedParts(now, a.officeHours.timezone || IST);
  let n = 0;
  for (const s of scans.values()) {
    if (!a.enabled && !s.always) continue;
    const t = typeof s.time === 'string' ? s.time : await s.time();
    if (!t) continue;
    const late = p.minutes - parseHHMM(t);
    if (late < 0 || late > (s.graceMinutes ?? 12 * 60)) continue;
    const { created, action } = await enqueueScheduledAction({ key: `daily:${s.name}:${p.dateKey}`, actionType: 'DAILY_SCAN', entityType: 'System', entityId: s.name, payload: { trigger: 'SCHEDULED_DAILY', scan: s.name, date: p.dateKey }, maxAttempts: 2 });
    if (!created) continue;
    n++;
    // the worker is idle while automations are off, so run an always-on report directly
    if (!a.enabled && action) await runActionNow(action.id);
  }
  if (n) kickWorker();
  return n;
}

registerJob('DAILY_SCAN', async (sa): Promise<JobOutcome> => {
  const p = sa.payload as { scan: string; date: string };
  const s = scans.get(p.scan);
  if (!s) return { status: 'SKIPPED', summary: `Unknown daily scan ${p.scan}`, trigger: 'SCHEDULED_DAILY' };
  const out = await s.run();
  return { status: 'SUCCESS', summary: `Daily ${p.scan} (${p.date})${out ? `: ${out}` : ''}`, trigger: 'SCHEDULED_DAILY' };
});
