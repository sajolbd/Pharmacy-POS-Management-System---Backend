import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { ALL_TENANT_PERMISSIONS, PERMISSIONS, SYSTEM_ROLE_KEYS } from '../config/permissions';
import {
  requireAuth,
  requireFeature,
  requirePermission,
  requireTenant,
} from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { Branch, Role, User } from '../models/Identity';
import { Announcement, AuditLog } from '../models/Platform';
import { Subscription, SubscriptionPayment } from '../models/Subscription';
import { PlanCode, SubscriptionPlan } from '../models/SubscriptionPlan';
import { Tenant } from '../models/Tenant';
import { recordAuditLog } from '../services/auditService';
import {
  assertQuota,
  calculateSubscriptionPrice,
  changeTenantSubscription,
  ensureDefaultPlans,
  getTenantUsage,
} from '../services/subscriptionService';
import { ApiError } from '../utils/ApiError';
import {
  asyncHandler,
  buildPaginationMeta,
  escapeRegex,
  parsePagination,
  sendSuccess,
} from '../utils/http';

const router = Router();
router.use(requireAuth);

// --- Profile, Settings, Onboarding & Billing (allowed even if trial expired so tenant can renew!) ---
const billingScope = requireTenant({ allowInactiveSubscription: true });

router.get(
  '/profile',
  billingScope,
  asyncHandler(async (req, res) => {
    const [usage, branches] = await Promise.all([
      getTenantUsage(req.tenantId!),
      Branch.find({ tenantId: req.tenantId }).sort({ isMain: -1, createdAt: 1 }).lean(),
    ]);
    sendSuccess(res, {
      tenant: req.tenant,
      effectivePlan: req.effectivePlan,
      usage,
      branches,
    });
  })
);

const updateProfileSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  customSubdomain: z.string().max(40).optional(),
  profile: z
    .object({
      legalName: z.string().max(150).optional(),
      tagline: z.string().max(160).optional(),
      logoUrl: z.string().max(2000000).optional(),
      email: z.string().email().optional(),
      phone: z.string().min(5).max(30).optional(),
      address: z.string().max(300).optional(),
      city: z.string().max(80).optional(),
      tradeLicense: z.string().max(80).optional(),
      drugLicense: z.string().max(80).optional(),
      binNumber: z.string().max(80).optional(),
      website: z.string().max(200).optional(),
    })
    .optional(),
});

router.patch(
  '/profile',
  billingScope,
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  validateBody(updateProfileSchema),
  asyncHandler(async (req, res) => {
    const updates: Record<string, unknown> = {};
    if (req.body.name) updates.name = req.body.name.trim();
    if (req.body.customSubdomain !== undefined) {
      const cleaned = req.body.customSubdomain
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '');
      if (cleaned) {
        const conflict = await Tenant.findOne({
          customSubdomain: cleaned,
          _id: { $ne: req.tenantId },
        }).lean();
        if (conflict) throw ApiError.conflict('Custom subdomain is already taken');
        updates.customSubdomain = cleaned;
      }
    }
    if (req.body.profile) {
      for (const [k, v] of Object.entries(req.body.profile)) {
        if (v !== undefined) updates[`profile.${k}`] = v;
      }
    }

    const updated = await Tenant.findByIdAndUpdate(req.tenantId, { $set: updates }, { new: true });
    await recordAuditLog({
      req,
      module: 'SETTINGS',
      action: 'PROFILE_UPDATED',
      entityType: 'Tenant',
      entityId: req.tenantId,
      summary: 'Updated pharmacy profile and business licensing information',
    });

    sendSuccess(res, updated, 200, undefined, 'Shop profile updated');
  })
);

router.patch(
  '/settings',
  billingScope,
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  asyncHandler(async (req, res) => {
    const allowedKeys = [
      'currency',
      'currencySymbol',
      'vatRate',
      'vatInclusive',
      'invoicePrefix',
      'thermalPaperWidth',
      'showLogoOnReceipt',
      'showBatchOnReceipt',
      'showDoctorOnReceipt',
      'receiptHeader',
      'receiptFooter',
      'loyaltyEnabled',
      'loyaltyEarnPerAmount',
      'loyaltyRedeemValue',
      'defaultLowStockThreshold',
      'expiryWarningDays',
      'paymentMethods',
    ];
    const setPayload: Record<string, unknown> = {};
    for (const key of allowedKeys) {
      if (req.body[key] !== undefined) {
        setPayload[`settings.${key}`] = req.body[key];
      }
    }

    const updated = await Tenant.findByIdAndUpdate(
      req.tenantId,
      { $set: setPayload },
      { new: true }
    );
    await recordAuditLog({
      req,
      module: 'SETTINGS',
      action: 'SETTINGS_UPDATED',
      entityType: 'Tenant',
      entityId: req.tenantId,
      summary: 'Updated invoice, tax/BDT, loyalty, and payment settings',
    });

    sendSuccess(res, updated, 200, undefined, 'Pharmacy settings saved');
  })
);

