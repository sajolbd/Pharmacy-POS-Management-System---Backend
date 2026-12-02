import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { User } from '../models/Identity';
import { PlatformSetting } from '../models/Platform';
import { SubscriptionPlan } from '../models/SubscriptionPlan';
import {
  buildSessionPayload,
  loginWithEmailPassword,
  registerPharmacyOwner,
  revokeRefreshToken,
  rotateRefreshToken,
} from '../services/authService';
import { ensureDefaultPlans } from '../services/subscriptionService';
import { ApiError } from '../utils/ApiError';
import { asyncHandler, sendSuccess } from '../utils/http';

const router = Router();

const registerSchema = z.object({
  pharmacyName: z.string().min(2).max(120),
  ownerName: z.string().min(2).max(100),
  email: z.string().email(),
  password: z.string().min(6).max(100),
  phone: z.string().min(6).max(30),
  address: z.string().max(300).optional(),
  planCode: z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE']).optional(),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
  customSubdomain: z.string().max(40).optional(),
  payment: z
    .object({
      gateway: z.enum(['BKASH', 'NAGAD', 'SSLCOMMERZ', 'MANUAL']).optional(),
      payerAccount: z.string().max(60).optional(),
      transactionId: z.string().max(120).optional(),
      promoCode: z.string().max(30).optional(),
      notes: z.string().max(300).optional(),
    })
    .optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(6).max(100),
});

function setAuthCookies(res: import('express').Response, refreshToken: string) {
  res.cookie('refreshToken', refreshToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/api/v1/auth',
  });
}

router.get(
  '/plans',
  asyncHandler(async (_req, res) => {
    await ensureDefaultPlans();
    const plans = await SubscriptionPlan.find({ isActive: true }).sort({ sortOrder: 1 }).lean();
    sendSuccess(res, plans);
  })
);

router.get(
  '/payment-config',
  asyncHandler(async (_req, res) => {
    const settings = await PlatformSetting.findOne({ key: 'default' }).lean();
    sendSuccess(res, {
      requireAdminApproval: settings?.subscriptionConfig?.requireAdminApproval ?? true,
      bkashNumber: settings?.paymentGateways?.bkash?.merchantNumber || '01700-112233',
      nagadNumber: settings?.paymentGateways?.nagad?.merchantNumber || '01800-445566',
      sslcommerzEnabled: settings?.paymentGateways?.sslcommerz?.enabled ?? true,
      supportPhone: settings?.branding?.supportPhone || '+880 1700-000000',
      supportEmail: settings?.branding?.supportEmail || 'support@pharmacookies.com',
      currency: settings?.subscriptionConfig?.defaultCurrency || 'BDT',
    });
  })
);

router.post(
  '/register',
  validateBody(registerSchema),
  asyncHandler(async (req, res) => {
    const result = await registerPharmacyOwner({
      ...req.body,
      meta: {
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      },
    });
    setAuthCookies(res, result.refreshToken);
    sendSuccess(res, result, 201, undefined, 'Pharmacy registered successfully');
  })
);

router.post(
  '/login',
  validateBody(loginSchema),
  asyncHandler(async (req, res) => {
    const result = await loginWithEmailPassword(req.body.email, req.body.password, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    setAuthCookies(res, result.refreshToken);
    sendSuccess(res, result, 200, undefined, 'Signed in successfully');
  })
);

router.post(
  '/refresh',
  validateBody(refreshSchema),
  asyncHandler(async (req, res) => {
    const token = req.body.refreshToken || req.cookies?.refreshToken;
    if (!token) {
      throw ApiError.unauthorized('Refresh token is required');
    }
    const result = await rotateRefreshToken(token, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    setAuthCookies(res, result.refreshToken);
    sendSuccess(res, result);
  })
);

router.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const token = req.body?.refreshToken || req.cookies?.refreshToken;
    await revokeRefreshToken(token);
    res.clearCookie('refreshToken', { path: '/api/v1/auth' });
    sendSuccess(res, { loggedOut: true });
  })
);

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const payload = await buildSessionPayload(req.auth!.userId);
    sendSuccess(res, payload);
  })
);

router.post(
  '/change-password',
  requireAuth,
  validateBody(changePasswordSchema),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId).select('+passwordHash');
    if (!user) throw ApiError.notFound('User not found');

    const matches = await bcrypt.compare(req.body.currentPassword, user.passwordHash);
    if (!matches) throw ApiError.badRequest('Current password is incorrect');

    user.passwordHash = await bcrypt.hash(req.body.newPassword, 10);
    await user.save();
    sendSuccess(res, { updated: true }, 200, undefined, 'Password updated successfully');
  })
);

export default router;
