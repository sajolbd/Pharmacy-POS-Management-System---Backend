import mongoose, { Document, Schema, Types } from 'mongoose';

export interface IInventoryBatch extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  medicineId: Types.ObjectId;
  batchNumber: string;
  manufactureDate?: Date;
  expiryDate: Date;
  purchasePrice: number;
  sellingPrice: number;
  quantityReceived: number;
  quantityRemaining: number;
  supplierId?: Types.ObjectId;
  purchaseInvoiceId?: Types.ObjectId;
  isWrittenOff: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const inventoryBatchSchema = new Schema<IInventoryBatch>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true, index: true },
    batchNumber: { type: String, required: true, uppercase: true, trim: true },
    manufactureDate: { type: Date },
    expiryDate: { type: Date, required: true },
    purchasePrice: { type: Number, required: true, min: 0 },
    sellingPrice: { type: Number, required: true, min: 0 },
    quantityReceived: { type: Number, required: true, min: 0 },
    quantityRemaining: { type: Number, required: true, min: 0 },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier' },
    purchaseInvoiceId: { type: Schema.Types.ObjectId, ref: 'PurchaseInvoice' },
    isWrittenOff: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// Primary FEFO lookup index: earliest expiry first per tenant + branch + medicine
inventoryBatchSchema.index({ tenantId: 1, branchId: 1, medicineId: 1, expiryDate: 1 });
inventoryBatchSchema.index(
  { tenantId: 1, branchId: 1, medicineId: 1, batchNumber: 1 },
  { unique: true }
);
inventoryBatchSchema.index({ tenantId: 1, branchId: 1, expiryDate: 1, quantityRemaining: 1 });

export const InventoryBatch = mongoose.model<IInventoryBatch>(
  'InventoryBatch',
  inventoryBatchSchema
);

export type StockMovementType =
  | 'PURCHASE'
  | 'PURCHASE_RETURN'
  | 'SALE'
  | 'SALE_RETURN'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT'
  | 'EXPIRED_WRITEOFF'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT';

export interface IStockMovement extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  medicineId: Types.ObjectId;
  batchId?: Types.ObjectId;
  batchNumber: string;
  type: StockMovementType;
  quantity: number; // positive for inflow, negative for outflow
  balanceAfter?: number;
  unitCost: number;
  referenceType?: string;
  referenceId?: Types.ObjectId;
  referenceNumber?: string;
  reason?: string;
  createdBy?: Types.ObjectId;
  createdAt: Date;
}

const stockMovementSchema = new Schema<IStockMovement>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true, index: true },
    batchId: { type: Schema.Types.ObjectId, ref: 'InventoryBatch' },
    batchNumber: { type: String, required: true },
    type: {
      type: String,
      required: true,
      enum: [
        'PURCHASE',
        'PURCHASE_RETURN',
        'SALE',
        'SALE_RETURN',
        'ADJUSTMENT_IN',
        'ADJUSTMENT_OUT',
        'EXPIRED_WRITEOFF',
        'TRANSFER_IN',
        'TRANSFER_OUT',
      ],
    },
    quantity: { type: Number, required: true },
    balanceAfter: { type: Number },
    unitCost: { type: Number, default: 0 },
    referenceType: { type: String },
    referenceId: { type: Schema.Types.ObjectId },
    referenceNumber: { type: String },
    reason: { type: String, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

stockMovementSchema.index({ tenantId: 1, branchId: 1, createdAt: -1 });
stockMovementSchema.index({ tenantId: 1, medicineId: 1, createdAt: -1 });

export const StockMovement = mongoose.model<IStockMovement>(
  'StockMovement',
  stockMovementSchema
);

export interface IStockTransferItem {
  medicineId: Types.ObjectId;
  medicineName: string;
  sourceBatchId: Types.ObjectId;
  batchNumber: string;
  expiryDate: Date;
  quantity: number;
  purchasePrice: number;
  sellingPrice: number;
}

export interface IStockTransfer extends Document {
  tenantId: Types.ObjectId;
  transferNumber: string;
  fromBranchId: Types.ObjectId;
  toBranchId: Types.ObjectId;
  items: IStockTransferItem[];
  status: 'PENDING' | 'COMPLETED' | 'CANCELLED';
  notes?: string;
  createdBy: Types.ObjectId;
  completedBy?: Types.ObjectId;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const stockTransferSchema = new Schema<IStockTransfer>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    transferNumber: { type: String, required: true },
    fromBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    toBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true },
        medicineName: { type: String, required: true },
        sourceBatchId: { type: Schema.Types.ObjectId, ref: 'InventoryBatch', required: true },
        batchNumber: { type: String, required: true },
        expiryDate: { type: Date, required: true },
        quantity: { type: Number, required: true, min: 1 },
        purchasePrice: { type: Number, required: true, min: 0 },
        sellingPrice: { type: Number, required: true, min: 0 },
      },
    ],
    status: {
      type: String,
      enum: ['PENDING', 'COMPLETED', 'CANCELLED'],
      default: 'COMPLETED',
    },
    notes: { type: String, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    completedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

stockTransferSchema.index({ tenantId: 1, transferNumber: 1 }, { unique: true });
stockTransferSchema.index({ tenantId: 1, createdAt: -1 });

export const StockTransfer = mongoose.model<IStockTransfer>('StockTransfer', stockTransferSchema);
