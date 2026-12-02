import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { env } from '../config/env';
import { DEFAULT_ROLE_PERMISSIONS, Permission, PlanFeature, SYSTEM_ROLE_KEYS } from '../config/permissions';
import { Branch, Role, User } from '../models/Identity';
import { IPlanFeatures, IPlanLimits, PlanCode, SubscriptionPlan } from '../models/SubscriptionPlan';
import { ITenant, Tenant } from '../models/Tenant';
import { Subscription } from '../models/Subscription';
import {
  evaluateGracePeriod,
  getGracePeriodDays,
  isGraceEligible,
} from '../services/gracePeriodService';
import { ApiError } from '../utils/ApiError';

export interface AuthContext {
  userId: Types.ObjectId;
  email: string;
  name: string;
  isSuperAdmin: boolean;
  roleKey: string;
  permissions: Permission[];
  tenantId: Types.ObjectId | null;
  allowedBranchIds: Types.ObjectId[];
  defaultBranchId?: Types.ObjectId;
}

export interface EffectivePlanContext {
  planCode: PlanCode;
  planName: string;
  subscriptionStatus: string;
  currentPeriodEnd?: Date;
  limits: IPlanLimits;
  features: IPlanFeatures;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      tenantId?: Types.ObjectId;
      tenant?: ITenant;
      effectivePlan?: EffectivePlanContext;
    }
  }
}

interface JwtAccessPayload {
  sub: string;
  email: string;
  isSuperAdmin: boolean;
  tenantId: string | null;
  roleKey: string;
}

export function extractToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  if (req.cookies?.accessToken) {
    return String(req.cookies.accessToken);
  }
  return null;
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = extractToken(req);
    if (!token) {
      throw ApiError.unauthorized('Missing authentication token');
    }

    let payload: JwtAccessPayload;
    try {
      payload = jwt.verify(token, env.JWT_SECRET) as JwtAccessPayload;
    } catch {
      throw ApiError.unauthorized('Invalid or expired access token', 'TOKEN_EXPIRED');
    }

    const user = await User.findById(payload.sub).lean();
    if (!user || !user.isActive) {
      throw ApiError.unauthorized('Account is inactive or no longer exists');
    }

    let permissions: Permission[] = [];
    if (user.isSuperAdmin) {
      permissions = [];
    } else if (user.roleId) {
      const role = await Role.findOne({ _id: user.roleId, tenantId: user.tenantId }).lean();
      if (role) {
        permissions = role.permissions as Permission[];
      }
    }

    if (!user.isSuperAdmin && permissions.length === 0) {
      const fallback =
        DEFAULT_ROLE_PERMISSIONS[user.roleKey as keyof typeof DEFAULT_ROLE_PERMISSIONS];
      permissions = fallback ?? [];
    }

    req.auth = {
      userId: user._id as Types.ObjectId,
      email: user.email,
      name: user.name,
      isSuperAdmin: user.isSuperAdmin,
      roleKey: user.roleKey,
      permissions,
      tenantId: user.tenantId ? new Types.ObjectId(user.tenantId) : null,
      allowedBranchIds: (user.allowedBranchIds || []).map((id) => new Types.ObjectId(id)),
      defaultBranchId: user.defaultBranchId ? new Types.ObjectId(user.defaultBranchId) : undefined,
    };

    next();
  } catch (err) {
    next(err);
  }
}

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth?.isSuperAdmin) {
    return next(ApiError.forbidden('Super Admin privileges required'));
  }
  return next();
}

/**
 * Resolves and enforces strict tenant isolation from the authenticated user.
 * NEVER trusts tenantId supplied by the client in body, query, or headers.
 */
