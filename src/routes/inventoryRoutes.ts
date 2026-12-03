import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { runInTransaction } from '../config/database';
import { PERMISSIONS } from '../config/permissions';
import {
  requireAuth,
  requireFeature,
  requirePermission,
  requireTenant,
  resolveBranchId,
} from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { Branch } from '../models/Identity';
import { InventoryBatch, StockMovement, StockTransfer } from '../models/Inventory';
import { Medicine } from '../models/Medicine';
import { recordAuditLog } from '../services/auditService';
import { previewFefoAllocation } from '../services/fefoService';
import { nextSequenceNumber } from '../services/sequenceService';
import { ApiError } from '../utils/ApiError';
import {
  asyncHandler,
  buildPaginationMeta,
  parsePagination,
  sendSuccess,
} from '../utils/http';

const router = Router();
router.use(requireAuth, requireTenant());

router.get(
  '/batches',
  requirePermission(PERMISSIONS.INVENTORY_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;
    if (typeof req.query.medicineId === 'string' && Types.ObjectId.isValid(req.query.medicineId)) {
      filter.medicineId = new Types.ObjectId(req.query.medicineId);
    }
    if (req.query.inStockOnly !== 'false') {
      filter.quantityRemaining = { $gt: 0 };
      filter.isWrittenOff = false;
    }

    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const expiryFilter = req.query.expiryStatus;
    if (expiryFilter === 'EXPIRED') {
      filter.expiryDate = { $lt: now };
    } else if (expiryFilter === 'EXPIRING_30') {
      filter.expiryDate = { $gte: now, $lte: new Date(now.getTime() + 30 * 86400000) };
    } else if (expiryFilter === 'EXPIRING_60') {
      filter.expiryDate = { $gte: now, $lte: new Date(now.getTime() + 60 * 86400000) };
    } else if (expiryFilter === 'EXPIRING_90') {
      filter.expiryDate = { $gte: now, $lte: new Date(now.getTime() + 90 * 86400000) };
    } else if (expiryFilter === 'HEALTHY') {
      filter.expiryDate = { $gt: new Date(now.getTime() + 90 * 86400000) };
    }

    const [batches, total] = await Promise.all([
      InventoryBatch.find(filter)
        .populate('medicineId', 'name genericName strength dosageForm barcode category reorderLevel')
        .populate('branchId', 'name code')
        .populate('supplierId', 'name')
        .sort({ expiryDate: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      InventoryBatch.countDocuments(filter),
    ]);

    sendSuccess(res, batches, 200, buildPaginationMeta(total, page, limit));
  })
);

const addBatchSchema = z.object({
  branchId: z.string().optional(),
  medicineId: z.string().min(1),
  batchNumber: z.string().min(1).max(60),
  manufactureDate: z.string().optional(),
  expiryDate: z.string().min(4),
  purchasePrice: z.coerce.number().min(0),
  sellingPrice: z.coerce.number().min(0),
  quantity: z.coerce.number().int().min(1),
  reason: z.string().max(240).optional().default('Manual stock batch addition'),
});

router.post(
  '/batches',
  requirePermission(PERMISSIONS.INVENTORY_ADJUST),
  validateBody(addBatchSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });
    const medicine = await Medicine.findOne({
      _id: req.body.medicineId,
      tenantId: req.tenantId,
    }).lean();
    if (!medicine) throw ApiError.notFound('Medicine not found');

    const batchNo = req.body.batchNumber.toUpperCase().trim();
    const existing = await InventoryBatch.findOne({
      tenantId: req.tenantId,
      branchId: branchId!,
      medicineId: medicine._id,
      batchNumber: batchNo,
    });

    let batch;
    if (existing) {
      existing.quantityReceived += req.body.quantity;
      existing.quantityRemaining += req.body.quantity;
      existing.purchasePrice = req.body.purchasePrice;
      existing.sellingPrice = req.body.sellingPrice;
      existing.expiryDate = new Date(req.body.expiryDate);
      existing.isWrittenOff = false;
      batch = await existing.save();
    } else {
      batch = await InventoryBatch.create({
        tenantId: req.tenantId,
        branchId: branchId!,
        medicineId: medicine._id,
        batchNumber: batchNo,
        manufactureDate: req.body.manufactureDate ? new Date(req.body.manufactureDate) : undefined,
        expiryDate: new Date(req.body.expiryDate),
        purchasePrice: req.body.purchasePrice,
        sellingPrice: req.body.sellingPrice,
        quantityReceived: req.body.quantity,
        quantityRemaining: req.body.quantity,
      });
    }

    await StockMovement.create({
      tenantId: req.tenantId,
      branchId: branchId!,
      medicineId: medicine._id,
      batchId: batch._id,
      batchNumber: batch.batchNumber,
      type: 'ADJUSTMENT_IN',
      quantity: req.body.quantity,
      balanceAfter: batch.quantityRemaining,
      unitCost: batch.purchasePrice,
      referenceType: 'MANUAL_BATCH',
      reason: req.body.reason,
      createdBy: req.auth!.userId,
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'INVENTORY',
      action: 'BATCH_ADDED',
      entityType: 'InventoryBatch',
      entityId: batch._id as Types.ObjectId,
      summary: `Added ${req.body.quantity} units of "${medicine.name}" (Batch ${batch.batchNumber})`,
    });

    sendSuccess(res, batch, 201, undefined, 'Inventory batch saved');
  })
);

