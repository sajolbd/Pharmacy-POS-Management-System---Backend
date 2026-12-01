import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt, { SignOptions } from 'jsonwebtoken';
import { Types } from 'mongoose';
import { env } from '../config/env';
import { DEFAULT_ROLE_PERMISSIONS, SYSTEM_ROLE_KEYS } from '../config/permissions';
import { ExpenseCategory } from '../models/Finance';
import { Branch, IUser, RefreshToken, Role, User } from '../models/Identity';
import { Announcement, PlatformSetting } from '../models/Platform';
import { Subscription } from '../models/Subscription';
import { PlanCode, SubscriptionPlan } from '../models/SubscriptionPlan';
import { Tenant } from '../models/Tenant';
import { ApiError } from '../utils/ApiError';
import { recordAuditLog } from './auditService';
import { nextSequenceNumber } from './sequenceService';
import {
  changeTenantSubscription,
  ensureDefaultPlans,
  getTenantUsage,
  resolveEffectivePlan,
} from './subscriptionService';

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function signAccessToken(user: {
  _id: Types.ObjectId;
  email: string;
  isSuperAdmin: boolean;
  tenantId: Types.ObjectId | null;
  roleKey: string;
}): string {
  return jwt.sign(
    {
      sub: user._id.toString(),
      email: user.email,
      isSuperAdmin: user.isSuperAdmin,
      tenantId: user.tenantId ? user.tenantId.toString() : null,
      roleKey: user.roleKey,
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'] }
  );
}

export async function issueTokenPair(
  user: Pick<IUser, '_id' | 'email' | 'isSuperAdmin' | 'tenantId' | 'roleKey'>,
  meta?: { userAgent?: string; ipAddress?: string }
) {
  const accessToken = signAccessToken({
    _id: user._id as Types.ObjectId,
    email: user.email,
    isSuperAdmin: user.isSuperAdmin,
    tenantId: user.tenantId ? new Types.ObjectId(user.tenantId) : null,
    roleKey: user.roleKey,
  });

  const rawRefreshToken = crypto.randomBytes(48).toString('hex');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await RefreshToken.create({
    userId: user._id,
    tenantId: user.tenantId ?? null,
    tokenHash: hashToken(rawRefreshToken),
    expiresAt,
    userAgent: meta?.userAgent || '',
    ipAddress: meta?.ipAddress || '',
  });

  return { accessToken, refreshToken: rawRefreshToken, refreshExpiresAt: expiresAt };
}

export async function provisionTenantSystemRoles(tenantId: Types.ObjectId) {
  const roleDefs = [
    {
      key: SYSTEM_ROLE_KEYS.PHARMACY_OWNER,
      name: 'Pharmacy Owner',
      description: 'Full control over pharmacy branches, billing, staff, and operations',
      permissions: DEFAULT_ROLE_PERMISSIONS.PHARMACY_OWNER,
      isSystem: true,
    },
    {
      key: SYSTEM_ROLE_KEYS.BRANCH_MANAGER,
      name: 'Branch Manager',
      description: 'Manages branch operations, inventory, purchases, finances, and reports',
      permissions: DEFAULT_ROLE_PERMISSIONS.BRANCH_MANAGER,
      isSystem: true,
    },
    {
      key: SYSTEM_ROLE_KEYS.PHARMACIST,
      name: 'Pharmacist',
      description: 'Handles prescriptions, POS dispensing, medicine catalog, and expiry control',
      permissions: DEFAULT_ROLE_PERMISSIONS.PHARMACIST,
      isSystem: true,
    },
    {
      key: SYSTEM_ROLE_KEYS.CASHIER,
      name: 'Cashier',
      description: 'Operates POS counter billing, customer lookup, and cash register shifts',
      permissions: DEFAULT_ROLE_PERMISSIONS.CASHIER,
      isSystem: true,
    },
  ];

  const created = [];
  for (const def of roleDefs) {
    const doc = await Role.findOneAndUpdate(
      { tenantId, key: def.key },
      { $setOnInsert: { tenantId, ...def } },
      { upsert: true, new: true }
    );
    created.push(doc);
  }
  return created;
}

export async function provisionDefaultExpenseCategories(tenantId: Types.ObjectId) {
  const defaults = [
    { name: 'Shop Rent', description: 'Monthly pharmacy premise lease' },
    { name: 'Electricity & Utilities', description: 'Power, AC, water, and internet bills' },
    { name: 'Staff Salaries', description: 'Pharmacist, cashier, and staff payroll' },
    { name: 'Packaging & Supplies', description: 'Bags, thermal rolls, labels, stationery' },
    { name: 'Maintenance & Repairs', description: 'Equipment, refrigerator, and shop upkeep' },
    { name: 'Delivery & Transport', description: 'Medicine delivery and logistics' },
    { name: 'License & Regulatory', description: 'DGDA drug license and trade license fees' },
  ];

  for (const cat of defaults) {
    await ExpenseCategory.findOneAndUpdate(
      { tenantId, name: cat.name },
      { $setOnInsert: { tenantId, ...cat, isActive: true } },
      { upsert: true }
    );
  }
}

export async function registerPharmacyOwner(input: {
  pharmacyName: string;
  ownerName: string;
  email: string;
  password: string;
  phone: string;
  address?: string;
  planCode?: PlanCode;
  billingCycle?: 'MONTHLY' | 'YEARLY';
  customSubdomain?: string;
  meta?: { userAgent?: string; ipAddress?: string };
}) {
  await ensureDefaultPlans();

  const normalizedEmail = input.email.trim().toLowerCase();
  const existingUser = await User.findOne({ email: normalizedEmail }).lean();
  if (existingUser) {
    throw ApiError.conflict('An account with this email already exists', 'EMAIL_EXISTS');
  }

  const baseSlug = input.pharmacyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 32);
  const slug = `${baseSlug || 'pharmacy'}-${Math.random().toString(36).slice(2, 6)}`;

  let customSubdomain: string | undefined;
  if (input.customSubdomain && input.customSubdomain.trim()) {
    customSubdomain = input.customSubdomain
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '');
    const exists = await Tenant.findOne({ customSubdomain }).lean();
    if (exists) {
      throw ApiError.conflict('That custom subdomain is already claimed');
    }
  }

  const platformSettings = await PlatformSetting.findOne({ key: 'default' }).lean();
  const requireApproval = platformSettings?.subscriptionConfig?.requireAdminApproval ?? false;

  const tenantCode = await nextSequenceNumber('PLATFORM', 'PHM', 4);
  const selectedPlanCode: PlanCode = input.planCode || 'PROFESSIONAL';
  const plan =
    (await SubscriptionPlan.findOne({ code: selectedPlanCode, isActive: true }).lean()) ||
    (await SubscriptionPlan.findOne({ code: 'FREE' }).lean());

  const tenant = await Tenant.create({
    tenantCode,
    name: input.pharmacyName.trim(),
    slug,
    ...(customSubdomain ? { customSubdomain } : {}),
    status: requireApproval ? 'PENDING_APPROVAL' : selectedPlanCode === 'FREE' ? 'ACTIVE' : 'TRIAL',
    onboardingCompleted: false,
    onboardingStep: 1,
    activePlanCode: (plan?.code || 'FREE') as PlanCode,
    profile: {
      legalName: input.pharmacyName.trim(),
      email: normalizedEmail,
      phone: input.phone.trim(),
      address: input.address?.trim() || 'Dhaka, Bangladesh',
    },
  });

  const roles = await provisionTenantSystemRoles(tenant._id as Types.ObjectId);
  const ownerRole = roles.find((r) => r.key === SYSTEM_ROLE_KEYS.PHARMACY_OWNER)!;

  const mainBranch = await Branch.create({
    tenantId: tenant._id,
    name: 'Main Branch',
    code: 'BR-01',
    address: input.address?.trim() || 'Dhaka, Bangladesh',
    phone: input.phone.trim(),
    email: normalizedEmail,
    managerName: input.ownerName.trim(),
    isMain: true,
    isActive: true,
  });

  const passwordHash = await bcrypt.hash(input.password, 10);
  const owner = await User.create({
    tenantId: tenant._id,
    name: input.ownerName.trim(),
    email: normalizedEmail,
    phone: input.phone.trim(),
    passwordHash,
    isSuperAdmin: false,
    roleKey: SYSTEM_ROLE_KEYS.PHARMACY_OWNER,
    roleId: ownerRole._id,
    allowedBranchIds: [mainBranch._id],
    defaultBranchId: mainBranch._id,
    isActive: true,
    lastLoginAt: new Date(),
  });

  tenant.ownerId = owner._id as Types.ObjectId;
  await tenant.save();

  await provisionDefaultExpenseCategories(tenant._id as Types.ObjectId);

  // Start trial (or Free active plan) immediately
  await changeTenantSubscription({
    tenantId: tenant._id as Types.ObjectId,
    planCode: (plan?.code || 'FREE') as PlanCode,
    billingCycle: input.billingCycle || 'MONTHLY',
    gateway: 'MANUAL',
    startTrial: selectedPlanCode !== 'FREE',
    userId: owner._id as Types.ObjectId,
  });

  if (requireApproval) {
    await Tenant.findByIdAndUpdate(tenant._id, { status: 'PENDING_APPROVAL' });
  }

  await recordAuditLog({
    tenantId: tenant._id as Types.ObjectId,
    branchId: mainBranch._id as Types.ObjectId,
    actor: {
      id: owner._id as Types.ObjectId,
      email: owner.email,
      name: owner.name,
      role: owner.roleKey,
    },
    module: 'TENANT',
    action: 'REGISTER',
    entityType: 'Tenant',
    entityId: tenant._id as Types.ObjectId,
    summary: `New pharmacy "${tenant.name}" (${tenant.tenantCode}) registered on ${selectedPlanCode} plan`,
  });

  const tokens = await issueTokenPair(owner, input.meta);
  const sessionData = await buildSessionPayload(owner._id as Types.ObjectId);

  return { ...tokens, ...sessionData };
}

