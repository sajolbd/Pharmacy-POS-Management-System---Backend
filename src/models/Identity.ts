import mongoose, { Document, Schema, Types } from 'mongoose';
import { Permission } from '../config/permissions';
import { invalidateAuthCache } from '../utils/cacheInvalidation';

export interface IBranch extends Document {
  tenantId: Types.ObjectId;
  name: string;
  code: string;
  address: string;
  phone: string;
  email?: string;
  drugLicenseNumber?: string;
  managerName?: string;
  isMain: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const branchSchema = new Schema<IBranch>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, uppercase: true, trim: true },
    address: { type: String, default: '' },
    phone: { type: String, default: '' },
    email: { type: String, lowercase: true, trim: true },
    drugLicenseNumber: { type: String, default: '' },
    managerName: { type: String, default: '' },
    isMain: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

branchSchema.index({ tenantId: 1, code: 1 }, { unique: true });
branchSchema.index({ tenantId: 1, isActive: 1 });


branchSchema.post(
  ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'findOneAndDelete', 'deleteMany'],
  function dropCachedBranch() {
    invalidateAuthCache('branch');
  }
);

export const Branch = mongoose.model<IBranch>('Branch', branchSchema);

export interface IRole extends Document {
  tenantId: Types.ObjectId;
  key: string;
  name: string;
  description?: string;
  permissions: Permission[];
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const roleSchema = new Schema<IRole>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    key: { type: String, required: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    permissions: [{ type: String }],
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true }
);

roleSchema.index({ tenantId: 1, key: 1 }, { unique: true });


roleSchema.post(
  ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'findOneAndDelete', 'deleteMany'],
  function dropCachedRole() {
    invalidateAuthCache('user');
  }
);

export const Role = mongoose.model<IRole>('Role', roleSchema);

export interface IUser extends Document {
  tenantId: Types.ObjectId | null;
  name: string;
  email: string;
  phone?: string;
  passwordHash: string;
  isSuperAdmin: boolean;
  roleKey: string;
  roleId?: Types.ObjectId;
  allowedBranchIds: Types.ObjectId[];
  defaultBranchId?: Types.ObjectId;
  isActive: boolean;
  lastLoginAt?: Date;
  resetPasswordCodeHash?: string;
  resetPasswordExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', default: null, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, default: '' },
    passwordHash: { type: String, required: true, select: false },
    isSuperAdmin: { type: Boolean, default: false, index: true },
    roleKey: { type: String, required: true, uppercase: true, trim: true },
    roleId: { type: Schema.Types.ObjectId, ref: 'Role' },
    allowedBranchIds: [{ type: Schema.Types.ObjectId, ref: 'Branch' }],
    defaultBranchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date },
    resetPasswordCodeHash: { type: String, select: false },
    resetPasswordExpiresAt: { type: Date, select: false },
  },
  { timestamps: true }
);

userSchema.index({ tenantId: 1, isActive: 1 });
userSchema.index({ tenantId: 1, roleKey: 1 });


userSchema.post(
  ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'findOneAndDelete', 'deleteMany'],
  function dropCachedUser() {
    invalidateAuthCache('user');
  }
);

export const User = mongoose.model<IUser>('User', userSchema);

export interface IRefreshToken extends Document {
  userId: Types.ObjectId;
  tenantId: Types.ObjectId | null;
  tokenHash: string;
  expiresAt: Date;
  revokedAt?: Date;
  userAgent?: string;
  ipAddress?: string;
  createdAt: Date;
}

const refreshTokenSchema = new Schema<IRefreshToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', default: null },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    revokedAt: { type: Date },
    userAgent: { type: String },
    ipAddress: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const RefreshToken = mongoose.model<IRefreshToken>('RefreshToken', refreshTokenSchema);
