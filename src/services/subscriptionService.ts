import { Types } from 'mongoose';
import { Branch, User } from '../models/Identity';
import { Medicine } from '../models/Medicine';
import { Sale } from '../models/Sale';
import {
  BillingCycle,
  PaymentGateway,
  PromoCode,
  Subscription,
  SubscriptionPayment,
} from '../models/Subscription';
import { IPlanFeatures, IPlanLimits, PlanCode, SubscriptionPlan } from '../models/SubscriptionPlan';
import { Tenant } from '../models/Tenant';
import { ApiError } from '../utils/ApiError';
import { roundMoney } from '../utils/http';
import { nextSequenceNumber } from './sequenceService';

export async function ensureDefaultPlans(): Promise<void> {
  const count = await SubscriptionPlan.countDocuments();
  if (count > 0) return;

  await SubscriptionPlan.insertMany([
    {
      code: 'FREE',
      name: 'Free Starter',
      tagline: 'Solo counter pharmacy essentials',
      description: 'Ideal for testing and small single-counter pharmacies starting digital POS.',
      monthlyPrice: 0,
      yearlyPrice: 0,
      currency: 'BDT',
      trialDays: 0,
      limits: {
        maxBranches: 1,
        maxUsers: 3,
        maxMedicines: 250,
        maxMonthlyInvoices: 300,
      },
      features: {
        pos: true,
        multiBranch: false,
        prescriptions: true,
        loyalty: false,
        purchases: true,
        accounting: false,
        cashRegister: true,
        advancedReports: false,
        customRoles: false,
        exportPdfExcel: false,
        smsNotifications: false,
        apiAccess: false,
      },
      isPopular: false,
      isEnterpriseStyle: false,
      isActive: true,
      sortOrder: 1,
    },
    {
      code: 'BASIC',
      name: 'Basic Pharmacy',
      tagline: 'Growing independent pharmacies',
      description: 'Full POS, FEFO inventory, purchase orders, supplier & customer dues.',
      monthlyPrice: 1490,
      yearlyPrice: 14900,
      currency: 'BDT',
      trialDays: 14,
      limits: {
        maxBranches: 2,
        maxUsers: 10,
        maxMedicines: 2500,
        maxMonthlyInvoices: 5000,
      },
      features: {
        pos: true,
        multiBranch: true,
        prescriptions: true,
        loyalty: true,
        purchases: true,
        accounting: true,
        cashRegister: true,
        advancedReports: true,
        customRoles: false,
        exportPdfExcel: true,
        smsNotifications: false,
        apiAccess: false,
      },
      isPopular: false,
      isEnterpriseStyle: false,
      isActive: true,
      sortOrder: 2,
    },
    {
      code: 'PROFESSIONAL',
      name: 'Professional',
      tagline: 'Most popular for multi-branch chains',
      description:
        'Multi-branch transfers, custom RBAC roles, P&L finance, PDF/Excel reports & loyalty.',
      monthlyPrice: 3490,
      yearlyPrice: 34900,
      currency: 'BDT',
      trialDays: 14,
      limits: {
        maxBranches: 10,
        maxUsers: 50,
        maxMedicines: 25000,
        maxMonthlyInvoices: 50000,
      },
      features: {
        pos: true,
        multiBranch: true,
        prescriptions: true,
        loyalty: true,
        purchases: true,
        accounting: true,
        cashRegister: true,
        advancedReports: true,
        customRoles: true,
        exportPdfExcel: true,
        smsNotifications: true,
        apiAccess: false,
      },
      isPopular: true,
      isEnterpriseStyle: false,
      isActive: true,
      sortOrder: 3,
    },
    {
      code: 'ENTERPRISE',
      name: 'Enterprise Chain',
      tagline: 'Unlimited branches & hospital pharmacies',
      description:
        'Unlimited branches, custom SLAs, API access, SMS alerts & dedicated healthcare support.',
      monthlyPrice: 7990,
      yearlyPrice: 79900,
      currency: 'BDT',
      trialDays: 14,
      limits: {
        maxBranches: 999,
        maxUsers: 999,
        maxMedicines: 500000,
        maxMonthlyInvoices: 1000000,
      },
      features: {
        pos: true,
        multiBranch: true,
        prescriptions: true,
        loyalty: true,
        purchases: true,
        accounting: true,
        cashRegister: true,
        advancedReports: true,
        customRoles: true,
        exportPdfExcel: true,
        smsNotifications: true,
        apiAccess: true,
      },
      isPopular: false,
      isEnterpriseStyle: true,
      isActive: true,
      sortOrder: 4,
    },
  ]);
}

