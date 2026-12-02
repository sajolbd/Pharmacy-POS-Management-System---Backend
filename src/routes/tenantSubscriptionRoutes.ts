import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '../config/permissions';
import { requirePermission, requireTenant } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { PlatformSetting } from '../models/Platform';
import { Subscription, SubscriptionPayment } from '../models/Subscription';
import { SubscriptionPlan } from '../models/SubscriptionPlan';
import { recordAuditLog } from '../services/auditService';
import { sendAdminNewRegistrationAlert } from '../services/emailService';
import {
  calculateSubscriptionPrice,
  changeTenantSubscription,
  ensureDefaultPlans,
  getTenantUsage,
  submitManualPaymentProof,
} from '../services/subscriptionService';
import { ApiError } from '../utils/ApiError';
import { asyncHandler, sendSuccess } from '../utils/http';

const router = Router();
const billingScope = requireTenant({ allowInactiveSubscription: true });

router.get(
  '/subscription',
  billingScope,
  asyncHandler(async (req, res) => {
    await ensureDefaultPlans();
    const [plans, subscription, payments, usage] = await Promise.all([
      SubscriptionPlan.find({ isActive: true }).sort({ sortOrder: 1 }).lean(),
      Subscription.findOne({ tenantId: req.tenantId }).sort({ createdAt: -1 }).lean(),
      SubscriptionPayment.find({ tenantId: req.tenantId }).sort({ createdAt: -1 }).limit(30).lean(),
      getTenantUsage(req.tenantId!),
    ]);

    sendSuccess(res, {
      currentSubscription: subscription,
      effectivePlan: req.effectivePlan,
      usage,
      plans,
      payments,
    });
  })
);

const previewPricingSchema = z.object({
  planCode: z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE']),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']),
  promoCode: z.string().optional(),
});

router.post(
  '/subscription/preview',
  billingScope,
  validateBody(previewPricingSchema),
  asyncHandler(async (req, res) => {
    const pricing = await calculateSubscriptionPrice(
      req.body.planCode,
      req.body.billingCycle,
      req.body.promoCode
    );
    sendSuccess(res, {
      planCode: pricing.plan.code,
      planName: pricing.plan.name,
      billingCycle: req.body.billingCycle,
      basePrice: pricing.basePrice,
      discountAmount: pricing.discountAmount,
      finalAmount: pricing.finalAmount,
      appliedPromo: pricing.appliedPromo,
    });
  })
);

const checkoutSubscriptionSchema = z.object({
  planCode: z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE']),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']),
  gateway: z.enum(['BKASH', 'NAGAD', 'SSLCOMMERZ', 'MANUAL']),
  payerAccount: z.string().max(60).optional(),
  gatewayTransactionId: z.string().max(120).optional(),
  promoCode: z.string().max(40).optional(),
  idempotencyKey: z.string().max(120).optional(),
});

router.post(
  '/subscription/checkout',
  billingScope,
  requirePermission(PERMISSIONS.SUBSCRIPTION_MANAGE),
  validateBody(checkoutSubscriptionSchema),
  asyncHandler(async (req, res) => {
    if (req.tenant?.status === 'PENDING_APPROVAL') {
      throw ApiError.forbidden(
        'Your pharmacy is awaiting Super Admin verification. Submit your payment proof using /subscription/submit-payment.',
        'TENANT_PENDING_APPROVAL'
      );
    }

    // Production Billing Protection: when admin approval is enabled, paid plans MUST go through TrxID verification
    const platformSettings = await PlatformSetting.findOne({ key: 'default' }).lean();
    const requireApproval = platformSettings?.subscriptionConfig?.requireAdminApproval ?? true;
    if (requireApproval && req.body.planCode !== 'FREE') {
      const pricing = await calculateSubscriptionPrice(
        req.body.planCode,
        req.body.billingCycle,
        req.body.promoCode
      );
      if (pricing.finalAmount > 0) {
        throw ApiError.forbidden(
          'Paid plan upgrades and renewals require payment verification by Super Admin. Please submit your bKash/Nagad/Bank TrxID.',
          'PAYMENT_APPROVAL_REQUIRED'
        );
      }
    }

    const result = await changeTenantSubscription({
      tenantId: req.tenantId!,
      planCode: req.body.planCode,
      billingCycle: req.body.billingCycle,
      gateway: req.body.gateway,
      payerAccount: req.body.payerAccount,
      gatewayTransactionId: req.body.gatewayTransactionId,
      promoCode: req.body.promoCode,
      idempotencyKey: req.body.idempotencyKey,
      startTrial: false,
      userId: req.auth!.userId,
    });

    if (!result.deduplicated) {
      await recordAuditLog({
        req,
        module: 'SUBSCRIPTION',
        action: 'PLAN_CHANGED',
        entityType: 'Subscription',
        entityId: result.subscription?._id as Types.ObjectId,
        summary: `Subscribed to ${req.body.planCode} (${req.body.billingCycle}) via ${req.body.gateway}`,
      });
    }

    sendSuccess(
      res,
      result,
      result.deduplicated ? 200 : 201,
      undefined,
      result.deduplicated
        ? 'Payment already processed (idempotent replay)'
        : 'Subscription activated successfully'
    );
  })
);