// Onboarding Wizard completion
const onboardingSchema = z.object({
  pharmacyName: z.string().min(2).max(120),
  customSubdomain: z.string().max(40).optional(),
  phone: z.string().min(5).max(30),
  address: z.string().min(2).max(300),
  city: z.string().max(80).optional(),
  tradeLicense: z.string().max(80).optional(),
  drugLicense: z.string().max(80).optional(),
  logoUrl: z.string().max(2000000).optional(),
  branchName: z.string().min(2).max(100),
  branchCode: z.string().min(2).max(20),
  branchAddress: z.string().max(300).optional(),
  branchPhone: z.string().max(30).optional(),
  vatRate: z.number().min(0).max(50).default(0),
  invoicePrefix: z.string().min(2).max(10).default('INV'),
  thermalPaperWidth: z.enum(['58mm', '80mm']).default('80mm'),
  planCode: z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE']).optional(),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
});

router.post(
  '/onboarding',
  billingScope,
  validateBody(onboardingSchema),
  asyncHandler(async (req, res) => {
    const d = req.body;
    const tenantUpdate: Record<string, unknown> = {
      name: d.pharmacyName,
      onboardingCompleted: true,
      onboardingStep: 4,
      'profile.phone': d.phone,
      'profile.address': d.address,
      'profile.city': d.city || 'Dhaka',
      'profile.tradeLicense': d.tradeLicense || '',
      'profile.drugLicense': d.drugLicense || '',
      'settings.vatRate': d.vatRate,
      'settings.invoicePrefix': d.invoicePrefix.toUpperCase(),
      'settings.thermalPaperWidth': d.thermalPaperWidth,
    };
    if (d.logoUrl) tenantUpdate['profile.logoUrl'] = d.logoUrl;
    if (d.customSubdomain && d.customSubdomain.trim()) {
      const cleaned = d.customSubdomain.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
      const conflict = await Tenant.findOne({
        customSubdomain: cleaned,
        _id: { $ne: req.tenantId },
      }).lean();
      if (!conflict) tenantUpdate.customSubdomain = cleaned;
    }

    const updatedTenant = await Tenant.findByIdAndUpdate(
      req.tenantId,
      { $set: tenantUpdate },
      { new: true }
    );

    await Branch.findOneAndUpdate(
      { tenantId: req.tenantId, isMain: true },
      {
        $set: {
          name: d.branchName,
          code: d.branchCode.toUpperCase(),
          address: d.branchAddress || d.address,
          phone: d.branchPhone || d.phone,
          drugLicenseNumber: d.drugLicense || '',
        },
      }
    );

    if (d.planCode && d.planCode !== req.tenant?.activePlanCode) {
      await changeTenantSubscription({
        tenantId: req.tenantId!,
        planCode: d.planCode as PlanCode,
        billingCycle: d.billingCycle || 'MONTHLY',
        gateway: 'MANUAL',
        startTrial: d.planCode !== 'FREE',
        userId: req.auth!.userId,
      });
    }

    await recordAuditLog({
      req,
      module: 'TENANT',
      action: 'ONBOARDING_COMPLETED',
      entityType: 'Tenant',
      entityId: req.tenantId,
      summary: `Completed pharmacy onboarding wizard for "${d.pharmacyName}"`,
    });

    sendSuccess(res, updatedTenant, 200, undefined, 'Pharmacy onboarding complete');
  })
);