export async function loginWithEmailPassword(
  email: string,
  password: string,
  meta?: { userAgent?: string; ipAddress?: string }
) {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await User.findOne({ email: normalizedEmail }).select('+passwordHash');
  if (!user) {
    throw ApiError.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  }
  if (!user.isActive) {
    throw ApiError.forbidden('Your user account has been deactivated. Contact your administrator.');
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    throw ApiError.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  if (!user.isSuperAdmin && user.tenantId) {
    const tenant = await Tenant.findById(user.tenantId).lean();
    if (!tenant) throw ApiError.notFound('Associated pharmacy tenant not found');
    if (tenant.status === 'SUSPENDED') {
      throw ApiError.forbidden(
        `This pharmacy account is suspended${tenant.suspendedReason ? `: ${tenant.suspendedReason}` : ''}.`
      );
    }
  }

  user.lastLoginAt = new Date();
  await user.save();

  await recordAuditLog({
    tenantId: user.tenantId ?? null,
    branchId: user.defaultBranchId ?? null,
    actor: {
      id: user._id as Types.ObjectId,
      email: user.email,
      name: user.name,
      role: user.roleKey,
    },
    module: 'AUTH',
    action: 'LOGIN',
    entityType: 'User',
    entityId: user._id as Types.ObjectId,
    summary: `${user.name} (${user.roleKey}) signed in`,
  });

  const tokens = await issueTokenPair(user, meta);
  const sessionData = await buildSessionPayload(user._id as Types.ObjectId);

  return { ...tokens, ...sessionData };
}

export async function rotateRefreshToken(
  rawRefreshToken: string,
  meta?: { userAgent?: string; ipAddress?: string }
) {
  const tokenHash = hashToken(rawRefreshToken);
  const stored = await RefreshToken.findOne({ tokenHash });
  if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
    throw ApiError.unauthorized('Refresh token is invalid or expired', 'INVALID_REFRESH_TOKEN');
  }

  const user = await User.findById(stored.userId);
  if (!user || !user.isActive) {
    throw ApiError.unauthorized('Account is no longer active');
  }

  stored.revokedAt = new Date();
  await stored.save();

  const tokens = await issueTokenPair(user, meta);
  const sessionData = await buildSessionPayload(user._id as Types.ObjectId);
  return { ...tokens, ...sessionData };
}

