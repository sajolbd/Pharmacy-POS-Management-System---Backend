import mongoose, { Document, Schema, Types } from 'mongoose';

export interface ISupplier extends Document {
  tenantId: Types.ObjectId;
  name: string;
  contactPerson: string;
  phone: string;
  email?: string;
  address?: string;
  tradeLicense?: string;
  paymentTermsDays: number;
  bankDetails?: string;
  outstandingBalance: number;
  totalPurchased: number;
  isActive: boolean;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const supplierSchema = new Schema<ISupplier>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true, trim: true },
    contactPerson: { type: String, default: '', trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, lowercase: true, trim: true },
    address: { type: String, default: '' },
    tradeLicense: { type: String, default: '' },
    paymentTermsDays: { type: Number, default: 30, min: 0 },
    bankDetails: { type: String, default: '' },
    outstandingBalance: { type: Number, default: 0 },
    totalPurchased: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);

supplierSchema.index({ tenantId: 1, name: 1 });
supplierSchema.index({ tenantId: 1, outstandingBalance: -1 });

export const Supplier = mongoose.model<ISupplier>('Supplier', supplierSchema);

export interface IPurchaseOrderItem {
  medicineId: Types.ObjectId;
  medicineName: string;
  orderedQuantity: number;
  receivedQuantity: number;
  expectedUnitCost: number;
  subtotal: number;
}

export interface IPurchaseOrder extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  supplierId: Types.ObjectId;
  poNumber: string;
  status: 'DRAFT' | 'ORDERED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';
  expectedDeliveryDate?: Date;
  items: IPurchaseOrderItem[];
  totalAmount: number;
  notes?: string;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const purchaseOrderSchema = new Schema<IPurchaseOrder>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
    poNumber: { type: String, required: true },
    status: {
      type: String,
      enum: ['DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
      default: 'ORDERED',
      index: true,
    },
    expectedDeliveryDate: { type: Date },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true },
        medicineName: { type: String, required: true },
        orderedQuantity: { type: Number, required: true, min: 1 },
        receivedQuantity: { type: Number, default: 0, min: 0 },
        expectedUnitCost: { type: Number, required: true, min: 0 },
        subtotal: { type: Number, required: true, min: 0 },
      },
    ],
    totalAmount: { type: Number, required: true, min: 0 },
    notes: { type: String, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

purchaseOrderSchema.index({ tenantId: 1, poNumber: 1 }, { unique: true });
purchaseOrderSchema.index({ tenantId: 1, createdAt: -1 });

export const PurchaseOrder = mongoose.model<IPurchaseOrder>('PurchaseOrder', purchaseOrderSchema);

export interface IPurchaseInvoiceItem {
  medicineId: Types.ObjectId;
  medicineName: string;
  batchId: Types.ObjectId;
  batchNumber: string;
  manufactureDate?: Date;
  expiryDate: Date;
  unitMode?: 'PACK' | 'PIECE';
  packSize?: number;
  packQuantity?: number;
  packBonus?: number;
  quantity: number;
  bonusQuantity: number;
  returnedQuantity: number;
  purchasePrice: number;
  discountPercent: number;
  sellingPrice: number;
  subtotal: number;
}

export interface IPurchaseInvoice extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  supplierId: Types.ObjectId;
  purchaseOrderId?: Types.ObjectId;
  invoiceNumber: string;
  supplierInvoiceRef?: string;
  idempotencyKey?: string;
  receivedDate: Date;
  dueDate?: Date;
  purchaseType?: 'CREDIT' | 'CASH';
  items: IPurchaseInvoiceItem[];
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  roundOff: number;
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID';
  paymentMethod?: 'CASH' | 'BANK' | 'BKASH' | 'NAGAD' | 'CARD';
  notes?: string;
  receivedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const purchaseInvoiceSchema = new Schema<IPurchaseInvoice>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    purchaseOrderId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder' },
    invoiceNumber: { type: String, required: true },
    supplierInvoiceRef: { type: String, default: '' },
    idempotencyKey: { type: String },
    receivedDate: { type: Date, default: Date.now },
    dueDate: { type: Date },
    purchaseType: { type: String, enum: ['CREDIT', 'CASH'], default: 'CREDIT' },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true },
        medicineName: { type: String, required: true },
        batchId: { type: Schema.Types.ObjectId, ref: 'InventoryBatch', required: true },
        batchNumber: { type: String, required: true },
        manufactureDate: { type: Date },
        expiryDate: { type: Date, required: true },
        unitMode: { type: String, enum: ['PACK', 'PIECE'], default: 'PIECE' },
        packSize: { type: Number, default: 1, min: 1 },
        packQuantity: { type: Number, min: 0 },
        packBonus: { type: Number, default: 0, min: 0 },
        quantity: { type: Number, required: true, min: 1 },
        bonusQuantity: { type: Number, default: 0, min: 0 },
        returnedQuantity: { type: Number, default: 0, min: 0 },
        purchasePrice: { type: Number, required: true, min: 0 },
        discountPercent: { type: Number, default: 0, min: 0, max: 100 },
        sellingPrice: { type: Number, required: true, min: 0 },
        subtotal: { type: Number, required: true, min: 0 },
      },
    ],
    subtotal: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    taxAmount: { type: Number, default: 0, min: 0 },
    roundOff: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    dueAmount: { type: Number, default: 0, min: 0 },
    paymentStatus: {
      type: String,
      enum: ['PAID', 'PARTIAL', 'UNPAID'],
      default: 'UNPAID',
    },
    paymentMethod: { type: String, enum: ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD'] },
    notes: { type: String, default: '' },
    receivedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

purchaseInvoiceSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true });
purchaseInvoiceSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
purchaseInvoiceSchema.index({ tenantId: 1, receivedDate: -1 });