// Announcements for tenant
router.get(
  '/announcements',
  billingScope,
  asyncHandler(async (req, res) => {
    const now = new Date();
    const list = await Announcement.find({
      isActive: true,
      $and: [
        { $or: [{ startsAt: null }, { startsAt: { $exists: false } }, { startsAt: { $lte: now } }] },
        { $or: [{ endsAt: null }, { endsAt: { $exists: false } }, { endsAt: { $gte: now } }] },
        {
          $or: [
            { targetPlans: { $size: 0 } },
            { targetPlans: req.effectivePlan?.planCode || 'FREE' },
          ],
        },
      ],
    })
      .sort({ createdAt: -1 })
      .lean();
    sendSuccess(res, list);
  })
);

// Subscription & Billing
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

// --- Active Tenant Management (Branches, Roles, Users, Audit Logs) ---
const activeScope = requireTenant();

// Branches CRUD
router.get(
  '/branches',
  activeScope,
  asyncHandler(async (req, res) => {
    const branches = await Branch.find({ tenantId: req.tenantId })
      .sort({ isMain: -1, createdAt: 1 })
      .lean();
    sendSuccess(res, branches);
  })
);

const branchSchema = z.object({
  name: z.string().min(2).max(100),
  code: z.string().min(2).max(20),
  address: z.string().max(300).optional().default(''),
  phone: z.string().max(30).optional().default(''),
  email: z.string().email().optional().or(z.literal('')),
  drugLicenseNumber: z.string().max(80).optional().default(''),
  managerName: z.string().max(100).optional().default(''),
  isActive: z.boolean().optional().default(true),
});

router.post(
  '/branches',
  activeScope,
  requirePermission(PERMISSIONS.BRANCHES_MANAGE),
  validateBody(branchSchema),
  asyncHandler(async (req, res) => {
    const existingCount = await Branch.countDocuments({ tenantId: req.tenantId, isActive: true });
    if (existingCount >= 1 && !req.effectivePlan!.features.multiBranch) {
      throw ApiError.paymentRequired(
        'Multi-branch support requires Basic, Professional, or Enterprise plan.'
      );
    }
    await assertQuota(req.tenantId!, req.effectivePlan!.limits, 'maxBranches');

    const branch = await Branch.create({
      ...req.body,
      code: req.body.code.toUpperCase().trim(),
      tenantId: req.tenantId,
      isMain: existingCount === 0,
    });

    // Automatically grant owner access to new branch
    await User.updateMany(
      { tenantId: req.tenantId, roleKey: SYSTEM_ROLE_KEYS.PHARMACY_OWNER },
      { $addToSet: { allowedBranchIds: branch._id } }
    );

    await recordAuditLog({
      req,
      branchId: branch._id as Types.ObjectId,
      module: 'BRANCH',
      action: 'CREATE',
      entityType: 'Branch',
      entityId: branch._id as Types.ObjectId,
      summary: `Created branch "${branch.name}" (${branch.code})`,
    });

    sendSuccess(res, branch, 201, undefined, 'Branch created');
  })
);

router.patch(
  '/branches/:id',
  activeScope,
  requirePermission(PERMISSIONS.BRANCHES_MANAGE),
  asyncHandler(async (req, res) => {
    const { tenantId: _strip, isMain: _ignoreMain, ...body } = req.body || {};
    const branch = await Branch.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenantId },
      { $set: body },
      { new: true, runValidators: true }
    );
    if (!branch) throw ApiError.notFound('Branch not found');

    await recordAuditLog({
      req,
      branchId: branch._id as Types.ObjectId,
      module: 'BRANCH',
      action: 'UPDATE',
      entityType: 'Branch',
      entityId: branch._id as Types.ObjectId,
      summary: `Updated branch "${branch.name}"`,
    });
    sendSuccess(res, branch, 200, undefined, 'Branch updated');
  })
);

// Roles & Permissions CRUD
router.get(
  '/roles',
  activeScope,
  asyncHandler(async (req, res) => {
    const roles = await Role.find({ tenantId: req.tenantId })
      .sort({ isSystem: -1, createdAt: 1 })
      .lean();
    sendSuccess(res, { roles, availablePermissions: ALL_TENANT_PERMISSIONS });
  })
);

const roleCreateSchema = z.object({
  name: z.string().min(2).max(60),
  key: z.string().min(2).max(40).optional(),
  description: z.string().max(240).optional().default(''),
  permissions: z.array(z.string()).min(1),
});

