import mongoose, { Document, Schema, Types } from 'mongoose';

export type SalePaymentMethod = 'CASH' | 'CARD' | 'BKASH' | 'NAGAD' | 'BANK';

export interface ISaleBatchAllocation {
  batchId: Types.ObjectId;
  batchNumber: string;
  expiryDate: Date;
  quantity: number;
  purchasePrice: number;
}

export interface ISaleItem {
  medicineId: Types.ObjectId;
  medicineName: string;
  genericName: string;
  barcode: string;
  quantity: number;
  returnedQuantity: number;
  unitPrice: number;
  discountAmount: number;
  lineTotal: number;
  totalCost: number;
  batchAllocations: ISaleBatchAllocation[];
}

export interface ISalePayment {
  method: SalePaymentMethod;
  amount: number;
  reference?: string;
}

export interface ISale extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  invoiceNumber: string;
  idempotencyKey?: string;
  customerId?: Types.ObjectId;
  customerName: string;
  customerPhone?: string;
  prescriptionId?: Types.ObjectId;
  items: ISaleItem[];
  subtotal: number;
  itemDiscountTotal: number;
  cartDiscountType: 'FIXED' | 'PERCENT';
  cartDiscountValue: number;
  cartDiscountAmount: number;
  loyaltyPointsRedeemed: number;
  loyaltyDiscountAmount: number;
  loyaltyPointsEarned: number;
  vatRate: number;
  vatAmount: number;
  grandTotal: number;
  totalCost: number;
  grossProfit: number;
  payments: ISalePayment[];
  paidAmount: number;
  changeAmount: number;
  dueAmount: number;
  paymentStatus: 'PAID' | 'PARTIAL' | 'DUE';
  status: 'COMPLETED' | 'PARTIALLY_RETURNED' | 'RETURNED';
  notes?: string;
  cashierId: Types.ObjectId;
  cashierName: string;
  cashRegisterSessionId?: Types.ObjectId;
  soldAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const saleSchema = new Schema<ISale>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    invoiceNumber: { type: String, required: true },
    idempotencyKey: { type: String },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', index: true },
    customerName: { type: String, default: 'Walk-in Customer' },
    customerPhone: { type: String, default: '' },
    prescriptionId: { type: Schema.Types.ObjectId, ref: 'Prescription' },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true },
        medicineName: { type: String, required: true },
        genericName: { type: String, default: '' },
        barcode: { type: String, default: '' },
        quantity: { type: Number, required: true, min: 1 },
        returnedQuantity: { type: Number, default: 0, min: 0 },
        unitPrice: { type: Number, required: true, min: 0 },
        discountAmount: { type: Number, default: 0, min: 0 },
        lineTotal: { type: Number, required: true, min: 0 },
        totalCost: { type: Number, required: true, min: 0 },
        batchAllocations: [
          {
            batchId: { type: Schema.Types.ObjectId, ref: 'InventoryBatch', required: true },
            batchNumber: { type: String, required: true },
            expiryDate: { type: Date, required: true },
            quantity: { type: Number, required: true, min: 1 },
            purchasePrice: { type: Number, required: true, min: 0 },
          },
        ],
      },
    ],
    subtotal: { type: Number, required: true, min: 0 },
    itemDiscountTotal: { type: Number, default: 0, min: 0 },
    cartDiscountType: { type: String, enum: ['FIXED', 'PERCENT'], default: 'FIXED' },
    cartDiscountValue: { type: Number, default: 0, min: 0 },
    cartDiscountAmount: { type: Number, default: 0, min: 0 },
    loyaltyPointsRedeemed: { type: Number, default: 0, min: 0 },
    loyaltyDiscountAmount: { type: Number, default: 0, min: 0 },
    loyaltyPointsEarned: { type: Number, default: 0, min: 0 },
    vatRate: { type: Number, default: 0, min: 0 },
    vatAmount: { type: Number, default: 0, min: 0 },
    grandTotal: { type: Number, required: true, min: 0 },
    totalCost: { type: Number, required: true, min: 0 },
    grossProfit: { type: Number, required: true },
    payments: [
      {
        method: { type: String, enum: ['CASH', 'CARD', 'BKASH', 'NAGAD', 'BANK'], required: true },
        amount: { type: Number, required: true, min: 0 },
        reference: { type: String, default: '' },
      },
    ],
    paidAmount: { type: Number, required: true, min: 0 },
    changeAmount: { type: Number, default: 0, min: 0 },
    dueAmount: { type: Number, default: 0, min: 0 },
    paymentStatus: { type: String, enum: ['PAID', 'PARTIAL', 'DUE'], default: 'PAID' },
    status: {
      type: String,
      enum: ['COMPLETED', 'PARTIALLY_RETURNED', 'RETURNED'],
      default: 'COMPLETED',
    },
    notes: { type: String, default: '' },
    cashierId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    cashierName: { type: String, required: true },
    cashRegisterSessionId: { type: Schema.Types.ObjectId, ref: 'CashRegisterSession' },
    soldAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

saleSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true });
saleSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
saleSchema.index({ tenantId: 1, branchId: 1, soldAt: -1 });
saleSchema.index({ tenantId: 1, soldAt: -1 });

export const Sale = mongoose.model<ISale>('Sale', saleSchema);

export interface ISaleReturn extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  saleId: Types.ObjectId;
  saleInvoiceNumber: string;
  returnNumber: string;
  customerId?: Types.ObjectId;
  items: {
    medicineId: Types.ObjectId;
    medicineName: string;
    quantity: number;
    unitPrice: number;
    refundSubtotal: number;
    restocked: boolean;
  }[];
  refundAmount: number;
  refundMethod: SalePaymentMethod;
  reason: string;
  processedBy: Types.ObjectId;
  createdAt: Date;
}

const saleReturnSchema = new Schema<ISaleReturn>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    saleId: { type: Schema.Types.ObjectId, ref: 'Sale', required: true, index: true },
    saleInvoiceNumber: { type: String, required: true },
    returnNumber: { type: String, required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true },
        medicineName: { type: String, required: true },
        quantity: { type: Number, required: true, min: 1 },
        unitPrice: { type: Number, required: true, min: 0 },
        refundSubtotal: { type: Number, required: true, min: 0 },
        restocked: { type: Boolean, default: true },
      },
    ],
    refundAmount: { type: Number, required: true, min: 0 },
    refundMethod: {
      type: String,
      enum: ['CASH', 'CARD', 'BKASH', 'NAGAD', 'BANK'],
      default: 'CASH',
    },
    reason: { type: String, required: true },
    processedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

saleReturnSchema.index({ tenantId: 1, returnNumber: 1 }, { unique: true });
saleReturnSchema.index({ tenantId: 1, createdAt: -1 });

export const SaleReturn = mongoose.model<ISaleReturn>('SaleReturn', saleReturnSchema);
