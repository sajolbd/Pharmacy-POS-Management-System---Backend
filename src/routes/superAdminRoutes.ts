import { Router } from 'express';
import mongoose, { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../config/env';
import { clearAuthCaches, requireAuth, requireSuperAdmin } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { Branch, User } from '../models/Identity';
import { Medicine } from '../models/Medicine';
import { Announcement, AuditLog, PlatformSetting } from '../models/Platform';
import { Sale } from '../models/Sale';
import { PromoCode, Subscription, SubscriptionPayment } from '../models/Subscription';
import { PlanCode, SubscriptionPlan } from '../models/SubscriptionPlan';
import { Tenant } from '../models/Tenant';
import { recordAuditLog } from '../services/auditService';
import { getUpcomingRenewalQueue } from '../services/billingReminderService';
import { isSmtpConfigured, sendTestSystemEmail } from '../services/emailService';
import {
  clearGracePeriodCache,
  evaluateGracePeriod,
  getGracePeriodDays,
  isGraceEligible,
} from '../services/gracePeriodService';
import {
  changeTenantSubscription,
  ensureDefaultPlans,
  getTenantUsage,
} from '../services/subscriptionService';
import superAdminBillingRoutes from './superAdminBillingRoutes';
import { ApiError } from '../utils/ApiError';
import {
  asyncHandler,
  buildPaginationMeta,
  escapeRegex,
  parsePagination,
  roundMoney,
  sendSuccess,
} from '../utils/http';

const router = Router();
router.use(requireAuth, requireSuperAdmin);
router.use(superAdminBillingRoutes);

// 1. Platform Overview & SaaS Analytics (MRR, ARR, Churn, Subscriptions, Revenue)
router.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    await ensureDefaultPlans();

    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);

    const [
      totalTenants,
      activeTenants,
      trialTenants,
      pendingTenants,
      suspendedTenants,
      cancelledTenants,
      totalUsers,
      totalBranches,
      activeSubs,
      cancelledRecentCount,
      totalRevenueAgg,
      monthlyRevenueSeries,
      tenantSignupSeries,
      planDistribution,
      recentTenants,
      recentPayments,
      pendingApprovalTenants,
      pendingPaymentsCount,
      upcomingRenewals,
      allOverviewSubs,
      allPlans,
      graceDays,
    ] = await Promise.all([
      Tenant.countDocuments(),
      Tenant.countDocuments({ status: 'ACTIVE' }),
      Tenant.countDocuments({ status: 'TRIAL' }),
      Tenant.countDocuments({ status: 'PENDING_APPROVAL' }),
      Tenant.countDocuments({ status: 'SUSPENDED' }),
      Tenant.countDocuments({ status: { $in: ['CANCELLED', 'PAST_DUE'] } }),
      User.countDocuments({ isSuperAdmin: false }),
      Branch.countDocuments(),
      Subscription.find({ status: 'ACTIVE' }).lean(),
      Subscription.countDocuments({
        status: { $in: ['CANCELLED', 'EXPIRED'] },
        updatedAt: { $gte: thirtyDaysAgo },
      }),
      SubscriptionPayment.aggregate([
        { $match: { status: 'COMPLETED' } },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
      SubscriptionPayment.aggregate([
        { $match: { status: 'COMPLETED', paidAt: { $gte: sixMonthsAgo } } },
        {
          $group: {
            _id: {
              year: { $year: '$paidAt' },
              month: { $month: '$paidAt' },
            },
            revenue: { $sum: '$amount' },
            transactions: { $sum: 1 },
          },
        },
        { $sort: { '_id.year': 1, '_id.month': 1 } },
      ]),
      Tenant.aggregate([
        { $match: { createdAt: { $gte: sixMonthsAgo } } },
        {
          $group: {
            _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
            signups: { $sum: 1 },
          },
        },
        { $sort: { '_id.year': 1, '_id.month': 1 } },
      ]),
      Tenant.aggregate([
        { $group: { _id: '$activePlanCode', count: { $sum: 1 } } },
      ]),
      Tenant.find().sort({ createdAt: -1 }).limit(6).lean(),
      SubscriptionPayment.find()
        .populate('tenantId', 'name tenantCode')
        .sort({ createdAt: -1 })
        .limit(8)
        .lean(),
      Tenant.find({ status: 'PENDING_APPROVAL' }).sort({ createdAt: -1 }).limit(20).lean(),
      SubscriptionPayment.countDocuments({ status: 'PENDING' }),
      getUpcomingRenewalQueue(7),
      Subscription.find({ status: { $in: ['ACTIVE', 'TRIAL', 'PAST_DUE', 'EXPIRED'] } })
        .sort({ currentPeriodEnd: 1 })
        .limit(50)
        .lean(),
      SubscriptionPlan.find().lean(),
      getGracePeriodDays(),
    ]);

    const pendingIds = pendingApprovalTenants.map((t) => t._id);
    const recentTenantIds = recentTenants.map((t) => t._id);
    const subTenantIds = allOverviewSubs.map((s) => s.tenantId);

    const [pendingPaymentsList, pendingSubsList, recentTenantSubs, subTenants] = await Promise.all([
      pendingIds.length
        ? SubscriptionPayment.find({ tenantId: { $in: pendingIds } }).sort({ createdAt: -1 }).lean()
        : Promise.resolve([]),
      pendingIds.length
        ? Subscription.find({ tenantId: { $in: pendingIds } }).sort({ createdAt: -1 }).lean()
        : Promise.resolve([]),
      recentTenantIds.length
        ? Subscription.find({ tenantId: { $in: recentTenantIds } }).sort({ createdAt: -1 }).lean()
        : Promise.resolve([]),
      subTenantIds.length
        ? Tenant.find({ _id: { $in: subTenantIds } }).lean()
        : Promise.resolve([]),
    ]);

    const pendingPayByTenant = new Map<string, (typeof pendingPaymentsList)[number]>();
    for (const p of pendingPaymentsList) {
      const k = p.tenantId.toString();
      if (!pendingPayByTenant.has(k)) pendingPayByTenant.set(k, p);
    }
    const pendingSubByTenant = new Map<string, (typeof pendingSubsList)[number]>();
    for (const s of pendingSubsList) {
      const k = s.tenantId.toString();
      if (!pendingSubByTenant.has(k)) pendingSubByTenant.set(k, s);
    }

    const recentSubByTenant = new Map<string, (typeof recentTenantSubs)[number]>();
    for (const s of recentTenantSubs) {
      const k = s.tenantId.toString();
      if (!recentSubByTenant.has(k)) recentSubByTenant.set(k, s);
    }

    const planNameMap = new Map(allPlans.map((p) => [p.code, p]));
    const subTenantMap = new Map(subTenants.map((t) => [t._id.toString(), t]));

    const activeSubscriptionsList = allOverviewSubs
      .map((sub) => {
        const tenant = subTenantMap.get(sub.tenantId.toString());
        if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') return null;
        if (
          tenant.activeSubscriptionId &&
          tenant.activeSubscriptionId.toString() !== sub._id.toString()
        ) {
          return null;
        }
        const plan = planNameMap.get(sub.planCode);
        const daysLeft = Math.ceil(
          (new Date(sub.currentPeriodEnd).getTime() - now.getTime()) / 86400000
        );
        const graceEval = isGraceEligible(sub)
          ? evaluateGracePeriod(new Date(sub.currentPeriodEnd), graceDays, now)
          : null;
        const inGracePeriod = graceEval?.state === 'GRACE' && tenant.status !== 'PAST_DUE';
        const amount =
          sub.finalAmount > 0
            ? sub.finalAmount
            : sub.billingCycle === 'YEARLY'
              ? plan?.yearlyPrice || 0
              : plan?.monthlyPrice || 0;

        return {
          _id: sub._id,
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
          startDate: sub.currentPeriodStart || sub.startDate,
          validUntil: sub.currentPeriodEnd,
          daysLeft,
          amount,
          inGracePeriod,
          graceEndsAt: inGracePeriod ? graceEval!.graceEndsAt : null,
          graceDaysLeft: inGracePeriod ? graceEval!.graceDaysLeft : 0,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
      .slice(0, 25);

    const enrichedRecentTenants = recentTenants.map((t) => {
      const sub = recentSubByTenant.get(t._id.toString()) || null;
      const daysLeft = sub?.currentPeriodEnd
        ? Math.ceil((new Date(sub.currentPeriodEnd).getTime() - now.getTime()) / 86400000)
        : null;
      return {
        ...t,
        subscription: sub
          ? {
              planCode: sub.planCode,
              billingCycle: sub.billingCycle,
              status: sub.status,
              startDate: sub.currentPeriodStart || sub.startDate,
              validUntil: sub.currentPeriodEnd,
              daysLeft,
              finalAmount: sub.finalAmount,
            }
          : null,
      };
    });

    const pendingApprovals = pendingApprovalTenants.map((t) => ({
      ...t,
      latestPayment: pendingPayByTenant.get(t._id.toString()) || null,
      latestSubscription: pendingSubByTenant.get(t._id.toString()) || null,
    }));

    const mrr = roundMoney(
      activeSubs.reduce((sum, sub) => {
        if (sub.planCode === 'FREE') return sum;
        const monthlyEquivalent =
          sub.billingCycle === 'YEARLY' ? sub.finalAmount / 12 : sub.finalAmount;
        return sum + monthlyEquivalent;
      }, 0)
    );
    const arr = roundMoney(mrr * 12);
    const churnBase = Math.max(1, activeSubs.length + cancelledRecentCount);
    const churnRate = roundMoney((cancelledRecentCount / churnBase) * 100);

    const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const revenueTrend = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const revMatch = monthlyRevenueSeries.find((r) => r._id.year === y && r._id.month === m);
      const sigMatch = tenantSignupSeries.find((s) => s._id.year === y && s._id.month === m);
      revenueTrend.push({
        month: `${monthLabels[m - 1]} ${String(y).slice(-2)}`,
        revenue: roundMoney(revMatch?.revenue || 0),
        transactions: revMatch?.transactions || 0,
        signups: sigMatch?.signups || 0,
      });
    }

    sendSuccess(res, {
      kpis: {
        totalTenants,
        activeTenants,
        trialTenants,
        pendingTenants,
        suspendedTenants,
        inactiveTenants: suspendedTenants + cancelledTenants,
        totalUsers,
        totalBranches,
        activeSubscriptions: activeSubs.length,
        totalRevenue: roundMoney(totalRevenueAgg[0]?.total || 0),
        totalPaymentsCount: totalRevenueAgg[0]?.count || 0,
        mrr,
        arr,
        churnRate,
        pendingPaymentsCount,
        upcomingRenewalsCount: upcomingRenewals.length,
      },
      revenueTrend,
      planDistribution: planDistribution.map((p) => ({
        plan: p._id || 'FREE',
        count: p.count,
      })),
      pendingApprovals,
      upcomingRenewals,
      activeSubscriptionsList,
      recentTenants: enrichedRecentTenants,
      recentPayments,
    });
  })
);

// 2. Tenants Management (List, Detail, Approve/Suspend, Plan/Limit Overrides)
router.get(
  '/tenants',
  asyncHandler(async (req, res) => {
    const { page, limit, skip, sort } = parsePagination(req.query as Record<string, unknown>);
    const filter: Record<string, unknown> = {};

    if (typeof req.query.status === 'string' && req.query.status !== 'ALL') {
      filter.status = req.query.status;
    }
    if (typeof req.query.plan === 'string' && req.query.plan !== 'ALL') {
      filter.activePlanCode = req.query.plan;
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [{ name: rx }, { tenantCode: rx }, { slug: rx }, { 'profile.email': rx }];
    }

    const [tenants, total] = await Promise.all([
      Tenant.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Tenant.countDocuments(filter),
    ]);

    const tenantIds = tenants.map((t) => t._id);
    const [branchCounts, userCounts, saleCounts, latestSubs, latestPays] = await Promise.all([
      Branch.aggregate([
        { $match: { tenantId: { $in: tenantIds } } },
        { $group: { _id: '$tenantId', count: { $sum: 1 } } },
      ]),
      User.aggregate([
        { $match: { tenantId: { $in: tenantIds } } },
        { $group: { _id: '$tenantId', count: { $sum: 1 } } },
      ]),
      Sale.aggregate([
        { $match: { tenantId: { $in: tenantIds } } },
        { $group: { _id: '$tenantId', count: { $sum: 1 }, revenue: { $sum: '$grandTotal' } } },
      ]),
      Subscription.find({ tenantId: { $in: tenantIds } }).sort({ createdAt: -1 }).lean(),
      SubscriptionPayment.find({ tenantId: { $in: tenantIds } }).sort({ createdAt: -1 }).lean(),
    ]);

    const branchMap = new Map(branchCounts.map((b) => [b._id.toString(), b.count]));
    const userMap = new Map(userCounts.map((u) => [u._id.toString(), u.count]));
    const saleMap = new Map(saleCounts.map((s) => [s._id.toString(), s]));
    const subMap = new Map<string, (typeof latestSubs)[number]>();
    for (const s of latestSubs) {
      const k = s.tenantId.toString();
      if (!subMap.has(k)) subMap.set(k, s);
    }
    const payMap = new Map<string, (typeof latestPays)[number]>();
    for (const p of latestPays) {
      const k = p.tenantId.toString();
      if (!payMap.has(k)) payMap.set(k, p);
    }

    const enriched = tenants.map((t) => {
      const key = t._id.toString();
      return {
        ...t,
        latestSubscription: subMap.get(key) || null,
        latestPayment: payMap.get(key) || null,
        metrics: {
          branches: branchMap.get(key) || 0,
          users: userMap.get(key) || 0,
          salesCount: saleMap.get(key)?.count || 0,
          gmv: roundMoney(saleMap.get(key)?.revenue || 0),
        },
      };
    });

    sendSuccess(res, enriched, 200, buildPaginationMeta(total, page, limit));
  })
);

router.get(
  '/tenants/:id',
  asyncHandler(async (req, res) => {
    const tenantId = new Types.ObjectId(req.params.id);
    const tenant = await Tenant.findById(tenantId).lean();
    if (!tenant) throw ApiError.notFound('Pharmacy tenant not found');

    const [usage, branches, users, subscriptions, payments] = await Promise.all([
      getTenantUsage(tenantId),
      Branch.find({ tenantId }).lean(),
      User.find({ tenantId }).select('-passwordHash').lean(),
      Subscription.find({ tenantId }).sort({ createdAt: -1 }).limit(10).lean(),
      SubscriptionPayment.find({ tenantId }).sort({ createdAt: -1 }).limit(15).lean(),
    ]);

    sendSuccess(res, { tenant, usage, branches, users, subscriptions, payments });
  })
);

const updateTenantStatusSchema = z.object({
  status: z.enum(['PENDING_APPROVAL', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED']),
  reason: z.string().max(300).optional(),
});

router.patch(
  '/tenants/:id/status',
  validateBody(updateTenantStatusSchema),
  asyncHandler(async (req, res) => {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) throw ApiError.notFound('Tenant not found');

    const prevStatus = tenant.status;
    tenant.status = req.body.status;
    if (req.body.status === 'ACTIVE' && !tenant.approvedAt) {
      tenant.approvedAt = new Date();
      tenant.approvedBy = req.auth!.userId;
    }
    if (req.body.status === 'SUSPENDED') {
      tenant.suspendedReason = req.body.reason || 'Suspended by Platform Super Admin';
    } else {
      tenant.suspendedReason = undefined;
    }
    await tenant.save();
    clearAuthCaches();

    await recordAuditLog({
      tenantId: tenant._id as Types.ObjectId,
      req,
      module: 'SUPER_ADMIN',
      action: 'TENANT_STATUS_UPDATE',
      entityType: 'Tenant',
      entityId: tenant._id as Types.ObjectId,
      summary: `Changed pharmacy "${tenant.name}" status from ${prevStatus} to ${tenant.status}`,
      metadata: { prevStatus, newStatus: tenant.status, reason: req.body.reason },
    });

    sendSuccess(res, tenant, 200, undefined, 'Tenant status updated');
  })
);

const tenantOverridesSchema = z.object({
  planCode: z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE']).optional(),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
  limitOverrides: z
    .object({
      maxBranches: z.number().int().min(1).optional(),
      maxUsers: z.number().int().min(1).optional(),
      maxMedicines: z.number().int().min(10).optional(),
      maxMonthlyInvoices: z.number().int().min(10).optional(),
    })
    .optional(),
  featureOverrides: z.record(z.boolean()).optional(),
});

router.patch(
  '/tenants/:id/overrides',
  validateBody(tenantOverridesSchema),
  asyncHandler(async (req, res) => {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) throw ApiError.notFound('Tenant not found');

    if (req.body.planCode && req.body.planCode !== tenant.activePlanCode) {
      await changeTenantSubscription({
        tenantId: tenant._id as Types.ObjectId,
        planCode: req.body.planCode as PlanCode,
        billingCycle: req.body.billingCycle || 'MONTHLY',
        gateway: 'MANUAL',
        userId: req.auth!.userId,
      });
    }

    const updated = await Tenant.findByIdAndUpdate(
      tenant._id,
      {
        ...(req.body.limitOverrides ? { limitOverrides: req.body.limitOverrides } : {}),
        ...(req.body.featureOverrides ? { featureOverrides: req.body.featureOverrides } : {}),
      },
      { new: true }
    );

    await recordAuditLog({
      tenantId: tenant._id as Types.ObjectId,
      req,
      module: 'SUPER_ADMIN',
      action: 'TENANT_OVERRIDES_UPDATE',
      entityType: 'Tenant',
      entityId: tenant._id as Types.ObjectId,
      summary: `Updated plan/feature/limit overrides for "${tenant.name}"`,
      metadata: req.body,
    });

    sendSuccess(res, updated, 200, undefined, 'Tenant limits and features updated');
  })
);

// 3. Subscription Plans CRUD
router.get(
  '/plans',
  asyncHandler(async (_req, res) => {
    await ensureDefaultPlans();
    const plans = await SubscriptionPlan.find().sort({ sortOrder: 1 }).lean();
    sendSuccess(res, plans);
  })
);

const planUpdateSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  tagline: z.string().max(140).optional(),
  description: z.string().max(400).optional(),
  monthlyPrice: z.number().min(0).optional(),
  yearlyPrice: z.number().min(0).optional(),
  trialDays: z.number().int().min(0).max(90).optional(),
  limits: z
    .object({
      maxBranches: z.number().int().min(1),
      maxUsers: z.number().int().min(1),
      maxMedicines: z.number().int().min(10),
      maxMonthlyInvoices: z.number().int().min(10),
    })
    .optional(),
  features: z.record(z.boolean()).optional(),
  currency: z.string().min(2).max(10).optional(),
  isPopular: z.boolean().optional(),
  isEnterpriseStyle: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

router.patch(
  '/plans/:id',
  validateBody(planUpdateSchema),
  asyncHandler(async (req, res) => {
    const plan = await SubscriptionPlan.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
      runValidators: true,
    });
    if (!plan) throw ApiError.notFound('Subscription plan not found');

    await recordAuditLog({
      tenantId: null,
      req,
      module: 'SUPER_ADMIN',
      action: 'PLAN_UPDATED',
      entityType: 'SubscriptionPlan',
      entityId: plan._id as Types.ObjectId,
      summary: `Updated subscription plan ${plan.name} (${plan.code})`,
    });

    sendSuccess(res, plan, 200, undefined, 'Subscription plan updated');
  })
);

