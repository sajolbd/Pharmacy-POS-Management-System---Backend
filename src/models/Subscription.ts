import mongoose, { Document, Schema, Types } from 'mongoose';
import { PlanCode } from './SubscriptionPlan';
import { invalidateAuthCache } from '../utils/cacheInvalidation';

export type BillingCycle = 'MONTHLY' | 'YEARLY';
export type SubscriptionStatus =
  | 'PENDING_APPROVAL'
  | 'TRIAL'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'EXPIRED'
  | 'CANCELLED';
export type PaymentGateway = 'BKASH' | 'NAGAD' | 'SSLCOMMERZ' | 'MANUAL';
export type SubscriptionPaymentStatus = 'PENDING' | 'COMPLETED' | 'FAILED' | 'REFUNDED';

export interface ISubscription extends Document {
  tenantId: Types.ObjectId;
  planId: Types.ObjectId;
  planCode: PlanCode;
  billingCycle: BillingCycle;
  status: SubscriptionStatus;
  startDate: Date;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  trialEndsAt?: Date;
  cancelledAt?: Date;
  cancelReason?: string;
  autoRenew: boolean;
  priceAmount: number;
  discountAmount: number;
  finalAmount: number;
  promoCode?: string;
  lastReminderSentAt?: Date;
  lastReminderDaysBefore?: number;
  createdAt: Date;
  updatedAt: Date;
}

const subscriptionSchema = new Schema<ISubscription>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    planId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPlan', required: true },
    planCode: {
      type: String,
      required: true,
      enum: ['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'],
    },
    billingCycle: { type: String, enum: ['MONTHLY', 'YEARLY'], default: 'MONTHLY' },
    status: {
      type: String,
      enum: ['PENDING_APPROVAL', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'EXPIRED', 'CANCELLED'],
      default: 'PENDING_APPROVAL',
      index: true,
    },
    startDate: { type: Date, required: true, default: Date.now },
    currentPeriodStart: { type: Date, required: true, default: Date.now },
    currentPeriodEnd: { type: Date, required: true },
    trialEndsAt: { type: Date },
    cancelledAt: { type: Date },
    cancelReason: { type: String },
    autoRenew: { type: Boolean, default: true },
    priceAmount: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    finalAmount: { type: Number, required: true, min: 0 },
    promoCode: { type: String, uppercase: true, trim: true },
    lastReminderSentAt: { type: Date },
    lastReminderDaysBefore: { type: Number },
  },
  { timestamps: true }
);

subscriptionSchema.index({ tenantId: 1, createdAt: -1 });
subscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });

// Drop cached auth subscription state the moment any subscription document changes
// (payment activation, renewal, expiry transitions, admin overrides).
subscriptionSchema.post(
  ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'findOneAndDelete', 'deleteMany'],
  function dropCachedSubscription() {
    invalidateAuthCache('subscription');
  }
);

export const Subscription = mongoose.model<ISubscription>('Subscription', subscriptionSchema);

export interface ISubscriptionPayment extends Document {
  tenantId: Types.ObjectId;
  subscriptionId: Types.ObjectId;
  planId: Types.ObjectId;
  planCode: PlanCode;
  billingCycle: BillingCycle;
  invoiceNumber: string;
  idempotencyKey: string;
  gateway: PaymentGateway;
  gatewayTransactionId?: string;
  payerAccount?: string;
  amount: number;
  discountAmount: number;
  promoCode?: string;
  currency: string;
  status: SubscriptionPaymentStatus;
  paidAt?: Date;
  notes?: string;
  metadata?: Record<string, unknown>;
  createdBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const subscriptionPaymentSchema = new Schema<ISubscriptionPayment>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription', required: true },
    planId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPlan', required: true },
    planCode: {
      type: String,
      required: true,
      enum: ['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'],
    },
    billingCycle: { type: String, enum: ['MONTHLY', 'YEARLY'], default: 'MONTHLY' },
    invoiceNumber: { type: String, required: true, unique: true },
    idempotencyKey: { type: String, required: true, unique: true },
    gateway: {
      type: String,
      required: true,
      enum: ['BKASH', 'NAGAD', 'SSLCOMMERZ', 'MANUAL'],
    },
    gatewayTransactionId: { type: String, sparse: true, unique: true },
    payerAccount: { type: String },
    amount: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    promoCode: { type: String },
    currency: { type: String, default: 'BDT' },
    status: {
      type: String,
      enum: ['PENDING', 'COMPLETED', 'FAILED', 'REFUNDED'],
      default: 'PENDING',
      index: true,
    },
    paidAt: { type: Date },
    notes: { type: String },
    metadata: { type: Schema.Types.Mixed, default: {} },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

subscriptionPaymentSchema.index({ tenantId: 1, createdAt: -1 });
subscriptionPaymentSchema.index({ status: 1, paidAt: -1 });

export const SubscriptionPayment = mongoose.model<ISubscriptionPayment>(
  'SubscriptionPayment',
  subscriptionPaymentSchema
);

export interface IPromoCode extends Document {
  code: string;
  description: string;
  discountType: 'PERCENT' | 'FIXED';
  discountValue: number;
  applicablePlans: PlanCode[];
  maxUses: number;
  usedCount: number;
  expiresAt?: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const promoCodeSchema = new Schema<IPromoCode>(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    description: { type: String, default: '' },
    discountType: { type: String, enum: ['PERCENT', 'FIXED'], required: true },
    discountValue: { type: Number, required: true, min: 0 },
    applicablePlans: [{ type: String, enum: ['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'] }],
    maxUses: { type: Number, default: 100, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    expiresAt: { type: Date },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const PromoCode = mongoose.model<IPromoCode>('PromoCode', promoCodeSchema);
