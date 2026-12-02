import mongoose, { Document, Schema, Types } from 'mongoose';
import { PlanCode } from './SubscriptionPlan';

export interface IAnnouncement extends Document {
  title: string;
  message: string;
  type: 'INFO' | 'WARNING' | 'MAINTENANCE' | 'PROMO';
  targetPlans: PlanCode[];
  isActive: boolean;
  startsAt?: Date;
  endsAt?: Date;
  createdBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const announcementSchema = new Schema<IAnnouncement>(
  {
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ['INFO', 'WARNING', 'MAINTENANCE', 'PROMO'],
      default: 'INFO',
    },
    targetPlans: [{ type: String, enum: ['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'] }],
    isActive: { type: Boolean, default: true, index: true },
    startsAt: { type: Date },
    endsAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const Announcement = mongoose.model<IAnnouncement>('Announcement', announcementSchema);

export interface IPlatformSetting extends Document {
  key: string;
  branding: {
    platformName: string;
    tagline: string;
    supportEmail: string;
    supportPhone: string;
    primaryDomain: string;
    logoUrl?: string;
  };
  notifications: {
    smtpHost: string;
    smtpPort: number;
    smtpUser: string;
    fromEmail: string;
    emailEnabled: boolean;
    smsProvider: string;
    smsSenderId: string;
    smsEnabled: boolean;
  };
  subscriptionConfig: {
    defaultTrialDays: number;
    gracePeriodDays: number;
    autoSuspendOnExpiry: boolean;
    requireAdminApproval: boolean;
    defaultCurrency: string;
  };
  paymentGateways: {
    bkash: { enabled: boolean; sandbox: boolean; merchantNumber: string; appKey?: string };
    nagad: { enabled: boolean; sandbox: boolean; merchantNumber: string; merchantId?: string };
    sslcommerz: { enabled: boolean; sandbox: boolean; storeId: string };
  };
  security: {
    accessTokenTtlMinutes: number;
    refreshTokenTtlDays: number;
    maxLoginAttempts: number;
    enforceStrongPasswords: boolean;
    maintenanceMode: boolean;
  };
  backup: {
    autoBackupEnabled: boolean;
    frequency: 'DAILY' | 'WEEKLY';
    retentionDays: number;
    lastBackupAt?: Date;
  };
  updatedAt: Date;
}

const platformSettingSchema = new Schema<IPlatformSetting>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    branding: {
      platformName: { type: String, default: 'PharmaCookies Cloud' },
      tagline: { type: String, default: 'Multi-Tenant Pharmacy POS & Healthcare SaaS' },
      supportEmail: { type: String, default: 'support@pharmacookies.com' },
      supportPhone: { type: String, default: '+880 1700-000000' },
      primaryDomain: { type: String, default: 'pharmacookies.com' },
      logoUrl: { type: String, default: '' },
    },
    notifications: {
      smtpHost: { type: String, default: 'smtp.mailtrap.io' },
      smtpPort: { type: Number, default: 587 },
      smtpUser: { type: String, default: '' },
      fromEmail: { type: String, default: 'no-reply@pharmacookies.com' },
      emailEnabled: { type: Boolean, default: true },
      smsProvider: { type: String, default: 'SSLWireless' },
      smsSenderId: { type: String, default: 'PHARMACOOK' },
      smsEnabled: { type: Boolean, default: false },
    },
    subscriptionConfig: {
      defaultTrialDays: { type: Number, default: 14 },
      gracePeriodDays: { type: Number, default: 5 },
      autoSuspendOnExpiry: { type: Boolean, default: true },
      requireAdminApproval: { type: Boolean, default: true },
      defaultCurrency: { type: String, default: 'BDT' },
    },
    paymentGateways: {
      bkash: {
        enabled: { type: Boolean, default: true },
        sandbox: { type: Boolean, default: true },
        merchantNumber: { type: String, default: '01700-112233' },
        appKey: { type: String, default: '' },
      },
      nagad: {
        enabled: { type: Boolean, default: true },
        sandbox: { type: Boolean, default: true },
        merchantNumber: { type: String, default: '01800-445566' },
        merchantId: { type: String, default: '' },
      },
      sslcommerz: {
        enabled: { type: Boolean, default: true },
        sandbox: { type: Boolean, default: true },
        storeId: { type: String, default: 'pharma_sandbox_store' },
      },
    },
    security: {
      accessTokenTtlMinutes: { type: Number, default: 120 },
      refreshTokenTtlDays: { type: Number, default: 7 },
      maxLoginAttempts: { type: Number, default: 5 },
      enforceStrongPasswords: { type: Boolean, default: true },
      maintenanceMode: { type: Boolean, default: false },
    },
    backup: {
      autoBackupEnabled: { type: Boolean, default: true },
      frequency: { type: String, enum: ['DAILY', 'WEEKLY'], default: 'DAILY' },
      retentionDays: { type: Number, default: 30 },
      lastBackupAt: { type: Date },
    },
  },
  { timestamps: true }
);

