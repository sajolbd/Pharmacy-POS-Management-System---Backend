import { Types } from 'mongoose';
import { Subscription } from '../models/Subscription';
import { SubscriptionPlan } from '../models/SubscriptionPlan';
import { Tenant } from '../models/Tenant';
import { sendRenewalReminderEmail } from './emailService';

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

  const [subs, plans] = await Promise.all([
    Subscription.find(subFilter).sort({ currentPeriodEnd: 1 }),
    SubscriptionPlan.find().lean(),
  ]);
  const planMap = new Map(plans.map((p) => [p.code, p]));

  let remindersSent = 0;
  let expiredCount = 0;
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

    // 1. Mark expired if period has passed
    if (daysLeft <= 0 && (sub.status === 'ACTIVE' || sub.status === 'TRIAL')) {
      sub.status = 'EXPIRED';
      tenant.status = 'PAST_DUE';
      await Promise.all([sub.save(), tenant.save()]);
      expiredCount += 1;
    }

    // 2. Skip if reminder was already sent recently for this same period (unless forced)
    const hoursSinceLast = sub.lastReminderSentAt
      ? (now.getTime() - sub.lastReminderSentAt.getTime()) / 3600000
      : 9999;

    const shouldSend =
      isForced ||
      (daysLeft <= 0 && hoursSinceLast >= 72) ||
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
      action: daysLeft <= 0 ? 'PAST_DUE_NOTICE' : 'RENEWAL_REMINDER',
      emailStatus: log.status,
    });
  }

  return {
    checked: subs.length,
    remindersSent,
    expiredCount,
    details,
  };
}

export async function getUpcomingRenewalQueue(withinDays = 14) {
  const now = new Date();
  const cutoff = new Date(now.getTime() + withinDays * DAY_MS);

  const [subs, plans] = await Promise.all([
    Subscription.find({
      planCode: { $ne: 'FREE' },
      status: { $in: ['ACTIVE', 'TRIAL', 'PAST_DUE', 'EXPIRED'] },
      currentPeriodEnd: { $lte: cutoff },
    })
      .sort({ currentPeriodEnd: 1 })
      .lean(),
    SubscriptionPlan.find().lean(),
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

    queue.push({
      tenantId: tenant._id,
      tenantCode: tenant.tenantCode,
      pharmacyName: tenant.name,
      ownerEmail: tenant.profile.email,
      phone: tenant.profile.phone,
      tenantStatus: tenant.status,
      planCode: sub.planCode,
      planName: plan?.name || sub.planCode,
      billingCycle: sub.billingCycle,
      renewalAmount: amount,
      dueDate: sub.currentPeriodEnd,
      daysLeft,
      lastReminderSentAt: sub.lastReminderSentAt || null,
    });
  }

  return queue;
}
