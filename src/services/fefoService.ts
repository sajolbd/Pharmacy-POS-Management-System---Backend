import { ClientSession, Types } from 'mongoose';
import { InventoryBatch, StockMovement } from '../models/Inventory';
import { Medicine } from '../models/Medicine';
import { ISaleBatchAllocation } from '../models/Sale';
import { ApiError } from '../utils/ApiError';
import { roundMoney } from '../utils/http';

export interface FefoPreviewItem {
  batchId: string;
  batchNumber: string;
  expiryDate: Date;
  availableQuantity: number;
  allocatedQuantity: number;
  purchasePrice: number;
  sellingPrice: number;
}

/**
 * Computes FEFO batch allocation without mutating database state.
 * Only non-expired, non-written-off batches with remaining stock are eligible.
 */
export async function previewFefoAllocation(
  tenantId: Types.ObjectId,
  branchId: Types.ObjectId,
  medicineId: Types.ObjectId,
  requestedQty: number
): Promise<{ allocations: FefoPreviewItem[]; totalAvailable: number; sufficient: boolean }> {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const batches = await InventoryBatch.find({
    tenantId,
    branchId,
    medicineId,
    quantityRemaining: { $gt: 0 },
    isWrittenOff: false,
    expiryDate: { $gte: startOfToday },
  })
    .sort({ expiryDate: 1, createdAt: 1 })
    .lean();

  let remainingToAllocate = requestedQty;
  let totalAvailable = 0;
  const allocations: FefoPreviewItem[] = [];

  for (const batch of batches) {
    totalAvailable += batch.quantityRemaining;
    if (remainingToAllocate <= 0) continue;

    const take = Math.min(batch.quantityRemaining, remainingToAllocate);
    allocations.push({
      batchId: batch._id.toString(),
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      availableQuantity: batch.quantityRemaining,
      allocatedQuantity: take,
      purchasePrice: batch.purchasePrice,
      sellingPrice: batch.sellingPrice,
    });
    remainingToAllocate -= take;
  }

  return {
    allocations,
    totalAvailable,
    sufficient: remainingToAllocate === 0,
  };
}

/**
 * Atomically deducts stock for a medicine within a tenant + branch using strict FEFO order
 * (First Expired, First Out). Never deducts expired batches. Uses conditional atomic updates
 * (`quantityRemaining: { $gte: take }`) to prevent race-condition overselling even outside replica sets.
 */
export async function deductStockFefo(params: {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  medicineId: Types.ObjectId;
  quantity: number;
  referenceType: string;
  referenceId?: Types.ObjectId;
  referenceNumber?: string;
  userId: Types.ObjectId;
  session?: ClientSession | null;
}): Promise<{
  allocations: ISaleBatchAllocation[];
  totalCost: number;
  weightedSellingPrice: number;
}> {
  const { tenantId, branchId, medicineId, quantity, session } = params;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const batches = await InventoryBatch.find({
    tenantId,
    branchId,
    medicineId,
    quantityRemaining: { $gt: 0 },
    isWrittenOff: false,
    expiryDate: { $gte: startOfToday },
  })
    .sort({ expiryDate: 1, createdAt: 1 })
    .session(session || null);

  const medicine = await Medicine.findOne({ _id: medicineId, tenantId })
    .select('name')
    .session(session || null)
    .lean();
  const medLabel = medicine?.name || medicineId.toString();

  const totalAvailable = batches.reduce((sum, b) => sum + b.quantityRemaining, 0);
  if (totalAvailable < quantity) {
    throw ApiError.badRequest(
      `Insufficient non-expired stock for "${medLabel}" (requested ${quantity}, available ${totalAvailable})`,
      { medicineId: medicineId.toString(), requested: quantity, available: totalAvailable },
      'INSUFFICIENT_STOCK'
    );
  }

  let remaining = quantity;
  const allocations: ISaleBatchAllocation[] = [];
  let totalCost = 0;
  let totalRetail = 0;

  for (const batch of batches) {
    if (remaining <= 0) break;
    const take = Math.min(batch.quantityRemaining, remaining);

    const updated = await InventoryBatch.findOneAndUpdate(
      {
        _id: batch._id,
        tenantId,
        branchId,
        quantityRemaining: { $gte: take },
      },
      { $inc: { quantityRemaining: -take } },
      { new: true, session: session || undefined }
    );

    if (!updated) {
      throw ApiError.conflict(
        `Concurrent stock change detected for "${medLabel}" batch ${batch.batchNumber}. Please retry checkout.`
      );
    }

    allocations.push({
      batchId: batch._id as Types.ObjectId,
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      quantity: take,
      purchasePrice: batch.purchasePrice,
    });

    totalCost += take * batch.purchasePrice;
    totalRetail += take * batch.sellingPrice;
    remaining -= take;

    await StockMovement.create(
      [
        {
          tenantId,
          branchId,
          medicineId,
          batchId: batch._id,
          batchNumber: batch.batchNumber,
          type: 'SALE',
          quantity: -take,
          balanceAfter: updated.quantityRemaining,
          unitCost: batch.purchasePrice,
          referenceType: params.referenceType,
          referenceId: params.referenceId,
          referenceNumber: params.referenceNumber,
          reason: 'POS Sale (FEFO)',
          createdBy: params.userId,
        },
      ],
      { session: session || undefined }
    );
  }

  return {
    allocations,
    totalCost: roundMoney(totalCost),
    weightedSellingPrice: roundMoney(totalRetail / quantity),
  };
}