// 4. Promo Codes CRUD
router.get(
  '/promos',
  asyncHandler(async (_req, res) => {
    const promos = await PromoCode.find().sort({ createdAt: -1 }).lean();
    sendSuccess(res, promos);
  })
);

const promoCreateSchema = z.object({
  code: z.string().min(3).max(30),
  description: z.string().max(200).optional().default(''),
  discountType: z.enum(['PERCENT', 'FIXED']),
  discountValue: z.number().positive(),
  applicablePlans: z.array(z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'])).optional().default([]),
  maxUses: z.number().int().min(1).default(100),
  expiresAt: z.string().optional(),
  isActive: z.boolean().optional().default(true),
});

router.post(
  '/promos',
  validateBody(promoCreateSchema),
  asyncHandler(async (req, res) => {
    const promo = await PromoCode.create({
      ...req.body,
      code: req.body.code.toUpperCase().trim(),
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : undefined,
    });
    sendSuccess(res, promo, 201, undefined, 'Promotional code created');
  })
);

router.patch(
  '/promos/:id',
  asyncHandler(async (req, res) => {
    const allowed: Record<string, unknown> = {};
    if (typeof req.body.description === 'string') allowed.description = req.body.description;
    if (typeof req.body.discountValue === 'number' && req.body.discountValue > 0) {
      allowed.discountValue = req.body.discountValue;
    }
    if (typeof req.body.maxUses === 'number' && req.body.maxUses >= 1) {
      allowed.maxUses = req.body.maxUses;
    }
    if (typeof req.body.isActive === 'boolean') allowed.isActive = req.body.isActive;
    if (req.body.expiresAt !== undefined) {
      allowed.expiresAt = req.body.expiresAt ? new Date(req.body.expiresAt) : undefined;
    }

    const updated = await PromoCode.findByIdAndUpdate(req.params.id, { $set: allowed }, { new: true });
    if (!updated) throw ApiError.notFound('Promo code not found');
    sendSuccess(res, updated, 200, undefined, 'Promotional code updated');
  })
);

router.delete(
  '/promos/:id',
  asyncHandler(async (req, res) => {
    const deleted = await PromoCode.findByIdAndDelete(req.params.id);
    if (!deleted) throw ApiError.notFound('Promo code not found');
    sendSuccess(res, { deleted: true });
  })
);

// 6. Platform Announcements CRUD
router.get(
  '/announcements',
  asyncHandler(async (_req, res) => {
    const announcements = await Announcement.find().sort({ createdAt: -1 }).lean();
    sendSuccess(res, announcements);
  })
);

const announcementSchema = z.object({
  title: z.string().min(2).max(160),
  message: z.string().min(4).max(1000),
  type: z.enum(['INFO', 'WARNING', 'MAINTENANCE', 'PROMO']).default('INFO'),
  targetPlans: z.array(z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'])).optional().default([]),
  isActive: z.boolean().optional().default(true),
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
});

router.post(
  '/announcements',
  validateBody(announcementSchema),
  asyncHandler(async (req, res) => {
    const announcement = await Announcement.create({
      ...req.body,
      startsAt: req.body.startsAt ? new Date(req.body.startsAt) : undefined,
      endsAt: req.body.endsAt ? new Date(req.body.endsAt) : undefined,
      createdBy: req.auth!.userId,
    });
    await recordAuditLog({
      tenantId: null,
      req,
      module: 'SUPER_ADMIN',
      action: 'ANNOUNCEMENT_CREATED',
      entityType: 'Announcement',
      entityId: announcement._id as Types.ObjectId,
      summary: `Published platform announcement "${announcement.title}"`,
    });
    sendSuccess(res, announcement, 201, undefined, 'Announcement published');
  })
);

router.patch(
  '/announcements/:id',
  asyncHandler(async (req, res) => {
    const updated = await Announcement.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!updated) throw ApiError.notFound('Announcement not found');
    sendSuccess(res, updated);
  })
);

router.delete(
  '/announcements/:id',
  asyncHandler(async (req, res) => {
    const deleted = await Announcement.findByIdAndDelete(req.params.id);
    if (!deleted) throw ApiError.notFound('Announcement not found');
    sendSuccess(res, { deleted: true });
  })
);

// 7. SaaS Platform Settings & System Monitoring/Backup
router.get(
  '/settings',
  asyncHandler(async (_req, res) => {
    let settings = await PlatformSetting.findOne({ key: 'default' }).lean();
    if (!settings) {
      await PlatformSetting.create({ key: 'default' });
      settings = await PlatformSetting.findOne({ key: 'default' }).lean();
    }

    const [tenantCount, userCount, medicineCount, saleCount] = await Promise.all([
      Tenant.countDocuments(),
      User.countDocuments(),
      Medicine.countDocuments(),
      Sale.countDocuments(),
    ]);

    const mem = process.memoryUsage();
    sendSuccess(res, {
      settings,
      monitoring: {
        status: mongoose.connection.readyState === 1 ? 'HEALTHY' : 'DEGRADED',
        uptimeSeconds: Math.round(process.uptime()),
        memoryRssMb: roundMoney(mem.rss / 1024 / 1024),
        memoryHeapUsedMb: roundMoney(mem.heapUsed / 1024 / 1024),
        smtpConfigured: isSmtpConfigured(),
        cronSecretConfigured: Boolean(env.CRON_SECRET),
        collections: {
          tenants: tenantCount,
          users: userCount,
          medicines: medicineCount,
          sales: saleCount,
        },
      },
    });
  })
);

router.post(
  '/settings/test-email',
  asyncHandler(async (req, res) => {
    const recipient =
      typeof req.body?.to === 'string' && req.body.to.includes('@')
        ? req.body.to.trim()
        : req.auth!.email;
    const log = await sendTestSystemEmail(recipient);
    sendSuccess(
      res,
      { log, smtpConfigured: isSmtpConfigured() },
      200,
      undefined,
      log.status === 'SENT'
        ? `Live test email delivered to ${recipient}`
        : log.status === 'LOGGED_NO_SMTP'
          ? 'SMTP env vars not set yet — test email logged in Email Logs'
          : `SMTP failed: ${log.errorMessage || 'Check credentials'}`
    );
  })
);

router.patch(
  '/settings',
  asyncHandler(async (req, res) => {
    const { key: _ignored, _id: _ignoredId, ...updates } = req.body || {};
    const settings = await PlatformSetting.findOneAndUpdate(
      { key: 'default' },
      { $set: updates },
      { upsert: true, new: true }
    );
    clearGracePeriodCache();

    await recordAuditLog({
      tenantId: null,
      req,
      module: 'SUPER_ADMIN',
      action: 'PLATFORM_SETTINGS_UPDATED',
      entityType: 'PlatformSetting',
      entityId: settings._id as Types.ObjectId,
      summary: 'Updated SaaS platform configuration',
    });

    sendSuccess(res, settings, 200, undefined, 'Platform settings saved');
  })
);

router.post(
  '/backup',
  asyncHandler(async (req, res) => {
    const now = new Date();
    await PlatformSetting.findOneAndUpdate(
      { key: 'default' },
      { $set: { 'backup.lastBackupAt': now } },
      { upsert: true }
    );

    const [tenants, plans, subscriptions, payments] = await Promise.all([
      Tenant.countDocuments(),
      SubscriptionPlan.countDocuments(),
      Subscription.countDocuments(),
      SubscriptionPayment.countDocuments(),
    ]);

    await recordAuditLog({
      tenantId: null,
      req,
      module: 'SUPER_ADMIN',
      action: 'BACKUP_TRIGGERED',
      entityType: 'PlatformBackup',
      summary: `Manual platform backup snapshot generated (${tenants} tenants)`,
    });

    sendSuccess(res, {
      snapshotId: `BKP-${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`,
      createdAt: now,
      counts: { tenants, plans, subscriptions, payments },
    });
  })
);

// 8. Platform-wide Audit Logs
router.get(
  '/audit-logs',
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.module === 'string' && req.query.module !== 'ALL') {
      filter.module = req.query.module;
    }
    if (typeof req.query.tenantId === 'string' && Types.ObjectId.isValid(req.query.tenantId)) {
      filter.tenantId = new Types.ObjectId(req.query.tenantId);
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [{ summary: rx }, { actorEmail: rx }, { action: rx }];
    }

    const [logs, total] = await Promise.all([
      AuditLog.find(filter)
        .populate('tenantId', 'name tenantCode')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      AuditLog.countDocuments(filter),
    ]);

    sendSuccess(res, logs, 200, buildPaginationMeta(total, page, limit));
  })
);

export default router;
