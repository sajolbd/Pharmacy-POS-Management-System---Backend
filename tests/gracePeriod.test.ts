import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRACE_PERIOD_DAYS,
  MAX_GRACE_PERIOD_DAYS,
  evaluateGracePeriod,
  isGraceEligible,
  normalizeGraceDays,
} from '../src/services/gracePeriodService';

const DAY = 86400000;

describe('gracePeriodService', () => {
  const periodEnd = new Date('2027-01-02T00:00:00.000Z');

  it('returns ACTIVE while the paid period has not ended', () => {
    const res = evaluateGracePeriod(periodEnd, 5, new Date(periodEnd.getTime() - DAY));
    expect(res.state).toBe('ACTIVE');
    expect(res.graceDaysLeft).toBe(0);
  });

  it('returns GRACE with remaining days after the period ends', () => {
    const res = evaluateGracePeriod(periodEnd, 5, new Date(periodEnd.getTime() + 2 * DAY));
    expect(res.state).toBe('GRACE');
    expect(res.graceDaysLeft).toBe(3);
    expect(res.graceEndsAt.toISOString()).toBe('2027-01-07T00:00:00.000Z');
  });

  it('returns LOCKED once the grace window is over', () => {
    const res = evaluateGracePeriod(periodEnd, 5, new Date(periodEnd.getTime() + 5 * DAY));
    expect(res.state).toBe('LOCKED');
  });

  it('locks immediately when grace is set to 0 days', () => {
    const res = evaluateGracePeriod(periodEnd, 0, new Date(periodEnd.getTime() + 1000));
    expect(res.state).toBe('LOCKED');
  });

  it('normalizes invalid and out-of-range grace values', () => {
    expect(normalizeGraceDays(undefined)).toBe(DEFAULT_GRACE_PERIOD_DAYS);
    expect(normalizeGraceDays(-3)).toBe(DEFAULT_GRACE_PERIOD_DAYS);
    expect(normalizeGraceDays('abc')).toBe(DEFAULT_GRACE_PERIOD_DAYS);
    expect(normalizeGraceDays(999)).toBe(MAX_GRACE_PERIOD_DAYS);
    expect(normalizeGraceDays(7.8)).toBe(7);
  });

  it('applies grace only to paid ACTIVE / PAST_DUE subscriptions', () => {
    expect(isGraceEligible({ planCode: 'BASIC', status: 'ACTIVE' })).toBe(true);
    expect(isGraceEligible({ planCode: 'BASIC', status: 'PAST_DUE' })).toBe(true);
    expect(isGraceEligible({ planCode: 'BASIC', status: 'TRIAL' })).toBe(false);
    expect(isGraceEligible({ planCode: 'FREE', status: 'ACTIVE' })).toBe(false);
    expect(isGraceEligible({ planCode: 'BASIC', status: 'EXPIRED' })).toBe(false);
  });
});