router.get(
  '/alerts',
  requirePermission(PERMISSIONS.INVENTORY_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const warningDays = req.tenant?.settings?.expiryWarningDays ?? 60;
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const warningDate = new Date(now.getTime() + warningDays * 86400000);

    const batchScope: Record<string, unknown> = {
      tenantId: req.tenantId,
      quantityRemaining: { $gt: 0 },
      isWrittenOff: false,
    };
    if (branchId) batchScope.branchId = branchId;

    const [expiredBatches, expiringSoonBatches, allMedicines, stockAgg] = await Promise.all([
      InventoryBatch.find({ ...batchScope, expiryDate: { $lt: now } })
        .populate('medicineId', 'name genericName strength barcode')
        .populate('branchId', 'name code')
        .sort({ expiryDate: 1 })
        .limit(100)
        .lean(),
      InventoryBatch.find({ ...batchScope, expiryDate: { $gte: now, $lte: warningDate } })
        .populate('medicineId', 'name genericName strength barcode')
        .populate('branchId', 'name code')
        .sort({ expiryDate: 1 })
        .limit(100)
        .lean(),
      Medicine.find({ tenantId: req.tenantId, isActive: true })
        .select('name genericName strength barcode category reorderLevel sellingPrice')
        .lean(),
      InventoryBatch.aggregate([
        { $match: { ...batchScope, expiryDate: { $gte: now } } },
        { $group: { _id: '$medicineId', availableStock: { $sum: '$quantityRemaining' } } },
      ]),
    ]);

    const stockMap = new Map(stockAgg.map((s) => [s._id.toString(), s.availableStock]));
    const lowStock = [];
    const outOfStock = [];

    for (const med of allMedicines) {
      const qty = stockMap.get(med._id.toString()) || 0;
      if (qty <= 0) {
        outOfStock.push({ ...med, availableStock: 0 });
      } else if (qty <= med.reorderLevel) {
        lowStock.push({ ...med, availableStock: qty });
      }
    }

    sendSuccess(res, {
      expiredBatches,
      expiringSoonBatches,
      lowStock,
      outOfStock,
      warningDays,
    });
  })
);

