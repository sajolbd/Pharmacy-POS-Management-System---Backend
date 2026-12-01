import mongoose, { Document, Schema, Types } from 'mongoose';

export interface ICustomer extends Document {
  tenantId: Types.ObjectId;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  dateOfBirth?: Date;
  gender?: 'MALE' | 'FEMALE' | 'OTHER';
  allergies?: string;
  notes?: string;
  dueBalance: number;
  loyaltyPoints: number;
  totalSpent: number;
  visitCount: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const customerSchema = new Schema<ICustomer>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, lowercase: true, trim: true },
    address: { type: String, default: '' },
    dateOfBirth: { type: Date },
    gender: { type: String, enum: ['MALE', 'FEMALE', 'OTHER'] },
    allergies: { type: String, default: '' },
    notes: { type: String, default: '' },
    dueBalance: { type: Number, default: 0, min: 0 },
    loyaltyPoints: { type: Number, default: 0, min: 0 },
    totalSpent: { type: Number, default: 0, min: 0 },
    visitCount: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

customerSchema.index({ tenantId: 1, phone: 1 }, { unique: true });
customerSchema.index({ tenantId: 1, name: 1 });
customerSchema.index({ tenantId: 1, dueBalance: -1 });

export const Customer = mongoose.model<ICustomer>('Customer', customerSchema);

export interface ICustomerPayment extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  customerId: Types.ObjectId;
  saleId?: Types.ObjectId;
  paymentNumber: string;
  idempotencyKey?: string;
  amount: number;
  method: 'CASH' | 'CARD' | 'BKASH' | 'NAGAD' | 'BANK';
  reference?: string;
  notes?: string;
  paidAt: Date;
  recordedBy: Types.ObjectId;
  createdAt: Date;
}

const customerPaymentSchema = new Schema<ICustomerPayment>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
    saleId: { type: Schema.Types.ObjectId, ref: 'Sale' },
    paymentNumber: { type: String, required: true },
    idempotencyKey: { type: String },
    amount: { type: Number, required: true, min: 0.01 },
    method: { type: String, enum: ['CASH', 'CARD', 'BKASH', 'NAGAD', 'BANK'], required: true },
    reference: { type: String, default: '' },
    notes: { type: String, default: '' },
    paidAt: { type: Date, default: Date.now },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

customerPaymentSchema.index({ tenantId: 1, paymentNumber: 1 }, { unique: true });
customerPaymentSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const CustomerPayment = mongoose.model<ICustomerPayment>(
  'CustomerPayment',
  customerPaymentSchema
);

export interface IPrescriptionItem {
  medicineId?: Types.ObjectId;
  medicineName: string;
  dosageInstruction: string;
  durationDays?: number;
  quantity: number;
}

export interface IPrescription extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  prescriptionNumber: string;
  customerId?: Types.ObjectId;
  patientName: string;
  patientPhone?: string;
  patientAge?: number;
  doctorName: string;
  doctorRegistration?: string;
  doctorSpecialty?: string;
  hospitalName?: string;
  diagnosis?: string;
  items: IPrescriptionItem[];
  attachmentDataUrl?: string;
  attachmentName?: string;
  status: 'PENDING' | 'PARTIALLY_DISPENSED' | 'DISPENSED' | 'CANCELLED';
  dispensedSaleIds: Types.ObjectId[];
  notes?: string;
  prescribedDate: Date;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const prescriptionSchema = new Schema<IPrescription>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    prescriptionNumber: { type: String, required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    patientName: { type: String, required: true, trim: true },
    patientPhone: { type: String, default: '' },
    patientAge: { type: Number, min: 0, max: 150 },
    doctorName: { type: String, required: true, trim: true },
    doctorRegistration: { type: String, default: '' },
    doctorSpecialty: { type: String, default: '' },
    hospitalName: { type: String, default: '' },
    diagnosis: { type: String, default: '' },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine' },
        medicineName: { type: String, required: true },
        dosageInstruction: { type: String, default: 'As directed' },
        durationDays: { type: Number, min: 1 },
        quantity: { type: Number, required: true, min: 1 },
      },
    ],
    attachmentDataUrl: { type: String, default: '' },
    attachmentName: { type: String, default: '' },
    status: {
      type: String,
      enum: ['PENDING', 'PARTIALLY_DISPENSED', 'DISPENSED', 'CANCELLED'],
      default: 'PENDING',
      index: true,
    },
    dispensedSaleIds: [{ type: Schema.Types.ObjectId, ref: 'Sale' }],
    notes: { type: String, default: '' },
    prescribedDate: { type: Date, default: Date.now },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

prescriptionSchema.index({ tenantId: 1, prescriptionNumber: 1 }, { unique: true });
prescriptionSchema.index({ tenantId: 1, createdAt: -1 });

export const Prescription = mongoose.model<IPrescription>('Prescription', prescriptionSchema);
