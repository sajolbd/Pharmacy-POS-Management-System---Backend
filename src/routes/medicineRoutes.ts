import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '../config/permissions';
import {
  requireAuth,
  requirePermission,
  requireTenant,
  resolveBranchId,
} from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { InventoryBatch, StockMovement } from '../models/Inventory';
import { Medicine } from '../models/Medicine';
import { Supplier } from '../models/Purchase';
import { BD_PHARMA_CATALOG, syncBdPharmaCatalogForTenant } from '../seeds/bdPharmaCatalog';
import { recordAuditLog } from '../services/auditService';
import { previewFefoAllocation } from '../services/fefoService';
import { assertQuota } from '../services/subscriptionService';
import { ApiError } from '../utils/ApiError';
import {
  asyncHandler,
  buildPaginationMeta,
  escapeRegex,
  parsePagination,
  sendSuccess,
} from '../utils/http';

const router = Router();
router.use(requireAuth, requireTenant());

const medicineCreateSchema = z.object({
  name: z.string().min(1).max(160),
  genericName: z.string().min(1).max(160),
  brand: z.string().min(1).max(120),
  manufacturer: z.string().max(140).optional().default(''),
  supplierId: z.string().optional(),
  category: z.string().min(1).max(100),
  dosageForm: z.string().min(1).max(60).default('Tablet'),
  strength: z.string().min(1).max(60),
  unit: z.string().min(1).max(40).default('Piece'),
  packSize: z.coerce.number().int().min(1).default(10),
  barcode: z.string().min(3).max(80),
  sku: z.string().max(60).optional(),
  purchasePrice: z.coerce.number().min(0),
  sellingPrice: z.coerce.number().min(0),
  reorderLevel: z.coerce.number().int().min(0).default(20),
  rackLocation: z.string().max(60).optional().default(''),
  prescriptionRequired: z.boolean().optional().default(false),
  description: z.string().max(500).optional().default(''),
  initialBatch: z
    .object({
      branchId: z.string().optional(),
      batchNumber: z.string().min(1).max(60),
      manufactureDate: z.string().optional(),
      expiryDate: z.string().min(4),
      quantity: z.coerce.number().int().min(1),
      purchasePrice: z.coerce.number().min(0).optional(),
      sellingPrice: z.coerce.number().min(0).optional(),
    })
    .optional(),
});

router.get(
  '/meta',
  requirePermission(PERMISSIONS.MEDICINES_VIEW),
  asyncHandler(async (req, res) => {
    const [categories, manufacturers, dosageForms] = await Promise.all([
      Medicine.distinct('category', { tenantId: req.tenantId, isActive: true }),
      Medicine.distinct('manufacturer', { tenantId: req.tenantId, isActive: true }),
      Medicine.distinct('dosageForm', { tenantId: req.tenantId, isActive: true }),
    ]);
    sendSuccess(res, {
      categories: categories.sort(),
      manufacturers: manufacturers.sort(),
      dosageForms: dosageForms.sort(),
    });
  })
);

