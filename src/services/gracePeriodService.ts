import { PlatformSetting } from '../models/Platform';

const DAY_MS = 86400000;
export const DEFAULT_GRACE_PERIOD_DAYS = 5;
export const MAX_GRACE_PERIOD_DAYS = 30;
const SETTINGS_CACHE_TTL_MS = 60_000;

export type SubscriptionAccessState = 'ACTIVE' | 'GRACE' | 'LOCKED';

export interface GraceEvaluation {
  state: SubscriptionAccessState;
  graceEndsAt: Date;
  /** Whole days left before the account locks (0 when not in grace). */
  graceDaysLeft: number;
}

let cachedGraceDays: { value: number; fetchedAt: number } | null = null;

export function normalizeGraceDays(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return DEFAULT_GRACE_PERIOD_DAYS;
  return Math.min(MAX_GRACE_PERIOD_DAYS, Math.floor(num));
}

/** Reads Super Admin `subscriptionConfig.gracePeriodDays` (cached for 60s). */
export async function getGracePeriodDays(): Promise<number> {
  const nowMs = Date.now();
  if (cachedGraceDays && nowMs - cachedGraceDays.fetchedAt < SETTINGS_CACHE_TTL_MS) {
    return cachedGraceDays.value;
  }
  const settings = await PlatformSetting.findOne({ key: 'default' })
    .select('subscriptionConfig.gracePeriodDays')
    .lean();
  const value = normalizeGraceDays(
    settings?.subscriptionConfig?.gracePeriodDays ?? DEFAULT_GRACE_PERIOD_DAYS
  );
  cachedGraceDays = { value, fetchedAt: nowMs };
  return value;
}

/** Call after Super Admin updates platform settings so the new value applies immediately. */
export function clearGracePeriodCache(): void {
  cachedGraceDays = null;
}

/**
 * Pure evaluation of where a paid subscription stands relative to its period end.
 * ACTIVE  -> still within the paid period
 * GRACE   -> period ended but still inside the grace window (usable, payment due)
 * LOCKED  -> grace window over (operations blocked until payment)
 */
export function evaluateGracePeriod(
  periodEnd: Date,
  graceDays: number,
  now: Date = new Date()
): GraceEvaluation {
  const endMs = new Date(periodEnd).getTime();
  const graceEndsAt = new Date(endMs + graceDays * DAY_MS);

  if (now.getTime() <= endMs) {
    return { state: 'ACTIVE', graceEndsAt, graceDaysLeft: 0 };
  }
  if (now.getTime() < graceEndsAt.getTime()) {
    const graceDaysLeft = Math.max(1, Math.ceil((graceEndsAt.getTime() - now.getTime()) / DAY_MS));
    return { state: 'GRACE', graceEndsAt, graceDaysLeft };
  }
  return { state: 'LOCKED', graceEndsAt, graceDaysLeft: 0 };
}

/** Grace applies only to paid subscriptions (not FREE, not unpaid trials). */
export function isGraceEligible(sub: { planCode: string; status: string }): boolean {
  return sub.planCode !== 'FREE' && (sub.status === 'ACTIVE' || sub.status === 'PAST_DUE');
}
