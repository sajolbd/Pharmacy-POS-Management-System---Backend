import mongoose, { Document, Schema, Types } from 'mongoose';

export interface IMedicine extends Document {
  tenantId: Types.ObjectId;
  name: string;
  genericName: string;
  brand: string;
  manufacturer: string;
  supplierId?: Types.ObjectId;
  category: string;
  dosageForm: string;
  strength: string;
  unit: string;
  packSize: number;
  barcode: string;
  sku?: string;
  purchasePrice: number;
  sellingPrice: number;
  reorderLevel: number;
  rackLocation?: string;
  prescriptionRequired: boolean;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const medicineSchema = new Schema<IMedicine>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true, trim: true },
    genericName: { type: String, required: true, trim: true },
    brand: { type: String, required: true, trim: true },
    manufacturer: { type: String, required: true, trim: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', index: true },
    category: { type: String, required: true, trim: true, index: true },
    dosageForm: {
      type: String,
      required: true,
      trim: true,
      default: 'Tablet',
    },
    strength: { type: String, required: true, trim: true },
    unit: { type: String, default: 'Piece', trim: true },
    packSize: { type: Number, default: 10, min: 1 },
    barcode: { type: String, required: true, trim: true },
    sku: { type: String, trim: true },
    purchasePrice: { type: Number, required: true, min: 0 },
    sellingPrice: { type: Number, required: true, min: 0 },
    reorderLevel: { type: Number, default: 20, min: 0 },
    rackLocation: { type: String, default: '', trim: true },
    prescriptionRequired: { type: Boolean, default: false },
    description: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

medicineSchema.index({ tenantId: 1, barcode: 1 }, { unique: true });
medicineSchema.index({ tenantId: 1, name: 1 });
medicineSchema.index({ tenantId: 1, genericName: 1 });
medicineSchema.index({ tenantId: 1, category: 1, isActive: 1 });
medicineSchema.index({ tenantId: 1, supplierId: 1, isActive: 1 });

export const Medicine = mongoose.model<IMedicine>('Medicine', medicineSchema);