export async function getTenantUsage(tenantId: Types.ObjectId) {
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);

  const [branches, users, medicines, monthlyInvoices] = await Promise.all([
    Branch.countDocuments({ tenantId, isActive: true }),
    User.countDocuments({ tenantId, isActive: true }),
    Medicine.countDocuments({ tenantId, isActive: true }),
    Sale.countDocuments({ tenantId, soldAt: { $gte: startOfMonth } }),
  ]);

  return { branches, users, medicines, monthlyInvoices };
}

export async function assertQuota(
  tenantId: Types.ObjectId,
  limits: IPlanLimits,
  resource: keyof IPlanLimits
) {
  const usage = await getTenantUsage(tenantId);
  const map: Record<keyof IPlanLimits, { current: number; label: string }> = {
    maxBranches: { current: usage.branches, label: 'branches' },
    maxUsers: { current: usage.users, label: 'active users' },
    maxMedicines: { current: usage.medicines, label: 'medicines' },
    maxMonthlyInvoices: { current: usage.monthlyInvoices, label: 'monthly invoices' },
  };
  const limit = limits[resource];
  const { current, label } = map[resource];
  if (current >= limit) {
    throw ApiError.paymentRequired(
      `Plan limit reached: your subscription allows up to ${limit} ${label} (currently ${current}). Upgrade your plan to add more.`,
      { resource, current, limit }
    );
  }
}

export async function resolveEffectivePlan(tenantId: Types.ObjectId): Promise<{
  limits: IPlanLimits;
  features: IPlanFeatures;
  planCode: PlanCode;
  planName: string;
}> {
  const tenant = await Tenant.findById(tenantId).lean();
  if (!tenant) throw ApiError.notFound('Tenant not found');
  const plan = await SubscriptionPlan.findOne({ code: tenant.activePlanCode }).lean();
  return {
    planCode: (plan?.code || tenant.activePlanCode) as PlanCode,
    planName: plan?.name || tenant.activePlanCode,
    limits: {
      ...(plan?.limits || { maxBranches: 1, maxUsers: 3, maxMedicines: 250, maxMonthlyInvoices: 300 }),
      ...(tenant.limitOverrides || {}),
    },
    features: {
      ...(plan?.features || {
        pos: true,
        multiBranch: false,
        prescriptions: true,
        loyalty: false,
        purchases: true,
        accounting: false,
        cashRegister: true,
        advancedReports: false,
        customRoles: false,
        exportPdfExcel: false,
        smsNotifications: false,
        apiAccess: false,
      }),
      ...(tenant.featureOverrides || {}),
    },
  };
}

export async function calculateSubscriptionPrice(
  planCode: PlanCode,
  billingCycle: BillingCycle,
  promoCodeStr?: string
) {
  const plan = await SubscriptionPlan.findOne({ code: planCode, isActive: true });
  if (!plan) throw ApiError.notFound(`Subscription plan "${planCode}" not found`);

  const basePrice = billingCycle === 'YEARLY' ? plan.yearlyPrice : plan.monthlyPrice;
  let discountAmount = 0;
  let appliedPromo: string | undefined;

  if (promoCodeStr && promoCodeStr.trim()) {
    const promo = await PromoCode.findOne({
      code: promoCodeStr.trim().toUpperCase(),
      isActive: true,
    });
    if (!promo) throw ApiError.badRequest('Invalid or inactive promotional code');
    if (promo.expiresAt && promo.expiresAt < new Date()) {
      throw ApiError.badRequest('This promotional code has expired');
    }
    if (promo.usedCount >= promo.maxUses) {
      throw ApiError.badRequest('This promotional code has reached its redemption limit');
    }
    if (promo.applicablePlans.length > 0 && !promo.applicablePlans.includes(plan.code)) {
      throw ApiError.badRequest(`Promo code does not apply to the ${plan.name} plan`);
    }

    discountAmount =
      promo.discountType === 'PERCENT'
        ? roundMoney((basePrice * promo.discountValue) / 100)
        : Math.min(basePrice, promo.discountValue);
    appliedPromo = promo.code;
  }

  return {
    plan,
    basePrice,
    discountAmount,
    finalAmount: Math.max(0, roundMoney(basePrice - discountAmount)),
    appliedPromo,
  };
}