const adjustSchema = z.object({
  batchId: z.string().min(1),
  type: z.enum(['ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'EXPIRED_WRITEOFF']),
  quantity: z.coerce.number().int().min(1),
  reason: z.string().min(2).max(300),
});

router.post(
  '/adjust',
  requirePermission(PERMISSIONS.INVENTORY_ADJUST),
  validateBody(adjustSchema),
  asyncHandler(async (req, res) => {
    const { batchId, type, quantity, reason } = req.body;
    const batch = await InventoryBatch.findOne({ _id: batchId, tenantId: req.tenantId });
    if (!batch) throw ApiError.notFound('Inventory batch not found');

    // Enforce branch access
    await resolveBranchId(req, batch.branchId.toString(), { required: true });

    let delta = quantity;
    if (type === 'ADJUSTMENT_OUT' || type === 'EXPIRED_WRITEOFF') {
      if (batch.quantityRemaining < quantity) {
        throw ApiError.badRequest(
          `Cannot deduct ${quantity} units; batch only has ${batch.quantityRemaining} remaining`
        );
      }
      delta = -quantity;
    }

    batch.quantityRemaining += delta;
    if (type === 'EXPIRED_WRITEOFF' && batch.quantityRemaining === 0) {
      batch.isWrittenOff = true;
    }
    await batch.save();

    const movement = await StockMovement.create({
      tenantId: req.tenantId,
      branchId: batch.branchId,
      medicineId: batch.medicineId,
      batchId: batch._id,
      batchNumber: batch.batchNumber,
      type,
      quantity: delta,
      balanceAfter: batch.quantityRemaining,
      unitCost: batch.purchasePrice,
      referenceType: 'STOCK_ADJUSTMENT',
      reason,
      createdBy: req.auth!.userId,
    });

    await recordAuditLog({
      req,
      branchId: batch.branchId,
      module: 'INVENTORY',
      action: type,
      entityType: 'InventoryBatch',
      entityId: batch._id as Types.ObjectId,
      summary: `Stock ${type} of ${Math.abs(delta)} units on batch ${batch.batchNumber}: ${reason}`,
    });

    sendSuccess(res, { batch, movement }, 200, undefined, 'Inventory adjusted');
  })
);

router.get(
  '/movements',
  requirePermission(PERMISSIONS.INVENTORY_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;
    if (typeof req.query.medicineId === 'string' && Types.ObjectId.isValid(req.query.medicineId)) {
      filter.medicineId = new Types.ObjectId(req.query.medicineId);
    }
    const categoryTypes: Record<string, string[]> = {
      ADJUSTMENT: ['ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'EXPIRED_WRITEOFF'],
      SALE: ['SALE', 'SALE_RETURN'],
      PURCHASE: ['PURCHASE', 'PURCHASE_RETURN'],
      TRANSFER: ['TRANSFER_IN', 'TRANSFER_OUT'],
    };
    if (
      typeof req.query.category === 'string' &&
      categoryTypes[req.query.category as string] !== undefined
    ) {
      filter.type = { $in: categoryTypes[req.query.category as string] };
    }
    if (typeof req.query.type === 'string' && req.query.type !== 'ALL') {
      filter.type = req.query.type;
    }

    const [movements, total] = await Promise.all([
      StockMovement.find(filter)
        .populate('medicineId', 'name genericName strength')
        .populate('branchId', 'name code')
        .populate('createdBy', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      StockMovement.countDocuments(filter),
    ]);

    sendSuccess(res, movements, 200, buildPaginationMeta(total, page, limit));
  })
);

router.get(
  '/fefo-preview',
  requirePermission(PERMISSIONS.INVENTORY_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: true });
    const medicineId = String(req.query.medicineId || '');
    const qty = Math.max(1, Number(req.query.quantity) || 1);
    if (!Types.ObjectId.isValid(medicineId)) throw ApiError.badRequest('Valid medicineId required');

    const preview = await previewFefoAllocation(
      req.tenantId!,
      branchId!,
      new Types.ObjectId(medicineId),
      qty
    );
    sendSuccess(res, preview);
  })
);

// Inter-branch stock transfers
router.get(
  '/transfers',
  requirePermission(PERMISSIONS.INVENTORY_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const [transfers, total] = await Promise.all([
      StockTransfer.find({ tenantId: req.tenantId })
        .populate('fromBranchId', 'name code')
        .populate('toBranchId', 'name code')
        .populate('createdBy', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      StockTransfer.countDocuments({ tenantId: req.tenantId }),
    ]);
    sendSuccess(res, transfers, 200, buildPaginationMeta(total, page, limit));
  })
);

const transferSchema = z.object({
  fromBranchId: z.string().min(1),
  toBranchId: z.string().min(1),
  notes: z.string().max(300).optional().default(''),
  items: z
    .array(
      z.object({
        sourceBatchId: z.string().min(1),
        quantity: z.coerce.number().int().min(1),
      })
    )
    .min(1),
});