export const PurchaseInvoice = mongoose.model<IPurchaseInvoice>(
  'PurchaseInvoice',
  purchaseInvoiceSchema
);

export interface IPurchaseReturn extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  purchaseInvoiceId: Types.ObjectId;
  supplierId: Types.ObjectId;
  returnNumber: string;
  items: {
    medicineId: Types.ObjectId;
    medicineName: string;
    batchId: Types.ObjectId;
    batchNumber: string;
    quantity: number;
    unitCost: number;
    subtotal: number;
  }[];
  totalAmount: number;
  reason: string;
  processedBy: Types.ObjectId;
  createdAt: Date;
}

const purchaseReturnSchema = new Schema<IPurchaseReturn>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    purchaseInvoiceId: { type: Schema.Types.ObjectId, ref: 'PurchaseInvoice', required: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
    returnNumber: { type: String, required: true },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true },
        medicineName: { type: String, required: true },
        batchId: { type: Schema.Types.ObjectId, ref: 'InventoryBatch', required: true },
        batchNumber: { type: String, required: true },
        quantity: { type: Number, required: true, min: 1 },
        unitCost: { type: Number, required: true, min: 0 },
        subtotal: { type: Number, required: true, min: 0 },
      },
    ],
    totalAmount: { type: Number, required: true, min: 0 },
    reason: { type: String, required: true },
    processedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

purchaseReturnSchema.index({ tenantId: 1, returnNumber: 1 }, { unique: true });

export const PurchaseReturn = mongoose.model<IPurchaseReturn>(
  'PurchaseReturn',
  purchaseReturnSchema
);

export interface ISupplierPayment extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  supplierId: Types.ObjectId;
  purchaseInvoiceId?: Types.ObjectId;
  paymentNumber: string;
  idempotencyKey?: string;
  amount: number;
  method: 'CASH' | 'BANK' | 'BKASH' | 'NAGAD' | 'CARD';
  reference?: string;
  notes?: string;
  paidAt: Date;
  recordedBy: Types.ObjectId;
  createdAt: Date;
}

const supplierPaymentSchema = new Schema<ISupplierPayment>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    purchaseInvoiceId: { type: Schema.Types.ObjectId, ref: 'PurchaseInvoice' },
    paymentNumber: { type: String, required: true },
    idempotencyKey: { type: String },
    amount: { type: Number, required: true, min: 0.01 },
    method: { type: String, enum: ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD'], required: true },
    reference: { type: String, default: '' },
    notes: { type: String, default: '' },
    paidAt: { type: Date, default: Date.now },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

supplierPaymentSchema.index({ tenantId: 1, paymentNumber: 1 }, { unique: true });
supplierPaymentSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const SupplierPayment = mongoose.model<ISupplierPayment>(
  'SupplierPayment',
  supplierPaymentSchema
);
