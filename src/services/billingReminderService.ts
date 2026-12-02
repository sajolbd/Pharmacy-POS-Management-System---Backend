import { Types } from 'mongoose';
import { Subscription } from '../models/Subscription';
import { SubscriptionPlan } from '../models/SubscriptionPlan';
import { Tenant } from '../models/Tenant';
import { sendRenewalReminderEmail } from './emailService';
import { evaluateGracePeriod, getGracePeriodDays, isGraceEligible } from './gracePeriodService';

const DAY_MS = 86400000;

export async function runBillingRenewalReminders(options: {
  reminderWindowDays?: number;
  forceTenantId?: string;
} = {}) {
  const windowDays = options.reminderWindowDays ?? 7;
  const now = new Date();
  const windowEnd = new Date(now.getTime() + windowDays * DAY_MS);

  const subFilter: Record<string, unknown> = {
    planCode: { $ne: 'FREE' },
    status: { $in: ['ACTIVE', 'TRIAL', 'PAST_DUE'] },
  };
  if (options.forceTenantId && Types.ObjectId.isValid(options.forceTenantId)) {
    subFilter.tenantId = new Types.ObjectId(options.forceTenantId);
  } else {
    subFilter.currentPeriodEnd = { $lte: windowEnd };
  }

  const [subs, plans, graceDays] = await Promise.all([
    Subscription.find(subFilter).sort({ currentPeriodEnd: 1 }),
    SubscriptionPlan.find().lean(),
    getGracePeriodDays(),
  ]);
  const planMap = new Map(plans.map((p) => [p.code, p]));

  let remindersSent = 0;
  let expiredCount = 0;
  let graceStarted = 0;
  const details: Array<{
    tenantId: string;
    pharmacyName: string;
    email: string;
    amount: number;
    daysLeft: number;
    action: string;
    emailStatus: string;
  }> = [];

  for (const sub of subs) {
    const tenant = await Tenant.findById(sub.tenantId);
    if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') continue;
    // Only evaluate the tenant's active/latest subscription
    if (tenant.activeSubscriptionId && !tenant.activeSubscriptionId.equals(sub._id as Types.ObjectId)) {
      continue;
    }

    const plan = planMap.get(sub.planCode);
    const renewalAmount =
      sub.finalAmount > 0
        ? sub.finalAmount
        : sub.billingCycle === 'YEARLY'
          ? plan?.yearlyPrice || 0
          : plan?.monthlyPrice || 0;
    if (renewalAmount <= 0) continue;

    const daysLeft = Math.ceil((sub.currentPeriodEnd.getTime() - now.getTime()) / DAY_MS);
    const isForced = Boolean(options.forceTenantId);

    // 1. Period passed: paid plans enter grace (PAST_DUE) then lock (EXPIRED); trials lock at once
    let graceEndsAt: Date | undefined;
    let justLocked = false;
    if (daysLeft <= 0) {
      const grace = isGraceEligible(sub)
        ? evaluateGracePeriod(sub.currentPeriodEnd, graceDays, now)
        : null;
      graceEndsAt = grace?.graceEndsAt;
      if (grace?.state === 'GRACE') {
        if (sub.status !== 'PAST_DUE') {
          sub.status = 'PAST_DUE';
          await sub.save();
          graceStarted += 1;
        }
      } else if (sub.status !== 'EXPIRED') {
        sub.status = 'EXPIRED';
        tenant.status = 'PAST_DUE';
        await Promise.all([sub.save(), tenant.save()]);
        expiredCount += 1;
        justLocked = true;
      }
    }

    // 2. Skip if reminder was already sent recently for this same period (unless forced)
    const hoursSinceLast = sub.lastReminderSentAt
      ? (now.getTime() - sub.lastReminderSentAt.getTime()) / 3600000
      : 9999;

    const shouldSend =
      isForced ||
      justLocked ||
      // During grace: daily overdue notice; after lock: every 3 days
      (daysLeft <= 0 && hoursSinceLast >= (sub.status === 'PAST_DUE' ? 20 : 72)) ||
      (daysLeft > 0 && daysLeft <= windowDays && !sub.lastReminderSentAt) ||
      (daysLeft > 0 &&
        daysLeft <= 2 &&
        (sub.lastReminderDaysBefore === undefined || sub.lastReminderDaysBefore > 2) &&
        hoursSinceLast >= 36);

    if (!shouldSend) continue;

    const log = await sendRenewalReminderEmail({
      tenantId: tenant._id as Types.ObjectId,
      pharmacyName: tenant.name,
      ownerEmail: tenant.profile.email,
      planName: plan?.name || sub.planCode,
      billingCycle: sub.billingCycle,
      amount: renewalAmount,
      dueDate: sub.currentPeriodEnd,
      daysLeft,
      graceEndsAt: sub.status === 'PAST_DUE' ? graceEndsAt : undefined,
    });

    sub.lastReminderSentAt = now;
    sub.lastReminderDaysBefore = daysLeft;
    await sub.save();

    remindersSent += 1;
    details.push({
      tenantId: tenant._id.toString(),
      pharmacyName: tenant.name,
      email: tenant.profile.email,
      amount: renewalAmount,
      daysLeft,
      action:
        daysLeft > 0
          ? 'RENEWAL_REMINDER'
          : sub.status === 'PAST_DUE'
            ? 'GRACE_OVERDUE_NOTICE'
            : 'PAST_DUE_NOTICE',
      emailStatus: log.status,
    });
  }

  return {
    checked: subs.length,
    remindersSent,
    expiredCount,
    graceStarted,
    gracePeriodDays: graceDays,
    details,
  };
}