router.post(
  '/roles',
  activeScope,
  requirePermission(PERMISSIONS.ROLES_MANAGE),
  requireFeature('customRoles'),
  validateBody(roleCreateSchema),
  asyncHandler(async (req, res) => {
    const key = (req.body.key || req.body.name)
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/(^_|_$)/g, '');

    const validPerms = req.body.permissions.filter((p: string) =>
      (ALL_TENANT_PERMISSIONS as string[]).includes(p)
    );
    const role = await Role.create({
      tenantId: req.tenantId,
      key,
      name: req.body.name.trim(),
      description: req.body.description,
      permissions: validPerms,
      isSystem: false,
    });

    await recordAuditLog({
      req,
      module: 'ROLE',
      action: 'CREATE',
      entityType: 'Role',
      entityId: role._id as Types.ObjectId,
      summary: `Created custom role "${role.name}" with ${validPerms.length} permissions`,
    });

    sendSuccess(res, role, 201, undefined, 'Custom role created');
  })
);

router.patch(
  '/roles/:id',
  activeScope,
  requirePermission(PERMISSIONS.ROLES_MANAGE),
  asyncHandler(async (req, res) => {
    const role = await Role.findOne({ _id: req.params.id, tenantId: req.tenantId });
    if (!role) throw ApiError.notFound('Role not found');
    if (role.key === SYSTEM_ROLE_KEYS.PHARMACY_OWNER) {
      throw ApiError.badRequest('Pharmacy Owner permissions cannot be restricted');
    }

    if (req.body.name) role.name = req.body.name;
    if (req.body.description !== undefined) role.description = req.body.description;
    if (Array.isArray(req.body.permissions)) {
      role.permissions = req.body.permissions.filter((p: string) =>
        (ALL_TENANT_PERMISSIONS as string[]).includes(p)
      );
    }
    await role.save();
    sendSuccess(res, role, 200, undefined, 'Role updated');
  })
);

router.delete(
  '/roles/:id',
  activeScope,
  requirePermission(PERMISSIONS.ROLES_MANAGE),
  asyncHandler(async (req, res) => {
    const role = await Role.findOne({ _id: req.params.id, tenantId: req.tenantId });
    if (!role) throw ApiError.notFound('Role not found');
    if (role.isSystem) throw ApiError.badRequest('Built-in system roles cannot be deleted');

    const assignedUsers = await User.countDocuments({ tenantId: req.tenantId, roleId: role._id });
    if (assignedUsers > 0) {
      throw ApiError.badRequest('Reassign users away from this role before deleting it');
    }
    await role.deleteOne();
    sendSuccess(res, { deleted: true });
  })
);

// Staff Users CRUD
router.get(
  '/users',
  activeScope,
  requirePermission(PERMISSIONS.USERS_VIEW),
  asyncHandler(async (req, res) => {
    const users = await User.find({ tenantId: req.tenantId })
      .populate('roleId', 'name key')
      .populate('allowedBranchIds', 'name code')
      .populate('defaultBranchId', 'name code')
      .select('-passwordHash')
      .sort({ createdAt: -1 })
      .lean();
    sendSuccess(res, users);
  })
);

const createUserSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email(),
  phone: z.string().max(30).optional().default(''),
  password: z.string().min(6).max(100),
  roleId: z.string().optional(),
  roleKey: z.string().optional(),
  allowedBranchIds: z.array(z.string()).default([]),
  defaultBranchId: z.string().optional(),
});