router.get(
  '/companies',
  requirePermission(PERMISSIONS.MEDICINES_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [suppliers, meds] = await Promise.all([
      Supplier.find({ tenantId: req.tenantId }).sort({ name: 1 }).lean(),
      Medicine.find({ tenantId: req.tenantId, isActive: true })
        .select('_id supplierId reorderLevel')
        .lean(),
    ]);

    const batchMatch: Record<string, unknown> = {
      tenantId: req.tenantId,
      isWrittenOff: false,
      quantityRemaining: { $gt: 0 },
      expiryDate: { $gte: startOfToday },
    };
    if (branchId) batchMatch.branchId = branchId;

    const batchAgg = await InventoryBatch.aggregate([
      { $match: batchMatch },
      { $group: { _id: '$medicineId', qty: { $sum: '$quantityRemaining' } } },
    ]);
    const stockByMed = new Map(batchAgg.map((b) => [b._id.toString(), b.qty as number]));

    const statsBySup = new Map<
      string,
      { medicineCount: number; inStockCount: number; lowStockCount: number; outOfStockCount: number; totalStockUnits: number }
    >();

    for (const med of meds) {
      if (!med.supplierId) continue;
      const key = med.supplierId.toString();
      const entry = statsBySup.get(key) || {
        medicineCount: 0,
        inStockCount: 0,
        lowStockCount: 0,
        outOfStockCount: 0,
        totalStockUnits: 0,
      };
      const avail = stockByMed.get(med._id.toString()) || 0;
      entry.medicineCount += 1;
      entry.totalStockUnits += avail;
      if (avail <= 0) entry.outOfStockCount += 1;
      else if (avail <= med.reorderLevel) entry.lowStockCount += 1;
      else entry.inStockCount += 1;
      statsBySup.set(key, entry);
    }

    const enriched = suppliers
      .map((s) => {
        const st = statsBySup.get(s._id.toString()) || {
          medicineCount: 0,
          inStockCount: 0,
          lowStockCount: 0,
          outOfStockCount: 0,
          totalStockUnits: 0,
        };
        return {
          _id: s._id,
          name: s.name,
          contactPerson: s.contactPerson,
          phone: s.phone,
          address: s.address,
          paymentTermsDays: s.paymentTermsDays,
          ...st,
        };
      })
      .sort((a, b) => b.medicineCount - a.medicineCount || a.name.localeCompare(b.name));

    const bdTotalMeds = BD_PHARMA_CATALOG.reduce((sum, c) => sum + c.medicines.length, 0);
    sendSuccess(res, enriched, 200, {
      totalCompanies: enriched.length,
      totalMedicines: meds.length,
      bdCatalogCompanies: BD_PHARMA_CATALOG.length,
      bdCatalogMedicines: bdTotalMeds,
    });
  })
);

router.post(
  '/sync-bd-catalog',
  requirePermission(PERMISSIONS.MEDICINES_MANAGE),
  asyncHandler(async (req, res) => {
    const result = await syncBdPharmaCatalogForTenant(req.tenantId!);

    await recordAuditLog({
      req,
      module: 'MEDICINE',
      action: 'SYNC_BD_CATALOG',
      entityType: 'MedicineCatalog',
      summary: `Synced Bangladesh pharma catalog (+${result.companiesCreated} companies, +${result.medicinesAdded} medicines)`,
    });

    sendSuccess(
      res,
      result,
      200,
      undefined,
      `Bangladesh Pharma Catalog synced (${result.totalCompanies} companies, ${result.totalMedicines} medicines)`
    );
  })
);

router.get(
  '/barcode/:code',
  requirePermission(PERMISSIONS.MEDICINES_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: true });
    const medicine = await Medicine.findOne({
      tenantId: req.tenantId,
      barcode: req.params.code.trim(),
      isActive: true,
    }).lean();
    if (!medicine) {
      throw ApiError.notFound(`No medicine found for barcode "${req.params.code}"`);
    }

    const preview = await previewFefoAllocation(
      req.tenantId!,
      branchId!,
      medicine._id as Types.ObjectId,
      1
    );

    sendSuccess(res, {
      ...medicine,
      availableStock: preview.totalAvailable,
      nearestExpiry: preview.allocations[0]?.expiryDate || null,
      activeSellingPrice: preview.allocations[0]?.sellingPrice ?? medicine.sellingPrice,
      fefoPreview: preview.allocations,
    });
  })
);