const submitPaymentProofSchema = z.object({
  planCode: z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE']).optional(),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
  gateway: z.enum(['BKASH', 'NAGAD', 'SSLCOMMERZ', 'MANUAL']),
  payerAccount: z.string().min(4).max(60),
  gatewayTransactionId: z.string().min(3).max(120),
  promoCode: z.string().max(40).optional(),
  notes: z.string().max(300).optional(),
});

router.post(
  '/subscription/submit-payment',
  billingScope,
  requirePermission(PERMISSIONS.SUBSCRIPTION_MANAGE),
  validateBody(submitPaymentProofSchema),
  asyncHandler(async (req, res) => {
    const result = await submitManualPaymentProof({
      tenantId: req.tenantId!,
      planCode: req.body.planCode,
      billingCycle: req.body.billingCycle,
      gateway: req.body.gateway,
      payerAccount: req.body.payerAccount,
      gatewayTransactionId: req.body.gatewayTransactionId,
      promoCode: req.body.promoCode,
      notes: req.body.notes,
      userId: req.auth!.userId,
    });

    await recordAuditLog({
      req,
      module: 'SUBSCRIPTION',
      action: 'PAYMENT_PROOF_SUBMITTED',
      entityType: 'SubscriptionPayment',
      entityId: result.payment._id as Types.ObjectId,
      summary: `Submitted ${req.body.gateway} payment proof (${req.body.gatewayTransactionId}) for ${result.payment.planCode} (${result.payment.amount} BDT)`,
    });

    sendAdminNewRegistrationAlert({
      tenantId: req.tenantId!,
      pharmacyName: req.tenant!.name,
      ownerName: req.auth!.name,
      ownerEmail: req.tenant!.profile.email,
      phone: req.tenant!.profile.phone,
      planName: result.payment.planCode,
      billingCycle: result.payment.billingCycle,
      amount: result.payment.amount,
      gateway: result.payment.gateway,
      payerAccount: result.payment.payerAccount,
      transactionId: result.payment.gatewayTransactionId,
      invoiceNumber: result.payment.invoiceNumber,
    }).catch(() => {});

    sendSuccess(
      res,
      result,
      result.updatedExisting ? 200 : 201,
      undefined,
      'Payment proof submitted. Super Admin will verify and activate your pharmacy shortly.'
    );
  })
);

router.post(
  '/subscription/cancel',
  billingScope,
  requirePermission(PERMISSIONS.SUBSCRIPTION_MANAGE),
  asyncHandler(async (req, res) => {
    const sub = await Subscription.findOne({ tenantId: req.tenantId }).sort({ createdAt: -1 });
    if (!sub) throw ApiError.notFound('Active subscription not found');

    sub.autoRenew = false;
    sub.cancelledAt = new Date();
    sub.cancelReason = typeof req.body?.reason === 'string' ? req.body.reason : 'Cancelled by owner';
    await sub.save();

    await recordAuditLog({
      req,
      module: 'SUBSCRIPTION',
      action: 'CANCELLED',
      entityType: 'Subscription',
      entityId: sub._id as Types.ObjectId,
      summary: `Disabled auto-renewal on ${sub.planCode} plan`,
    });

    sendSuccess(res, sub, 200, undefined, 'Auto-renewal cancelled; access remains until period end');
  })
);

export default router;