router.post(
  '/users',
  activeScope,
  requirePermission(PERMISSIONS.USERS_MANAGE),
  validateBody(createUserSchema),
  asyncHandler(async (req, res) => {
    await assertQuota(req.tenantId!, req.effectivePlan!.limits, 'maxUsers');

    const normalizedEmail = req.body.email.trim().toLowerCase();
    const exists = await User.findOne({ email: normalizedEmail }).lean();
    if (exists) throw ApiError.conflict('A user with this email already exists');

    let role = null;
    if (req.body.roleId) {
      role = await Role.findOne({ _id: req.body.roleId, tenantId: req.tenantId }).lean();
    } else if (req.body.roleKey) {
      role = await Role.findOne({
        key: req.body.roleKey.toUpperCase(),
        tenantId: req.tenantId,
      }).lean();
    }
    if (!role) throw ApiError.badRequest('Valid pharmacy role is required');

    // Validate all branchIds belong to THIS tenant
    const validBranches = await Branch.find({
      tenantId: req.tenantId,
      ...(req.body.allowedBranchIds.length > 0
        ? { _id: { $in: req.body.allowedBranchIds.map((id: string) => new Types.ObjectId(id)) } }
        : {}),
    }).lean();

    const allowedBranchIds = validBranches.map((b) => b._id as Types.ObjectId);
    const defaultBranchId =
      req.body.defaultBranchId &&
      allowedBranchIds.some((id) => id.toString() === req.body.defaultBranchId)
        ? new Types.ObjectId(req.body.defaultBranchId)
        : allowedBranchIds[0];

    const passwordHash = await bcrypt.hash(req.body.password, 10);
    const user = await User.create({
      tenantId: req.tenantId,
      name: req.body.name.trim(),
      email: normalizedEmail,
      phone: req.body.phone,
      passwordHash,
      isSuperAdmin: false,
      roleKey: role.key,
      roleId: role._id,
      allowedBranchIds,
      defaultBranchId,
      isActive: true,
    });

    await recordAuditLog({
      req,
      module: 'USER',
      action: 'CREATE',
      entityType: 'User',
      entityId: user._id as Types.ObjectId,
      summary: `Created staff user ${user.name} (${role.name})`,
    });

    const sanitized = await User.findById(user._id)
      .select('-passwordHash')
      .populate('roleId', 'name key')
      .populate('allowedBranchIds', 'name code')
      .lean();
    sendSuccess(res, sanitized, 201, undefined, 'Staff user created');
  })
);

router.patch(
  '/users/:id',
  activeScope,
  requirePermission(PERMISSIONS.USERS_MANAGE),
  asyncHandler(async (req, res) => {
    const user = await User.findOne({ _id: req.params.id, tenantId: req.tenantId });
    if (!user) throw ApiError.notFound('User not found');

    if (req.body.name) user.name = req.body.name.trim();
    if (req.body.phone !== undefined) user.phone = req.body.phone;
    if (typeof req.body.isActive === 'boolean') {
      if (user._id.equals(req.auth!.userId) && !req.body.isActive) {
        throw ApiError.badRequest('You cannot deactivate your own account');
      }
      user.isActive = req.body.isActive;
    }
    if (req.body.roleId) {
      const role = await Role.findOne({ _id: req.body.roleId, tenantId: req.tenantId }).lean();
      if (!role) throw ApiError.badRequest('Role not found in this pharmacy');
      user.roleId = role._id as Types.ObjectId;
      user.roleKey = role.key;
    }
    if (Array.isArray(req.body.allowedBranchIds)) {
      const validBranches = await Branch.find({
        tenantId: req.tenantId,
        _id: { $in: req.body.allowedBranchIds },
      }).lean();
      user.allowedBranchIds = validBranches.map((b) => b._id as Types.ObjectId);
      if (
        req.body.defaultBranchId &&
        user.allowedBranchIds.some((id) => id.toString() === req.body.defaultBranchId)
      ) {
        user.defaultBranchId = new Types.ObjectId(req.body.defaultBranchId);
      } else if (user.allowedBranchIds[0]) {
        user.defaultBranchId = user.allowedBranchIds[0];
      }
    }
    if (req.body.password && typeof req.body.password === 'string' && req.body.password.length >= 6) {
      user.passwordHash = await bcrypt.hash(req.body.password, 10);
    }

    await user.save();

    await recordAuditLog({
      req,
      module: 'USER',
      action: 'UPDATE',
      entityType: 'User',
      entityId: user._id as Types.ObjectId,
      summary: `Updated staff user ${user.name} (${user.roleKey})`,
    });

    const sanitized = await User.findById(user._id)
      .select('-passwordHash')
      .populate('roleId', 'name key')
      .populate('allowedBranchIds', 'name code')
      .lean();
    sendSuccess(res, sanitized, 200, undefined, 'User updated');
  })
);

// Tenant-isolated Audit Logs
router.get(
  '/audit-logs',
  activeScope,
  requirePermission(PERMISSIONS.AUDIT_LOGS_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (typeof req.query.module === 'string' && req.query.module !== 'ALL') {
      filter.module = req.query.module;
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [{ summary: rx }, { actorEmail: rx }, { action: rx }];
    }

    const [logs, total] = await Promise.all([
      AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      AuditLog.countDocuments(filter),
    ]);

    sendSuccess(res, logs, 200, buildPaginationMeta(total, page, limit));
  })
);

export default router;