// Lightweight single-request catalog for the POS terminal. The paginated list route
// caps at 300/page, forcing the POS to issue up to 5 requests; this endpoint returns
// every active medicine for the branch (minimal fields) in one round trip.
router.get(
  '/catalog',
  requirePermission(PERMISSIONS.MEDICINES_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || 3000));

    const medicines = await Medicine.find({ tenantId: req.tenantId, isActive: true })
      .select(
        '_id name genericName brand manufacturer category dosageForm strength unit packSize barcode purchasePrice sellingPrice reorderLevel prescriptionRequired'
      )
      .sort({ name: 1 })
      .limit(limit)
      .lean();

    const medIds = medicines.map((m) => m._id);
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    let batchAgg: Array<{
      _id: Types.ObjectId;
      availableStock: number;
      nearestValidExpiry: Date | null;
      fefoSellingPrice: number | null;
    }> = [];
    if (medIds.length > 0) {
      const batchMatch: Record<string, unknown> = {
        tenantId: req.tenantId,
        medicineId: { $in: medIds },
        isWrittenOff: false,
        quantityRemaining: { $gt: 0 },
      };
      if (branchId) batchMatch.branchId = branchId;

      batchAgg = await InventoryBatch.aggregate([
        { $match: batchMatch },
        { $sort: { expiryDate: 1 } },
        {
          $group: {
            _id: '$medicineId',
            availableStock: {
              $sum: {
                $cond: [{ $gte: ['$expiryDate', startOfToday] }, '$quantityRemaining', 0],
              },
            },
            nearestValidExpiry: {
              $min: {
                $cond: [{ $gte: ['$expiryDate', startOfToday] }, '$expiryDate', null],
              },
            },
            fefoSellingPrice: {
              $first: {
                $cond: [{ $gte: ['$expiryDate', startOfToday] }, '$sellingPrice', null],
              },
            },
          },
        },
      ]);
    }

    const stockMap = new Map(batchAgg.map((b) => [b._id.toString(), b]));
    const catalog = medicines.map((m) => {
      const stats = stockMap.get(m._id.toString());
      const availableStock = stats?.availableStock || 0;
      return {
        ...m,
        availableStock,
        nearestExpiry: stats?.nearestValidExpiry || null,
        activeSellingPrice: stats?.fefoSellingPrice ?? m.sellingPrice,
        stockStatus:
          availableStock <= 0
            ? ('OUT_OF_STOCK' as const)
            : availableStock <= m.reorderLevel
              ? ('LOW_STOCK' as const)
              : ('IN_STOCK' as const),
      };
    });

    sendSuccess(res, catalog, 200, {
      total: catalog.length,
      page: 1,
      limit,
      totalPages: 1,
    });
  })
);

