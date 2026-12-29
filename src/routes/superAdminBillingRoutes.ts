import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { validateBody } from '../middleware/validate';
import { EmailLog } from '../models/Platform';
import { SubscriptionPayment } from '../models/Subscription';
import { recordAuditLog } from '../services/auditService';
import {
  getUpcomingRenewalQueue,
  runBillingRenewalReminders,
} from '../services/billingReminderService';
import { isSmtpConfigured } from '../services/emailService';
import {
  approvePaymentAndActivateTenant,
  rejectPendingPayment,
} from '../services/subscriptionService';
import { ApiError } from '../utils/ApiError';
import { asyncHandler, buildPaginationMeta, parsePagination, sendSuccess } from '../utils/http';

const router = Router();

const approvePaymentSchema = z.object({
  paymentId: z.string().optional(),
  notes: z.string().max(300).optional(),
});

router.post(
  '/tenants/:id/approve-payment',
  validateBody(approvePaymentSchema),
  asyncHandler(async (req, res) => {
    const tenantId = new Types.ObjectId(req.params.id);
    const paymentId =
      req.body.paymentId && Types.ObjectId.isValid(req.body.paymentId)
        ? new Types.ObjectId(req.body.paymentId)
        : undefined;

    const result = await approvePaymentAndActivateTenant({
      tenantId,
      paymentId,
      notes: req.body.notes,
    });

    if (!result.tenant.approvedAt) {
      result.tenant.approvedAt = new Date();
      result.tenant.approvedBy = req.auth!.userId;
      await result.tenant.save();
    }

    await recordAuditLog({
      tenantId,
      req,
      module: 'SUPER_ADMIN',
      action: 'TENANT_PAYMENT_APPROVED',
      entityType: 'Tenant',
      entityId: tenantId,
      summary: `Verified payment & activated pharmacy "${result.tenant.name}" on ${result.tenant.activePlanCode}`,
      metadata: {
        paymentId: result.payment?._id,
        invoiceNumber: result.payment?.invoiceNumber,
        amount: result.payment?.amount,
      },
    });

    sendSuccess(
      res,
      result,
      200,
      undefined,
      `Payment verified and "${result.tenant.name}" is now ACTIVE`
    );
  })
);

const rejectPaymentSchema = z.object({
  reason: z.string().min(3).max(300),
  paymentId: z.string().optional(),
});

router.post(
  '/tenants/:id/reject-payment',
  validateBody(rejectPaymentSchema),
  asyncHandler(async (req, res) => {
    const tenantId = new Types.ObjectId(req.params.id);
    const paymentId =
      req.body.paymentId && Types.ObjectId.isValid(req.body.paymentId)
        ? new Types.ObjectId(req.body.paymentId)
        : undefined;

    const result = await rejectPendingPayment({
      tenantId,
      paymentId,
      reason: req.body.reason.trim(),
    });

    await recordAuditLog({
      tenantId,
      req,
      module: 'SUPER_ADMIN',
      action: 'TENANT_PAYMENT_REJECTED',
      entityType: 'SubscriptionPayment',
      entityId: (result.payment?._id as Types.ObjectId) || tenantId,
      summary: `Rejected payment for "${result.tenant.name}": ${req.body.reason.trim()}`,
    });

    sendSuccess(
      res,
      result,
      200,
      undefined,
      'Payment marked as failed and pharmacy owner notified to resubmit'
    );
  })
);

router.get(
  '/payments',
  asyncHandler(async (req, res) => {
    const { page, limit, skip, sort } = parsePagination(req.query as Record<string, unknown>);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status !== 'ALL') {
      filter.status = req.query.status;
    }
    if (typeof req.query.gateway === 'string' && req.query.gateway !== 'ALL') {
      filter.gateway = req.query.gateway;
    }

    const [payments, total] = await Promise.all([
      SubscriptionPayment.find(filter)
        .populate('tenantId', 'name tenantCode status profile.email profile.phone')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      SubscriptionPayment.countDocuments(filter),
    ]);

    sendSuccess(res, payments, 200, buildPaginationMeta(total, page, limit));
  })
);

const updatePaymentStatusSchema = z.object({
  status: z.enum(['PENDING', 'COMPLETED', 'FAILED', 'REFUNDED']),
  notes: z.string().max(300).optional(),
});