export function requireTenant(options: { allowInactiveSubscription?: boolean } = {}) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        throw ApiError.unauthorized();
      }
      if (req.auth.isSuperAdmin || !req.auth.tenantId) {
        throw ApiError.forbidden('Pharmacy tenant account required for this endpoint');
      }

      // Security defense-in-depth: strip any client-injected tenantId
      if (req.body && typeof req.body === 'object' && 'tenantId' in req.body) {
        delete req.body.tenantId;
      }
      if (req.query && typeof req.query === 'object' && 'tenantId' in req.query) {
        delete (req.query as Record<string, unknown>).tenantId;
      }

      const tenant = await Tenant.findById(req.auth.tenantId);
      if (!tenant) {
        throw ApiError.notFound('Pharmacy tenant not found');
      }

      if (tenant.status === 'SUSPENDED') {
        throw ApiError.forbidden(
          `Your pharmacy account is suspended${tenant.suspendedReason ? `: ${tenant.suspendedReason}` : ''}. Contact platform support.`,
          'TENANT_SUSPENDED'
        );
      }

      if (tenant.status === 'PENDING_APPROVAL' && !options.allowInactiveSubscription) {
        throw ApiError.forbidden(
          'Your pharmacy registration is pending Super Admin approval.',
          'TENANT_PENDING_APPROVAL'
        );
      }

      // Automatic subscription expiration check
      let subscription = tenant.activeSubscriptionId
        ? await Subscription.findOne({ _id: tenant.activeSubscriptionId, tenantId: tenant._id })
        : await Subscription.findOne({ tenantId: tenant._id }).sort({ createdAt: -1 });

      const now = new Date();
      if (subscription && subscription.planCode !== 'FREE' && subscription.currentPeriodEnd < now) {
        if (isGraceEligible(subscription)) {
          // Paid plan: allow a grace window (Super Admin `gracePeriodDays`) before locking
          const graceDays = await getGracePeriodDays();
          const grace = evaluateGracePeriod(subscription.currentPeriodEnd, graceDays, now);
          if (grace.state === 'GRACE' && subscription.status !== 'PAST_DUE') {
            subscription.status = 'PAST_DUE';
            await subscription.save();
          } else if (grace.state === 'LOCKED') {
            subscription.status = 'EXPIRED';
            tenant.status = 'PAST_DUE';
            await Promise.all([subscription.save(), tenant.save()]);
          }
        } else if (subscription.status === 'TRIAL') {
          // Unpaid trials lock immediately at period end (no grace)
          subscription.status = 'EXPIRED';
          tenant.status = 'PAST_DUE';
          await Promise.all([subscription.save(), tenant.save()]);
        }
      }

      if (
        !options.allowInactiveSubscription &&
        (tenant.status === 'CANCELLED' ||
          tenant.status === 'PAST_DUE' ||
          (subscription &&
            (subscription.status === 'EXPIRED' ||
              subscription.status === 'CANCELLED' ||
              subscription.status === 'PENDING_APPROVAL')))
      ) {
        throw ApiError.paymentRequired(
          'Your subscription has expired or is awaiting payment verification. Please complete payment to continue operations.',
          { status: subscription?.status || tenant.status }
        );
      }

      const plan =
        (subscription
          ? await SubscriptionPlan.findById(subscription.planId).lean()
          : null) || (await SubscriptionPlan.findOne({ code: tenant.activePlanCode }).lean());

      const baseLimits: IPlanLimits = plan?.limits ?? {
        maxBranches: 1,
        maxUsers: 3,
        maxMedicines: 500,
        maxMonthlyInvoices: 500,
      };
      const baseFeatures: IPlanFeatures = plan?.features ?? {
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
      };

      const effectiveLimits: IPlanLimits = {
        ...baseLimits,
        ...(tenant.limitOverrides || {}),
      };
      const effectiveFeatures: IPlanFeatures = {
        ...baseFeatures,
        ...(tenant.featureOverrides || {}),
      };

      req.tenantId = tenant._id as Types.ObjectId;
      req.tenant = tenant;
      req.effectivePlan = {
        planCode: (plan?.code || tenant.activePlanCode || 'FREE') as PlanCode,
        planName: plan?.name || tenant.activePlanCode || 'Free Plan',
        subscriptionStatus: subscription?.status || tenant.status,
        currentPeriodEnd: subscription?.currentPeriodEnd,
        limits: effectiveLimits,
        features: effectiveFeatures,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requirePermission(...required: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(ApiError.unauthorized());
    if (req.auth.roleKey === SYSTEM_ROLE_KEYS.PHARMACY_OWNER) return next();

    const hasAll = required.every((perm) => req.auth!.permissions.includes(perm));
    if (!hasAll) {
      return next(
        ApiError.forbidden('You do not have permission to perform this action', 'PERMISSION_DENIED', {
          required,
        })
      );
    }
    return next();
  };
}

export function requireFeature(feature: PlanFeature) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.effectivePlan) {
      return next(ApiError.forbidden('Subscription context unavailable'));
    }
    if (!req.effectivePlan.features[feature]) {
      return next(
        ApiError.paymentRequired(
          `Your current plan (${req.effectivePlan.planName}) does not include this feature. Upgrade your subscription to unlock it.`,
          { feature, currentPlan: req.effectivePlan.planCode }
        )
      );
    }
    return next();
  };
}

/**
 * Validates and resolves the active branchId within the authenticated tenant.
 * Ensures cross-tenant branch references are rejected with 403/404.
 */
export async function resolveBranchId(
  req: Request,
  requestedBranchId?: string | null,
  options: { required?: boolean } = { required: true }
): Promise<Types.ObjectId | undefined> {
  if (!req.tenantId || !req.auth) {
    throw ApiError.unauthorized();
  }

  const candidateId =
    requestedBranchId ||
    (typeof req.headers['x-branch-id'] === 'string' ? req.headers['x-branch-id'] : undefined) ||
    (typeof req.query.branchId === 'string' ? req.query.branchId : undefined);

  if (candidateId === 'ALL') {
    if (options.required) {
      throw ApiError.badRequest('A specific branch must be selected for this action');
    }
    return undefined;
  }

  const targetIdStr = candidateId || req.auth.defaultBranchId?.toString();
  if (!targetIdStr) {
    if (!options.required) return undefined;
    const mainBranch = await Branch.findOne({ tenantId: req.tenantId, isActive: true })
      .sort({ isMain: -1, createdAt: 1 })
      .lean();
    if (!mainBranch) {
      throw ApiError.badRequest('No active branch configured for this pharmacy');
    }
    return mainBranch._id as Types.ObjectId;
  }

  if (!Types.ObjectId.isValid(targetIdStr)) {
    throw ApiError.badRequest('Invalid branchId format');
  }

  const branchObjectId = new Types.ObjectId(targetIdStr);
  const branch = await Branch.findOne({ _id: branchObjectId, tenantId: req.tenantId }).lean();
  if (!branch) {
    throw ApiError.forbidden('Branch does not belong to your pharmacy tenant');
  }

  const isOwner = req.auth.roleKey === SYSTEM_ROLE_KEYS.PHARMACY_OWNER;
  if (
    !isOwner &&
    req.auth.allowedBranchIds.length > 0 &&
    !req.auth.allowedBranchIds.some((id) => id.equals(branchObjectId))
  ) {
    throw ApiError.forbidden('You are not authorized to access this branch');
  }

  return branchObjectId;
}