export async function getUpcomingRenewalQueue(withinDays = 14) {
  const now = new Date();
  const cutoff = new Date(now.getTime() + withinDays * DAY_MS);

  const [subs, plans, graceDays] = await Promise.all([
    Subscription.find({
      planCode: { $ne: 'FREE' },
      status: { $in: ['ACTIVE', 'TRIAL', 'PAST_DUE', 'EXPIRED'] },
      currentPeriodEnd: { $lte: cutoff },
    })
      .sort({ currentPeriodEnd: 1 })
      .lean(),
    SubscriptionPlan.find().lean(),
    getGracePeriodDays(),
  ]);

  const planMap = new Map(plans.map((p) => [p.code, p]));
  const tenantIds = subs.map((s) => s.tenantId);
  const tenants = await Tenant.find({ _id: { $in: tenantIds } }).lean();
  const tenantMap = new Map(tenants.map((t) => [t._id.toString(), t]));

  const queue = [];
  for (const sub of subs) {
    const tenant = tenantMap.get(sub.tenantId.toString());
    if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') continue;
    if (tenant.activeSubscriptionId && tenant.activeSubscriptionId.toString() !== sub._id.toString()) {
      continue;
    }
    const plan = planMap.get(sub.planCode);
    const amount =
      sub.finalAmount > 0
        ? sub.finalAmount
        : sub.billingCycle === 'YEARLY'
          ? plan?.yearlyPrice || 0
          : plan?.monthlyPrice || 0;
    const daysLeft = Math.ceil((new Date(sub.currentPeriodEnd).getTime() - now.getTime()) / DAY_MS);
    const graceEval = isGraceEligible(sub)
      ? evaluateGracePeriod(new Date(sub.currentPeriodEnd), graceDays, now)
      : null;
    const inGracePeriod = graceEval?.state === 'GRACE' && tenant.status !== 'PAST_DUE';

    queue.push({
      tenantId: tenant._id,
      tenantCode: tenant.tenantCode,
      pharmacyName: tenant.name,
      ownerEmail: tenant.profile.email,
      phone: tenant.profile.phone,
      tenantStatus: tenant.status,
      subscriptionStatus: sub.status,
      planCode: sub.planCode,
      planName: plan?.name || sub.planCode,
      billingCycle: sub.billingCycle,
      renewalAmount: amount,
      startDate: sub.currentPeriodStart || sub.startDate,
      dueDate: sub.currentPeriodEnd,
      daysLeft,
      inGracePeriod,
      graceEndsAt: inGracePeriod ? graceEval!.graceEndsAt : null,
      graceDaysLeft: inGracePeriod ? graceEval!.graceDaysLeft : 0,
      lastReminderSentAt: sub.lastReminderSentAt || null,
    });
  }

  return queue;
}