router.post(
  '/transfers',
  requirePermission(PERMISSIONS.INVENTORY_TRANSFER),
  requireFeature('multiBranch'),
  validateBody(transferSchema),
  asyncHandler(async (req, res) => {
    const fromBranchId = await resolveBranchId(req, req.body.fromBranchId, { required: true });
    const toBranchObjId = new Types.ObjectId(req.body.toBranchId);

    if (fromBranchId!.equals(toBranchObjId)) {
      throw ApiError.badRequest('Source and destination branches must be different');
    }

    const toBranch = await Branch.findOne({
      _id: toBranchObjId,
      tenantId: req.tenantId,
      isActive: true,
    }).lean();
    if (!toBranch) throw ApiError.notFound('Destination branch not found in your pharmacy');

    const transfer = await runInTransaction(async (session) => {
      const transferNumber = await nextSequenceNumber(req.tenantId!, 'TRF', 5, session);
      const transferItems = [];

      for (const item of req.body.items) {
        const sourceBatch = await InventoryBatch.findOneAndUpdate(
          {
            _id: item.sourceBatchId,
            tenantId: req.tenantId,
            branchId: fromBranchId!,
            quantityRemaining: { $gte: item.quantity },
          },
          { $inc: { quantityRemaining: -item.quantity } },
          { new: true, session: session || undefined }
        );

        if (!sourceBatch) {
          throw ApiError.badRequest('Insufficient stock or invalid batch in source branch');
        }

        const med = await Medicine.findOne({ _id: sourceBatch.medicineId, tenantId: req.tenantId })
          .select('name')
          .session(session || null)
          .lean();

        const destBatch = await InventoryBatch.findOneAndUpdate(
          {
            tenantId: req.tenantId,
            branchId: toBranchObjId,
            medicineId: sourceBatch.medicineId,
            batchNumber: sourceBatch.batchNumber,
          },
          {
            $inc: {
              quantityReceived: item.quantity,
              quantityRemaining: item.quantity,
            },
            $setOnInsert: {
              manufactureDate: sourceBatch.manufactureDate,
              expiryDate: sourceBatch.expiryDate,
              purchasePrice: sourceBatch.purchasePrice,
              sellingPrice: sourceBatch.sellingPrice,
              supplierId: sourceBatch.supplierId,
              isWrittenOff: false,
            },
          },
          { upsert: true, new: true, session: session || undefined }
        );

        await StockMovement.create(
          [
            {
              tenantId: req.tenantId,
              branchId: fromBranchId!,
              medicineId: sourceBatch.medicineId,
              batchId: sourceBatch._id,
              batchNumber: sourceBatch.batchNumber,
              type: 'TRANSFER_OUT',
              quantity: -item.quantity,
              balanceAfter: sourceBatch.quantityRemaining,
              unitCost: sourceBatch.purchasePrice,
              referenceType: 'STOCK_TRANSFER',
              referenceNumber: transferNumber,
              reason: `Transferred to ${toBranch.name}`,
              createdBy: req.auth!.userId,
            },
            {
              tenantId: req.tenantId,
              branchId: toBranchObjId,
              medicineId: sourceBatch.medicineId,
              batchId: destBatch._id,
              batchNumber: destBatch.batchNumber,
              type: 'TRANSFER_IN',
              quantity: item.quantity,
              balanceAfter: destBatch.quantityRemaining,
              unitCost: sourceBatch.purchasePrice,
              referenceType: 'STOCK_TRANSFER',
              referenceNumber: transferNumber,
              reason: `Received transfer ${transferNumber}`,
              createdBy: req.auth!.userId,
            },
          ],
          { session: session || undefined }
        );

        transferItems.push({
          medicineId: sourceBatch.medicineId,
          medicineName: med?.name || 'Medicine',
          sourceBatchId: sourceBatch._id,
          batchNumber: sourceBatch.batchNumber,
          expiryDate: sourceBatch.expiryDate,
          quantity: item.quantity,
          purchasePrice: sourceBatch.purchasePrice,
          sellingPrice: sourceBatch.sellingPrice,
        });
      }

      const [created] = await StockTransfer.create(
        [
          {
            tenantId: req.tenantId,
            transferNumber,
            fromBranchId: fromBranchId!,
            toBranchId: toBranchObjId,
            items: transferItems,
            status: 'COMPLETED',
            notes: req.body.notes,
            createdBy: req.auth!.userId,
            completedBy: req.auth!.userId,
            completedAt: new Date(),
          },
        ],
        { session: session || undefined }
      );
      return created;
    });

    await recordAuditLog({
      req,
      branchId: fromBranchId!,
      module: 'INVENTORY',
      action: 'STOCK_TRANSFER',
      entityType: 'StockTransfer',
      entityId: transfer._id as Types.ObjectId,
      summary: `Completed branch stock transfer ${transfer.transferNumber} (${transfer.items.length} batch items)`,
    });

    sendSuccess(res, transfer, 201, undefined, 'Stock transferred between branches');
  })
);

export default router;