export async function revokeRefreshToken(rawRefreshToken?: string) {
  if (!rawRefreshToken) return;
  await RefreshToken.updateOne(
    { tokenHash: hashToken(rawRefreshToken), revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } }
  );
}

export async function buildSessionPayload(userId: Types.ObjectId) {
  const user = await User.findById(userId).lean();
  if (!user) throw ApiError.unauthorized('User not found');

  if (user.isSuperAdmin) {
    const platformSettings = await PlatformSetting.findOne({ key: 'default' }).lean();
    return {
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        phone: user.phone,
        isSuperAdmin: true,
        roleKey: user.roleKey,
        permissions: ['*'],
        tenantId: null,
        allowedBranchIds: [],
        defaultBranchId: null,
      },
      tenant: null,
      branches: [],
      subscription: null,
      effectivePlan: null,
      usage: null,
      announcements: [],
      platformBranding: platformSettings?.branding || {
        platformName: 'PharmaCookies Cloud',
        tagline: 'Multi-Tenant Pharmacy POS & Healthcare SaaS',
      },
    };
  }

  const tenantId = new Types.ObjectId(user.tenantId!);
  const [tenant, role, allBranches, subscription, effectivePlan, usage, platformSettings] =
    await Promise.all([
      Tenant.findById(tenantId).lean(),
      user.roleId ? Role.findOne({ _id: user.roleId, tenantId }).lean() : Promise.resolve(null),
      Branch.find({ tenantId, isActive: true }).sort({ isMain: -1, createdAt: 1 }).lean(),
      Subscription.findOne({ tenantId }).sort({ createdAt: -1 }).lean(),
      resolveEffectivePlan(tenantId),
      getTenantUsage(tenantId),
      PlatformSetting.findOne({ key: 'default' }).lean(),
    ]);

  const permissions =
    (role?.permissions as string[] | undefined) ||
    DEFAULT_ROLE_PERMISSIONS[user.roleKey as keyof typeof DEFAULT_ROLE_PERMISSIONS] ||
    [];

  const isOwner = user.roleKey === SYSTEM_ROLE_KEYS.PHARMACY_OWNER;
  const branches = isOwner
    ? allBranches
    : allBranches.filter(
        (b) =>
          user.allowedBranchIds.length === 0 ||
          user.allowedBranchIds.some((id) => id.toString() === b._id.toString())
      );

  const now = new Date();
  const announcements = await Announcement.find({
    isActive: true,
    $and: [
      { $or: [{ startsAt: { $exists: false } }, { startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: { $exists: false } }, { endsAt: null }, { endsAt: { $gte: now } }] },
      {
        $or: [
          { targetPlans: { $size: 0 } },
          { targetPlans: effectivePlan.planCode },
        ],
      },
    ],
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();

  return {
    user: {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      phone: user.phone,
      isSuperAdmin: false,
      roleKey: user.roleKey,
      roleName: role?.name || user.roleKey,
      permissions,
      tenantId: tenantId.toString(),
      allowedBranchIds: (user.allowedBranchIds || []).map((id) => id.toString()),
      defaultBranchId:
        user.defaultBranchId?.toString() || branches[0]?._id?.toString() || null,
    },
    tenant,
    branches,
    subscription,
    effectivePlan,
    usage,
    announcements,
    platformBranding: platformSettings?.branding || {
      platformName: 'PharmaCookies Cloud',
      tagline: 'Multi-Tenant Pharmacy POS & Healthcare SaaS',
    },
  };
}