router.get(
  '/',
  requirePermission(PERMISSIONS.MEDICINES_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip, sort } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });

    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (req.query.includeInactive !== 'true') {
      filter.isActive = true;
    }
    if (typeof req.query.category === 'string' && req.query.category !== 'ALL') {
      filter.category = req.query.category;
    }
    const andClauses: Record<string, unknown>[] = [];
    if (
      typeof req.query.supplierId === 'string' &&
      req.query.supplierId !== 'ALL' &&
      Types.ObjectId.isValid(req.query.supplierId)
    ) {
      const supObjId = new Types.ObjectId(req.query.supplierId);
      const supplierDoc = await Supplier.findOne({ _id: supObjId, tenantId: req.tenantId })
        .select('name')
        .lean();
      if (supplierDoc) {
        const coreWord = supplierDoc.name
          .replace(/\b(pharmaceuticals?|pharma|ltd\.?|limited|plc|laboratories|labs|enterprise|inc\.?)\b/gi, '')
          .trim()
          .split(/\s+/)[0];
        if (coreWord && coreWord.length >= 3) {
          andClauses.push({
            $or: [
              { supplierId: supObjId },
              {
                supplierId: { $exists: false },
                manufacturer: new RegExp(`^${escapeRegex(coreWord)}`, 'i'),
              },
              {
                supplierId: null,
                manufacturer: new RegExp(`^${escapeRegex(coreWord)}`, 'i'),
              },
            ],
          });
        } else {
          andClauses.push({ supplierId: supObjId });
        }
      } else {
        andClauses.push({ supplierId: supObjId });
      }
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      andClauses.push({
        $or: [
          { name: rx },
          { genericName: rx },
          { brand: rx },
          { manufacturer: rx },
          { barcode: rx },
          { category: rx },
        ],
      });
    }
    if (andClauses.length > 0) {
      filter.$and = andClauses;
    }

    const [medicines, total] = await Promise.all([
      Medicine.find(filter)
        .populate('supplierId', 'name')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Medicine.countDocuments(filter),
    ]);

    const medIds = medicines.map((m) => m._id);
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const batchMatch: Record<string, unknown> = {
      tenantId: req.tenantId,
      medicineId: { $in: medIds },
      isWrittenOff: false,
      quantityRemaining: { $gt: 0 },
    };
    if (branchId) batchMatch.branchId = branchId;

    const batchAgg = await InventoryBatch.aggregate([
      { $match: batchMatch },
      { $sort: { expiryDate: 1 } },
      {
        $group: {
          _id: '$medicineId',
          availableStock: {
            $sum: {
              $cond: [{ $gte: ['$expiryDate', startOfToday] }, '$quantityRemaining', 0],
            },
          },
          expiredStock: {
            $sum: {
              $cond: [{ $lt: ['$expiryDate', startOfToday] }, '$quantityRemaining', 0],
            },
          },
          batchCount: { $sum: 1 },
          nearestValidExpiry: {
            $min: {
              $cond: [{ $gte: ['$expiryDate', startOfToday] }, '$expiryDate', null],
            },
          },
          fefoSellingPrice: {
            $first: {
              $cond: [{ $gte: ['$expiryDate', startOfToday] }, '$sellingPrice', null],
            },
          },
        },
      },
    ]);

    const stockMap = new Map(batchAgg.map((b) => [b._id.toString(), b]));

    let enriched = medicines.map((m) => {
      const stats = stockMap.get(m._id.toString());
      const availableStock = stats?.availableStock || 0;
      const expiredStock = stats?.expiredStock || 0;
      const stockStatus =
        availableStock <= 0
          ? 'OUT_OF_STOCK'
          : availableStock <= m.reorderLevel
            ? 'LOW_STOCK'
            : 'IN_STOCK';
      return {
        ...m,
        availableStock,
        expiredStock,
        batchCount: stats?.batchCount || 0,
        nearestExpiry: stats?.nearestValidExpiry || null,
        activeSellingPrice: stats?.fefoSellingPrice ?? m.sellingPrice,
        stockStatus,
      };
    });

    if (typeof req.query.stockStatus === 'string' && req.query.stockStatus !== 'ALL') {
      enriched = enriched.filter((m) => m.stockStatus === req.query.stockStatus);
    }

    sendSuccess(res, enriched, 200, buildPaginationMeta(total, page, limit));
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.MEDICINES_VIEW),
  asyncHandler(async (req, res) => {
    const medicine = await Medicine.findOne({ _id: req.params.id, tenantId: req.tenantId }).lean();
    if (!medicine) throw ApiError.notFound('Medicine not found');

    const batches = await InventoryBatch.find({
      tenantId: req.tenantId,
      medicineId: medicine._id,
    })
      .populate('branchId', 'name code')
      .sort({ expiryDate: 1 })
      .lean();

    sendSuccess(res, { ...medicine, batches });
  })
);

