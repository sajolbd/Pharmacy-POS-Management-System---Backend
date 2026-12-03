import mongoose, { Document, Schema, Types } from 'mongoose';
import { IPlanFeatures, IPlanLimits, PlanCode } from './SubscriptionPlan';
import { invalidateAuthCache } from '../utils/cacheInvalidation';

export type TenantStatus =
  | 'PENDING_APPROVAL'
  | 'TRIAL'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'SUSPENDED'
  | 'CANCELLED';

export interface ITenantProfile {
  legalName?: string;
  tagline?: string;
  logoUrl?: string;
  email: string;
  phone: string;
  address: string;
  city?: string;
  tradeLicense?: string;
  drugLicense?: string;
  binNumber?: string;
  website?: string;
}

export interface ITenantSettings {
  currency: string;
  currencySymbol: string;
  vatRate: number;
  vatInclusive: boolean;
  invoicePrefix: string;
  thermalPaperWidth: '58mm' | '80mm';
  showLogoOnReceipt: boolean;
  showBatchOnReceipt: boolean;
  showDoctorOnReceipt: boolean;
  receiptHeader: string;
  receiptFooter: string;
  loyaltyEnabled: boolean;
  loyaltyEarnPerAmount: number;
  loyaltyRedeemValue: number;
  defaultLowStockThreshold: number;
  expiryWarningDays: number;
  paymentMethods: {
    cash: boolean;
    card: boolean;
    bkash: boolean;
    nagad: boolean;
    bank: boolean;
    bkashMerchant?: string;
    nagadMerchant?: string;
    bankDetails?: string;
  };
}

export interface ITenant extends Document {
  tenantCode: string;
  name: string;
  slug: string;
  customSubdomain?: string;
  ownerId?: Types.ObjectId;
  status: TenantStatus;
  onboardingCompleted: boolean;
  onboardingStep: number;
  profile: ITenantProfile;
  settings: ITenantSettings;
  activePlanCode: PlanCode;
  activeSubscriptionId?: Types.ObjectId;
  limitOverrides?: Partial<IPlanLimits>;
  featureOverrides?: Partial<IPlanFeatures>;
  approvedAt?: Date;
  approvedBy?: Types.ObjectId;
  suspendedReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const tenantSchema = new Schema<ITenant>(
  {
    tenantCode: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    customSubdomain: { type: String, lowercase: true, trim: true, sparse: true, unique: true },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User' },
    status: {
      type: String,
      enum: ['PENDING_APPROVAL', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'],
      default: 'TRIAL',
      index: true,
    },
    onboardingCompleted: { type: Boolean, default: false },
    onboardingStep: { type: Number, default: 1, min: 1, max: 4 },
    profile: {
      legalName: { type: String, default: '' },
      tagline: { type: String, default: 'Trusted Healthcare Partner' },
      logoUrl: { type: String, default: '' },
      email: { type: String, required: true, lowercase: true, trim: true },
      phone: { type: String, required: true, trim: true },
      address: { type: String, default: '' },
      city: { type: String, default: 'Dhaka' },
      tradeLicense: { type: String, default: '' },
      drugLicense: { type: String, default: '' },
      binNumber: { type: String, default: '' },
      website: { type: String, default: '' },
    },
    settings: {
      currency: { type: String, default: 'BDT' },
      currencySymbol: { type: String, default: '৳' },
      vatRate: { type: Number, default: 0, min: 0, max: 100 },
      vatInclusive: { type: Boolean, default: false },
      invoicePrefix: { type: String, default: 'INV' },
      thermalPaperWidth: { type: String, enum: ['58mm', '80mm'], default: '80mm' },
      showLogoOnReceipt: { type: Boolean, default: true },
      showBatchOnReceipt: { type: Boolean, default: true },
      showDoctorOnReceipt: { type: Boolean, default: true },
      receiptHeader: { type: String, default: 'Thank you for choosing our pharmacy' },
      receiptFooter: {
        type: String,
        default: 'Medicines sold cannot be returned after 7 days. Keep receipt for returns.',
      },
      loyaltyEnabled: { type: Boolean, default: true },
      loyaltyEarnPerAmount: { type: Number, default: 100, min: 1 },
      loyaltyRedeemValue: { type: Number, default: 1, min: 0 },
      defaultLowStockThreshold: { type: Number, default: 15, min: 1 },
      expiryWarningDays: { type: Number, default: 60, min: 1 },
      paymentMethods: {
        cash: { type: Boolean, default: true },
        card: { type: Boolean, default: true },
        bkash: { type: Boolean, default: true },
        nagad: { type: Boolean, default: true },
        bank: { type: Boolean, default: true },
        bkashMerchant: { type: String, default: '' },
        nagadMerchant: { type: String, default: '' },
        bankDetails: { type: String, default: '' },
      },
    },
    activePlanCode: {
      type: String,
      enum: ['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'],
      default: 'FREE',
    },
    activeSubscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription' },
    limitOverrides: { type: Schema.Types.Mixed, default: {} },
    featureOverrides: { type: Schema.Types.Mixed, default: {} },
    approvedAt: { type: Date },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    suspendedReason: { type: String },
  },
  { timestamps: true }
);

tenantSchema.index({ name: 'text', tenantCode: 'text', 'profile.email': 'text' });

tenantSchema.post(
  ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'findOneAndDelete', 'deleteMany'],
  function dropCachedTenant() {
    invalidateAuthCache('tenant');
  }
);

export const Tenant = mongoose.model<ITenant>('Tenant', tenantSchema);
