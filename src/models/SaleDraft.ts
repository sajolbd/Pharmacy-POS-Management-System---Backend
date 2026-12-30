import mongoose, { Document, Schema, Types } from 'mongoose';

export interface ISaleDraftItem {
  medicineId: Types.ObjectId;
  medicineName: string;
  genericName: string;
  barcode: string;
  quantity: number;
  unitPrice: number;
  discountAmount: number;
}

export interface ISaleDraft extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  draftNumber: string;
  label: string;
  customerId?: Types.ObjectId;
  customerName: string;
  prescriptionId?: Types.ObjectId;
  items: ISaleDraftItem[];
  cartDiscountPercent: number;
  loyaltyPointsRedeemed: number;
  subtotal: number;
  grandTotal: number;
  cashierId: Types.ObjectId;
  cashierName: string;
  createdAt: Date;
  updatedAt: Date;
}

const saleDraftSchema = new Schema<ISaleDraft>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    draftNumber: { type: String, required: true },
    label: { type: String, default: '', trim: true, maxlength: 120 },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    customerName: { type: String, default: 'Walk-in Customer' },
    prescriptionId: { type: Schema.Types.ObjectId, ref: 'Prescription' },
    items: [
      {
        medicineId: { type: Schema.Types.ObjectId, ref: 'Medicine', required: true },
        medicineName: { type: String, required: true },
        genericName: { type: String, default: '' },
        barcode: { type: String, default: '' },
        quantity: { type: Number, required: true, min: 1 },
        unitPrice: { type: Number, required: true, min: 0 },
        discountAmount: { type: Number, default: 0, min: 0 },
      },
    ],
    cartDiscountPercent: { type: Number, default: 0, min: 0, max: 100 },
    loyaltyPointsRedeemed: { type: Number, default: 0, min: 0 },
    subtotal: { type: Number, required: true, min: 0 },
    grandTotal: { type: Number, required: true, min: 0 },
    cashierId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    cashierName: { type: String, required: true },
  },
  { timestamps: true }
);

saleDraftSchema.index({ tenantId: 1, branchId: 1, updatedAt: -1 });
saleDraftSchema.index({ tenantId: 1, draftNumber: 1 }, { unique: true });

export const SaleDraft = mongoose.model<ISaleDraft>('SaleDraft', saleDraftSchema);