export async function changeTenantSubscription(params: {
  tenantId: Types.ObjectId;
  planCode: PlanCode;
  billingCycle: BillingCycle;
  gateway: PaymentGateway;
  payerAccount?: string;
  gatewayTransactionId?: string;
  promoCode?: string;
  idempotencyKey?: string;
  startTrial?: boolean;
  userId?: Types.ObjectId;
}) {
  const idempotencyKey =
    params.idempotencyKey ||
    `SUB-${params.tenantId.toString()}-${params.planCode}-${params.billingCycle}-${Date.now()}`;

  // Prevent double payment processing
  if (params.idempotencyKey) {
    const existingPayment = await SubscriptionPayment.findOne({
      idempotencyKey: params.idempotencyKey,
    }).lean();
    if (existingPayment) {
      const existingSub = await Subscription.findById(existingPayment.subscriptionId).lean();
      return { subscription: existingSub, payment: existingPayment, deduplicated: true };
    }
  }

  const pricing = await calculateSubscriptionPrice(
    params.planCode,
    params.billingCycle,
    params.promoCode
  );

  const now = new Date();
  const periodDays = params.billingCycle === 'YEARLY' ? 365 : 30;
  const isTrial = Boolean(params.startTrial && pricing.plan.trialDays > 0);
  const periodEnd = new Date(
    now.getTime() + (isTrial ? pricing.plan.trialDays : periodDays) * 24 * 60 * 60 * 1000
  );

  const subscription = await Subscription.create({
    tenantId: params.tenantId,
    planId: pricing.plan._id,
    planCode: pricing.plan.code,
    billingCycle: params.billingCycle,
    status: isTrial ? 'TRIAL' : 'ACTIVE',
    startDate: now,
    currentPeriodStart: now,
    currentPeriodEnd: periodEnd,
    trialEndsAt: isTrial ? periodEnd : undefined,
    autoRenew: true,
    priceAmount: pricing.basePrice,
    discountAmount: pricing.discountAmount,
    finalAmount: isTrial ? 0 : pricing.finalAmount,
    promoCode: pricing.appliedPromo,
  });

  if (pricing.appliedPromo) {
    await PromoCode.updateOne({ code: pricing.appliedPromo }, { $inc: { usedCount: 1 } });
  }

  const invoiceNumber = await nextSequenceNumber('PLATFORM', 'SUB', 6);
  const payment = await SubscriptionPayment.create({
    tenantId: params.tenantId,
    subscriptionId: subscription._id,
    planId: pricing.plan._id,
    planCode: pricing.plan.code,
    billingCycle: params.billingCycle,
    invoiceNumber,
    idempotencyKey,
    gateway: params.gateway,
    gatewayTransactionId:
      params.gatewayTransactionId ||
      `${params.gateway}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    payerAccount: params.payerAccount || '',
    amount: isTrial ? 0 : pricing.finalAmount,
    discountAmount: pricing.discountAmount,
    promoCode: pricing.appliedPromo,
    currency: 'BDT',
    status: 'COMPLETED',
    paidAt: now,
    notes: isTrial
      ? `${pricing.plan.trialDays}-day free trial activated`
      : `${pricing.plan.name} (${params.billingCycle}) subscription via ${params.gateway}`,
    createdBy: params.userId,
  });

  await Tenant.findByIdAndUpdate(params.tenantId, {
    activePlanCode: pricing.plan.code,
    activeSubscriptionId: subscription._id,
    status: isTrial ? 'TRIAL' : 'ACTIVE',
  });

  return { subscription, payment, deduplicated: false };
}
