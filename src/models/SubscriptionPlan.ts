import mongoose, { Document, Schema } from 'mongoose';
import { invalidateAuthCache } from '../utils/cacheInvalidation';

export type PlanCode = 'FREE' | 'BASIC' | 'PROFESSIONAL' | 'ENTERPRISE';

export interface IPlanLimits {
  maxBranches: number;
  maxUsers: number;
  maxMedicines: number;
  maxMonthlyInvoices: number;
}

export interface IPlanFeatures {
  pos: boolean;
  multiBranch: boolean;
  prescriptions: boolean;
  loyalty: boolean;
  purchases: boolean;
  accounting: boolean;
  cashRegister: boolean;
  advancedReports: boolean;
  customRoles: boolean;
  exportPdfExcel: boolean;
  smsNotifications: boolean;
  apiAccess: boolean;
}

export interface ISubscriptionPlan extends Document {
  code: PlanCode;
  name: string;
  tagline: string;
  description: string;
  monthlyPrice: number;
  yearlyPrice: number;
  currency: string;
  trialDays: number;
  limits: IPlanLimits;
  features: IPlanFeatures;
  isPopular: boolean;
  isEnterpriseStyle: boolean;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

const subscriptionPlanSchema = new Schema<ISubscriptionPlan>(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      enum: ['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'],
    },
    name: { type: String, required: true, trim: true },
    tagline: { type: String, default: '', trim: true },
    description: { type: String, default: '', trim: true },
    monthlyPrice: { type: Number, required: true, min: 0 },
    yearlyPrice: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'BDT' },
    trialDays: { type: Number, default: 14, min: 0 },
    limits: {
      maxBranches: { type: Number, required: true, default: 1 },
      maxUsers: { type: Number, required: true, default: 3 },
      maxMedicines: { type: Number, required: true, default: 500 },
      maxMonthlyInvoices: { type: Number, required: true, default: 500 },
    },
    features: {
      pos: { type: Boolean, default: true },
      multiBranch: { type: Boolean, default: false },
      prescriptions: { type: Boolean, default: true },
      loyalty: { type: Boolean, default: false },
      purchases: { type: Boolean, default: true },
      accounting: { type: Boolean, default: false },
      cashRegister: { type: Boolean, default: true },
      advancedReports: { type: Boolean, default: false },
      customRoles: { type: Boolean, default: false },
      exportPdfExcel: { type: Boolean, default: false },
      smsNotifications: { type: Boolean, default: false },
      apiAccess: { type: Boolean, default: false },
    },
    isPopular: { type: Boolean, default: false },
    isEnterpriseStyle: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

subscriptionPlanSchema.index({ sortOrder: 1, isActive: 1 });

subscriptionPlanSchema.post(
  ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'findOneAndDelete', 'deleteMany'],
  function dropCachedPlan() {
    invalidateAuthCache('plan');
  }
);

export const SubscriptionPlan = mongoose.model<ISubscriptionPlan>(
  'SubscriptionPlan',
  subscriptionPlanSchema
);