router.post(
  '/',
  requirePermission(PERMISSIONS.MEDICINES_MANAGE),
  validateBody(medicineCreateSchema),
  asyncHandler(async (req, res) => {
    await assertQuota(req.tenantId!, req.effectivePlan!.limits, 'maxMedicines');

    const { initialBatch, supplierId, ...medData } = req.body;
    let resolvedSupplierId: Types.ObjectId | undefined;
    let resolvedManufacturer = (medData.manufacturer || '').trim();

    if (supplierId && Types.ObjectId.isValid(supplierId)) {
      const sup = await Supplier.findOne({ _id: supplierId, tenantId: req.tenantId }).lean();
      if (!sup) throw ApiError.badRequest('Selected company/supplier not found');
      resolvedSupplierId = sup._id as Types.ObjectId;
      if (!resolvedManufacturer) resolvedManufacturer = sup.name;
    }

    if (!resolvedManufacturer) {
      resolvedManufacturer = medData.brand || 'Generic';
    }

    const medicine = await Medicine.create({
      ...medData,
      manufacturer: resolvedManufacturer,
      ...(resolvedSupplierId ? { supplierId: resolvedSupplierId } : {}),
      tenantId: req.tenantId,
    });

    if (initialBatch) {
      const branchId = await resolveBranchId(req, initialBatch.branchId, { required: true });
      const batch = await InventoryBatch.create({
        tenantId: req.tenantId,
        branchId: branchId!,
        medicineId: medicine._id,
        batchNumber: initialBatch.batchNumber.toUpperCase().trim(),
        manufactureDate: initialBatch.manufactureDate
          ? new Date(initialBatch.manufactureDate)
          : undefined,
        expiryDate: new Date(initialBatch.expiryDate),
        purchasePrice: initialBatch.purchasePrice ?? medicine.purchasePrice,
        sellingPrice: initialBatch.sellingPrice ?? medicine.sellingPrice,
        quantityReceived: initialBatch.quantity,
        quantityRemaining: initialBatch.quantity,
      });

      await StockMovement.create({
        tenantId: req.tenantId,
        branchId: branchId!,
        medicineId: medicine._id,
        batchId: batch._id,
        batchNumber: batch.batchNumber,
        type: 'ADJUSTMENT_IN',
        quantity: initialBatch.quantity,
        balanceAfter: initialBatch.quantity,
        unitCost: batch.purchasePrice,
        referenceType: 'OPENING_STOCK',
        reason: 'Initial opening stock batch',
        createdBy: req.auth!.userId,
      });
    }

    await recordAuditLog({
      req,
      module: 'MEDICINE',
      action: 'CREATE',
      entityType: 'Medicine',
      entityId: medicine._id as Types.ObjectId,
      summary: `Added medicine "${medicine.name}" (${medicine.genericName}, ${medicine.strength})`,
    });

    sendSuccess(res, medicine, 201, undefined, 'Medicine added to catalog');
  })
);

router.patch(
  '/:id',
  requirePermission(PERMISSIONS.MEDICINES_MANAGE),
  asyncHandler(async (req, res) => {
    const { tenantId: _strip, _id: _ignoreId, ...updates } = req.body || {};
    const updateOps: Record<string, unknown> = { $set: updates };
    if (updates.supplierId === '' || updates.supplierId === null) {
      delete updates.supplierId;
      updateOps.$unset = { supplierId: 1 };
    } else if (typeof updates.supplierId === 'string' && Types.ObjectId.isValid(updates.supplierId)) {
      const sup = await Supplier.findOne({ _id: updates.supplierId, tenantId: req.tenantId }).lean();
      if (!sup) throw ApiError.badRequest('Selected company/supplier not found');
      updates.supplierId = sup._id;
      if (!updates.manufacturer) updates.manufacturer = sup.name;
    }
    const medicine = await Medicine.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenantId },
      updateOps,
      { new: true, runValidators: true }
    );
    if (!medicine) throw ApiError.notFound('Medicine not found');

    await recordAuditLog({
      req,
      module: 'MEDICINE',
      action: 'UPDATE',
      entityType: 'Medicine',
      entityId: medicine._id as Types.ObjectId,
      summary: `Updated medicine "${medicine.name}"`,
    });

    sendSuccess(res, medicine, 200, undefined, 'Medicine updated');
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.MEDICINES_MANAGE),
  asyncHandler(async (req, res) => {
    const medicine = await Medicine.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenantId },
      { $set: { isActive: false } },
      { new: true }
    );
    if (!medicine) throw ApiError.notFound('Medicine not found');

    await recordAuditLog({
      req,
      module: 'MEDICINE',
      action: 'ARCHIVE',
      entityType: 'Medicine',
      entityId: medicine._id as Types.ObjectId,
      summary: `Archived medicine "${medicine.name}"`,
    });

    sendSuccess(res, { archived: true });
  })
);

export default router;