export const PlatformSetting = mongoose.model<IPlatformSetting>(
  'PlatformSetting',
  platformSettingSchema
);

export interface ISequenceCounter extends Document {
  scopeKey: string;
  seq: number;
}

const sequenceCounterSchema = new Schema<ISequenceCounter>({
  scopeKey: { type: String, required: true, unique: true },
  seq: { type: Number, required: true, default: 0 },
});

export const SequenceCounter = mongoose.model<ISequenceCounter>(
  'SequenceCounter',
  sequenceCounterSchema
);

export interface IAuditLog extends Document {
  tenantId?: Types.ObjectId | null;
  branchId?: Types.ObjectId | null;
  actorId?: Types.ObjectId;
  actorEmail: string;
  actorName: string;
  actorRole: string;
  module: string;
  action: string;
  entityType: string;
  entityId?: string;
  summary: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', default: null, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    actorId: { type: Schema.Types.ObjectId, ref: 'User' },
    actorEmail: { type: String, required: true },
    actorName: { type: String, required: true },
    actorRole: { type: String, required: true },
    module: { type: String, required: true, index: true },
    action: { type: String, required: true, index: true },
    entityType: { type: String, required: true },
    entityId: { type: String },
    summary: { type: String, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
    ipAddress: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ tenantId: 1, createdAt: -1 });
auditLogSchema.index({ tenantId: 1, module: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

export const AuditLog = mongoose.model<IAuditLog>('AuditLog', auditLogSchema);

export interface IEmailLog extends Document {
  tenantId?: Types.ObjectId | null;
  pharmacyName?: string;
  to: string;
  subject: string;
  type:
    | 'REGISTRATION_RECEIVED'
    | 'ADMIN_NEW_REGISTRATION'
    | 'PAYMENT_APPROVED'
    | 'PAYMENT_REJECTED'
    | 'RENEWAL_REMINDER_7D'
    | 'SUBSCRIPTION_PAST_DUE'
    | 'PASSWORD_RESET'
    | 'TEST_EMAIL';
  amount?: number;
  currency: string;
  daysBeforeDue?: number;
  status: 'SENT' | 'LOGGED_NO_SMTP' | 'FAILED';
  errorMessage?: string;
  metadata?: Record<string, unknown>;
  sentAt: Date;
}

const emailLogSchema = new Schema<IEmailLog>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', default: null, index: true },
    pharmacyName: { type: String, default: '' },
    to: { type: String, required: true, lowercase: true, trim: true },
    subject: { type: String, required: true },
    type: {
      type: String,
      required: true,
      enum: [
        'REGISTRATION_RECEIVED',
        'ADMIN_NEW_REGISTRATION',
        'PAYMENT_APPROVED',
        'PAYMENT_REJECTED',
        'RENEWAL_REMINDER_7D',
        'SUBSCRIPTION_PAST_DUE',
        'PASSWORD_RESET',
        'TEST_EMAIL',
      ],
      index: true,
    },
    amount: { type: Number },
    currency: { type: String, default: 'BDT' },
    daysBeforeDue: { type: Number },
    status: {
      type: String,
      enum: ['SENT', 'LOGGED_NO_SMTP', 'FAILED'],
      required: true,
      index: true,
    },
    errorMessage: { type: String },
    metadata: { type: Schema.Types.Mixed, default: {} },
    sentAt: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

emailLogSchema.index({ sentAt: -1 });

export const EmailLog = mongoose.model<IEmailLog>('EmailLog', emailLogSchema);