router.patch(
  '/payments/:id',
  validateBody(updatePaymentStatusSchema),
  asyncHandler(async (req, res) => {
    const payment = await SubscriptionPayment.findById(req.params.id);
    if (!payment) throw ApiError.notFound('Payment record not found');

    const prevStatus = payment.status;
    if (req.body.status === 'COMPLETED' && prevStatus !== 'COMPLETED') {
      const result = await approvePaymentAndActivateTenant({
        tenantId: payment.tenantId,
        paymentId: payment._id as Types.ObjectId,
        notes: req.body.notes,
      });
      if (!result.tenant.approvedAt) {
        result.tenant.approvedAt = new Date();
        result.tenant.approvedBy = req.auth!.userId;
        await result.tenant.save();
      }
      await recordAuditLog({
        tenantId: payment.tenantId,
        req,
        module: 'SUPER_ADMIN',
        action: 'PAYMENT_APPROVED_AND_ACTIVATED',
        entityType: 'SubscriptionPayment',
        entityId: payment._id as Types.ObjectId,
        summary: `Verified payment ${payment.invoiceNumber} and activated tenant "${result.tenant.name}"`,
      });
      return sendSuccess(
        res,
        result.payment,
        200,
        undefined,
        `Payment verified and "${result.tenant.name}" activated`
      );
    }

    if (req.body.status === 'FAILED' && prevStatus === 'PENDING') {
      const result = await rejectPendingPayment({
        tenantId: payment.tenantId,
        paymentId: payment._id as Types.ObjectId,
        reason: req.body.notes || 'Payment transaction could not be verified',
      });
      await recordAuditLog({
        tenantId: payment.tenantId,
        req,
        module: 'SUPER_ADMIN',
        action: 'PAYMENT_REJECTED',
        entityType: 'SubscriptionPayment',
        entityId: payment._id as Types.ObjectId,
        summary: `Rejected payment ${payment.invoiceNumber}`,
      });
      return sendSuccess(res, result.payment, 200, undefined, 'Payment rejected and owner notified');
    }

    payment.status = req.body.status;
    if (req.body.notes) payment.notes = req.body.notes;
    if (req.body.status === 'COMPLETED' && !payment.paidAt) payment.paidAt = new Date();
    await payment.save();

    await recordAuditLog({
      tenantId: payment.tenantId,
      req,
      module: 'SUPER_ADMIN',
      action: 'PAYMENT_STATUS_UPDATE',
      entityType: 'SubscriptionPayment',
      entityId: payment._id as Types.ObjectId,
      summary: `Marked payment ${payment.invoiceNumber} as ${payment.status}`,
    });

    sendSuccess(res, payment, 200, undefined, 'Payment updated');
  })
);

router.get(
  '/billing/reminders',
  asyncHandler(async (req, res) => {
    const withinDays = Math.min(60, Math.max(1, Number(req.query.withinDays) || 14));
    const [upcomingRenewals, emailLogs] = await Promise.all([
      getUpcomingRenewalQueue(withinDays),
      EmailLog.find().sort({ sentAt: -1 }).limit(50).lean(),
    ]);

    sendSuccess(res, {
      smtpConfigured: isSmtpConfigured(),
      upcomingRenewals,
      emailLogs,
    });
  })
);

const runRemindersSchema = z.object({
  reminderWindowDays: z.number().int().min(1).max(30).optional().default(7),
  tenantId: z.string().optional(),
});

router.post(
  '/billing/run-reminders',
  validateBody(runRemindersSchema),
  asyncHandler(async (req, res) => {
    const result = await runBillingRenewalReminders({
      reminderWindowDays: req.body.reminderWindowDays,
      forceTenantId: req.body.tenantId,
    });

    await recordAuditLog({
      tenantId:
        req.body.tenantId && Types.ObjectId.isValid(req.body.tenantId)
          ? new Types.ObjectId(req.body.tenantId)
          : null,
      req,
      module: 'SUPER_ADMIN',
      action: 'BILLING_REMINDERS_EXECUTED',
      entityType: 'BillingReminder',
      summary: req.body.tenantId
        ? `Sent manual renewal reminder email (${result.remindersSent} sent)`
        : `Ran ${req.body.reminderWindowDays}-day renewal reminder sweep (${result.remindersSent} sent, ${result.expiredCount} marked past-due)`,
      metadata: result,
    });

    sendSuccess(
      res,
      result,
      200,
      undefined,
      req.body.tenantId && result.remindersSent === 0 && result.alreadySentCount > 0
        ? 'Reminder email was already sent for this billing period'
        : result.remindersSent > 0
          ? `Dispatched ${result.remindersSent} renewal reminder email(s)`
          : 'Checked all subscriptions — no new reminders needed right now'
    );
  })
);

export default router;
