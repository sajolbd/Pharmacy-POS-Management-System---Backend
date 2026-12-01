import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { runInTransaction } from '../config/database';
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
import {
  PurchaseInvoice,
  PurchaseOrder,
  PurchaseReturn,
  Supplier,
  SupplierPayment,
} from '../models/Purchase';
import { recordAuditLog } from '../services/auditService';
import { nextSequenceNumber } from '../services/sequenceService';
import { ApiError } from '../utils/ApiError';
import {
  asyncHandler,
  buildPaginationMeta,
  escapeRegex,
  parsePagination,
  roundMoney,
  sendSuccess,
} from '../utils/http';

const router = Router();
router.use(requireAuth, requireTenant());

// --- Suppliers ---
router.get(
  '/suppliers',
  requirePermission(PERMISSIONS.SUPPLIERS_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip, sort } = parsePagination(req.query as Record<string, unknown>);
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [{ name: rx }, { contactPerson: rx }, { phone: rx }, { email: rx }];
    }

    const [suppliers, total, medCounts] = await Promise.all([
      Supplier.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Supplier.countDocuments(filter),
      Medicine.aggregate([
        { $match: { tenantId: req.tenantId, isActive: true, supplierId: { $ne: null } } },
        { $group: { _id: '$supplierId', count: { $sum: 1 } } },
      ]),
    ]);
    const medCountMap = new Map(medCounts.map((c) => [c._id.toString(), c.count]));
    const enriched = suppliers.map((s) => ({
      ...s,
      medicineCount: medCountMap.get(s._id.toString()) || 0,
    }));
    sendSuccess(res, enriched, 200, buildPaginationMeta(total, page, limit));
  })
);

const supplierSchema = z.object({
  name: z.string().min(2).max(140),
  contactPerson: z.string().max(100).optional().default(''),
  phone: z.string().min(5).max(30),
  email: z.string().email().optional().or(z.literal('')),
  address: z.string().max(300).optional().default(''),
  tradeLicense: z.string().max(80).optional().default(''),
  paymentTermsDays: z.coerce.number().int().min(0).default(30),
  bankDetails: z.string().max(240).optional().default(''),
  notes: z.string().max(400).optional().default(''),
});

router.post(
  '/suppliers',
  requirePermission(PERMISSIONS.SUPPLIERS_MANAGE),
  validateBody(supplierSchema),
  asyncHandler(async (req, res) => {
    const supplier = await Supplier.create({ ...req.body, tenantId: req.tenantId });
    await recordAuditLog({
      req,
      module: 'SUPPLIER',
      action: 'CREATE',
      entityType: 'Supplier',
      entityId: supplier._id as Types.ObjectId,
      summary: `Registered supplier "${supplier.name}"`,
    });
    sendSuccess(res, supplier, 201, undefined, 'Supplier created');
  })
);

router.get(
  '/suppliers/:id',
  requirePermission(PERMISSIONS.SUPPLIERS_VIEW),
  asyncHandler(async (req, res) => {
    const supplier = await Supplier.findOne({ _id: req.params.id, tenantId: req.tenantId }).lean();
    if (!supplier) throw ApiError.notFound('Supplier not found');

    const [invoices, payments, returns] = await Promise.all([
      PurchaseInvoice.find({ tenantId: req.tenantId, supplierId: supplier._id })
        .sort({ receivedDate: -1 })
        .limit(50)
        .lean(),
      SupplierPayment.find({ tenantId: req.tenantId, supplierId: supplier._id })
        .sort({ paidAt: -1 })
        .limit(50)
        .lean(),
      PurchaseReturn.find({ tenantId: req.tenantId, supplierId: supplier._id })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
    ]);
    sendSuccess(res, { supplier, invoices, payments, returns });
  })
);

// --- Last Purchase Rate Lookup (for Real-Life POS Rate Memory) ---
router.get(
  '/last-rates',
  requirePermission(PERMISSIONS.PURCHASES_VIEW),
  asyncHandler(async (req, res) => {
    const match: Record<string, unknown> = { tenantId: req.tenantId };
    if (typeof req.query.supplierId === 'string' && Types.ObjectId.isValid(req.query.supplierId)) {
      match.supplierId = new Types.ObjectId(req.query.supplierId);
    }

    const rows = await PurchaseInvoice.aggregate([
      { $match: match },
      { $sort: { receivedDate: -1, createdAt: -1 } },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.medicineId',
          lastPurchasePrice: { $first: '$items.purchasePrice' },
          lastSellingPrice: { $first: '$items.sellingPrice' },
          lastDiscountPercent: { $first: '$items.discountPercent' },
          lastBatchNumber: { $first: '$items.batchNumber' },
          lastUnitMode: { $first: '$items.unitMode' },
          lastPackSize: { $first: '$items.packSize' },
          lastReceivedDate: { $first: '$receivedDate' },
          lastInvoiceNumber: { $first: '$invoiceNumber' },
        },
      },
    ]);

    const rateMap: Record<string, unknown> = {};
    for (const r of rows) {
      rateMap[r._id.toString()] = {
        purchasePrice: r.lastPurchasePrice,
        sellingPrice: r.lastSellingPrice,
        discountPercent: r.lastDiscountPercent || 0,
        batchNumber: r.lastBatchNumber,
        unitMode: r.lastUnitMode || 'PIECE',
        packSize: r.lastPackSize || 1,
        receivedDate: r.lastReceivedDate,
        invoiceNumber: r.lastInvoiceNumber,
      };
    }

    sendSuccess(res, rateMap);
  })
);

router.patch(
  '/suppliers/:id',
  requirePermission(PERMISSIONS.SUPPLIERS_MANAGE),
  asyncHandler(async (req, res) => {
    const { tenantId: _s, outstandingBalance: _b, totalPurchased: _t, ...updates } = req.body || {};
    const supplier = await Supplier.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenantId },
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!supplier) throw ApiError.notFound('Supplier not found');
    sendSuccess(res, supplier, 200, undefined, 'Supplier updated');
  })
);

// --- Purchase Orders ---
router.get(
  '/orders',
  requirePermission(PERMISSIONS.PURCHASES_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;
    if (typeof req.query.status === 'string' && req.query.status !== 'ALL') {
      filter.status = req.query.status;
    }

    const [orders, total] = await Promise.all([
      PurchaseOrder.find(filter)
        .populate('supplierId', 'name phone')
        .populate('branchId', 'name code')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      PurchaseOrder.countDocuments(filter),
    ]);
    sendSuccess(res, orders, 200, buildPaginationMeta(total, page, limit));
  })
);

const createPoSchema = z.object({
  branchId: z.string().optional(),
  supplierId: z.string().min(1),
  expectedDeliveryDate: z.string().optional(),
  allowCrossCompany: z.boolean().optional().default(false),
  notes: z.string().max(400).optional().default(''),
  items: z
    .array(
      z.object({
        medicineId: z.string().min(1),
        orderedQuantity: z.coerce.number().int().min(1),
        expectedUnitCost: z.coerce.number().min(0),
      })
    )
    .min(1),
});

router.post(
  '/orders',
  requirePermission(PERMISSIONS.PURCHASES_MANAGE),
  validateBody(createPoSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });
    const supplier = await Supplier.findOne({
      _id: req.body.supplierId,
      tenantId: req.tenantId,
    }).lean();
    if (!supplier) throw ApiError.notFound('Supplier not found');

    const medIds = req.body.items.map((i: { medicineId: string }) => new Types.ObjectId(i.medicineId));
    const meds = await Medicine.find({ tenantId: req.tenantId, _id: { $in: medIds } }).lean();
    const medMap = new Map(meds.map((m) => [m._id.toString(), m]));

    let totalAmount = 0;
    const poItems = req.body.items.map(
      (i: { medicineId: string; orderedQuantity: number; expectedUnitCost: number }) => {
        const med = medMap.get(i.medicineId);
        if (!med) throw ApiError.badRequest(`Medicine ${i.medicineId} not found`);
        if (
          !req.body.allowCrossCompany &&
          med.supplierId &&
          !new Types.ObjectId(med.supplierId).equals(supplier._id as Types.ObjectId)
        ) {
          throw ApiError.badRequest(
            `"${med.name}" belongs to ${med.manufacturer}, not "${supplier.name}".`
          );
        }
        const subtotal = roundMoney(i.orderedQuantity * i.expectedUnitCost);
        totalAmount += subtotal;
        return {
          medicineId: med._id,
          medicineName: med.name,
          orderedQuantity: i.orderedQuantity,
          receivedQuantity: 0,
          expectedUnitCost: i.expectedUnitCost,
          subtotal,
        };
      }
    );

    const poNumber = await nextSequenceNumber(req.tenantId!, 'PO', 5);
    const po = await PurchaseOrder.create({
      tenantId: req.tenantId,
      branchId: branchId!,
      supplierId: supplier._id,
      poNumber,
      status: 'ORDERED',
      expectedDeliveryDate: req.body.expectedDeliveryDate
        ? new Date(req.body.expectedDeliveryDate)
        : undefined,
      items: poItems,
      totalAmount: roundMoney(totalAmount),
      notes: req.body.notes,
      createdBy: req.auth!.userId,
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'PURCHASE',
      action: 'PO_CREATE',
      entityType: 'PurchaseOrder',
      entityId: po._id as Types.ObjectId,
      summary: `Created Purchase Order ${po.poNumber} for ${supplier.name} (৳${po.totalAmount})`,
    });

    sendSuccess(res, po, 201, undefined, 'Purchase order created');
  })
);

// --- Batch-Wise Goods Receiving / Purchase Invoices ---
router.get(
  '/invoices',
  requirePermission(PERMISSIONS.PURCHASES_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;
    if (typeof req.query.supplierId === 'string' && Types.ObjectId.isValid(req.query.supplierId)) {
      filter.supplierId = new Types.ObjectId(req.query.supplierId);
    }
    if (typeof req.query.paymentStatus === 'string' && req.query.paymentStatus !== 'ALL') {
      filter.paymentStatus = req.query.paymentStatus;
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [{ invoiceNumber: rx }, { supplierInvoiceRef: rx }];
    }

    const [invoices, total, summaryAgg] = await Promise.all([
      PurchaseInvoice.find(filter)
        .populate('supplierId', 'name phone')
        .populate('branchId', 'name code')
        .populate('receivedBy', 'name')
        .sort({ receivedDate: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      PurchaseInvoice.countDocuments(filter),
      PurchaseInvoice.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            totalPurchased: { $sum: '$totalAmount' },
            totalPaid: { $sum: '$paidAmount' },
            totalDue: { $sum: '$dueAmount' },
          },
        },
      ]),
    ]);
    sendSuccess(res, invoices, 200, {
      ...buildPaginationMeta(total, page, limit),
      summary: {
        totalPurchased: roundMoney(summaryAgg[0]?.totalPurchased || 0),
        totalPaid: roundMoney(summaryAgg[0]?.totalPaid || 0),
        totalDue: roundMoney(summaryAgg[0]?.totalDue || 0),
      },
    });
  })
);

const receivePurchaseSchema = z.object({
  branchId: z.string().optional(),
  supplierId: z.string().min(1),
  purchaseOrderId: z.string().optional(),
  supplierInvoiceRef: z.string().max(80).optional().default(''),
  receivedDate: z.string().optional(),
  dueDate: z.string().optional(),
  purchaseType: z.enum(['CREDIT', 'CASH']).optional(),
  idempotencyKey: z.string().max(120).optional(),
  discountAmount: z.coerce.number().min(0).default(0),
  taxAmount: z.coerce.number().min(0).default(0),
  roundOff: z.coerce.number().min(-100).max(100).optional().default(0),
  paidAmount: z.coerce.number().min(0).default(0),
  paymentMethod: z.enum(['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD']).optional().default('BANK'),
  allowCrossCompany: z.boolean().optional().default(false),
  allowExpired: z.boolean().optional().default(false),
  notes: z.string().max(400).optional().default(''),
  items: z
    .array(
      z.object({
        medicineId: z.string().min(1),
        batchNumber: z.string().min(1).max(60),
        manufactureDate: z.string().optional(),
        expiryDate: z.string().min(4),
        unitMode: z.enum(['PACK', 'PIECE']).optional().default('PIECE'),
        packSize: z.coerce.number().int().min(1).optional().default(1),
        packQuantity: z.coerce.number().min(0).optional(),
        packBonus: z.coerce.number().min(0).optional().default(0),
        quantity: z.coerce.number().int().min(1),
        bonusQuantity: z.coerce.number().int().min(0).default(0),
        purchasePrice: z.coerce.number().min(0),
        discountPercent: z.coerce.number().min(0).max(100).default(0),
        sellingPrice: z.coerce.number().min(0),
        rackLocation: z.string().max(60).optional(),
      })
    )
    .min(1),
});

router.post(
  '/invoices',
  requirePermission(PERMISSIONS.PURCHASES_RECEIVE),
  validateBody(receivePurchaseSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });

    if (req.body.idempotencyKey) {
      const existing = await PurchaseInvoice.findOne({
        tenantId: req.tenantId,
        idempotencyKey: req.body.idempotencyKey,
      }).lean();
      if (existing) {
        return sendSuccess(res, existing, 200, undefined, 'Duplicate purchase invoice prevented');
      }
    }

    const supplier = await Supplier.findOne({
      _id: req.body.supplierId,
      tenantId: req.tenantId,
    });
    if (!supplier) throw ApiError.notFound('Supplier not found');

    const invoice = await runInTransaction(async (session) => {
      const invoiceNumber = await nextSequenceNumber(req.tenantId!, 'PINV', 5, session);
      const medIds = req.body.items.map((i: { medicineId: string }) => new Types.ObjectId(i.medicineId));
      const meds = await Medicine.find({ tenantId: req.tenantId, _id: { $in: medIds } })
        .session(session || null)
        .lean();
      const medMap = new Map(meds.map((m) => [m._id.toString(), m]));

      let subtotal = 0;
      const invoiceItems = [];

      for (const item of req.body.items) {
        const med = medMap.get(item.medicineId);
        if (!med) throw ApiError.badRequest(`Medicine ${item.medicineId} not found`);

        if (
          !req.body.allowCrossCompany &&
          med.supplierId &&
          !new Types.ObjectId(med.supplierId).equals(supplier._id as Types.ObjectId)
        ) {
          throw ApiError.badRequest(
            `"${med.name}" belongs to ${med.manufacturer}, not "${supplier.name}". Select the right company or enable distributor cross-company mode.`
          );
        }

        const batchNo = item.batchNumber.toUpperCase().trim();
        const expiryDate = new Date(item.expiryDate);
        if (Number.isNaN(expiryDate.getTime())) {
          throw ApiError.badRequest(`Invalid expiryDate for "${med.name}"`);
        }
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        if (!req.body.allowExpired && expiryDate < startOfToday) {
          throw ApiError.badRequest(
            `"${med.name}" (Batch ${batchNo}) is already expired (${item.expiryDate}). Cannot receive expired medicine into sellable stock.`
          );
        }

        const bonusQty = Number(item.bonusQuantity) || 0;
        const totalStockUnits = item.quantity + bonusQty;
        const discPct = Math.min(100, Math.max(0, Number(item.discountPercent) || 0));
        const grossLine = item.quantity * item.purchasePrice;
        const lineSub = roundMoney(grossLine - (grossLine * discPct) / 100);
        const effectiveUnitCost =
          totalStockUnits > 0 ? roundMoney(lineSub / totalStockUnits) : item.purchasePrice;

        const batch = await InventoryBatch.findOneAndUpdate(
          {
            tenantId: req.tenantId,
            branchId: branchId!,
            medicineId: med._id,
            batchNumber: batchNo,
          },
          {
            $inc: {
              quantityReceived: totalStockUnits,
              quantityRemaining: totalStockUnits,
            },
            $set: {
              expiryDate,
              purchasePrice: effectiveUnitCost,
              sellingPrice: item.sellingPrice,
              supplierId: supplier._id,
              isWrittenOff: false,
              ...(item.manufactureDate ? { manufactureDate: new Date(item.manufactureDate) } : {}),
            },
          },
          { upsert: true, new: true, session: session || undefined }
        );

        // Update catalog default TP/MRP (and rackLocation if entered) to latest received invoice rates
        const medUpdateFields: Record<string, unknown> = {
          purchasePrice: item.purchasePrice,
          sellingPrice: item.sellingPrice,
        };
        if (typeof item.rackLocation === 'string' && item.rackLocation.trim()) {
          medUpdateFields.rackLocation = item.rackLocation.trim();
        }
        await Medicine.updateOne(
          { _id: med._id, tenantId: req.tenantId },
          { $set: medUpdateFields },
          { session: session || undefined }
        );

        subtotal += lineSub;

        await StockMovement.create(
          [
            {
              tenantId: req.tenantId,
              branchId: branchId!,
              medicineId: med._id,
              batchId: batch._id,
              batchNumber: batch.batchNumber,
              type: 'PURCHASE',
              quantity: totalStockUnits,
              balanceAfter: batch.quantityRemaining,
              unitCost: effectiveUnitCost,
              referenceType: 'PURCHASE_INVOICE',
              referenceNumber: invoiceNumber,
              reason: `Goods received from ${supplier.name}${bonusQty > 0 ? ` (incl. ${bonusQty} bonus)` : ''}`,
              createdBy: req.auth!.userId,
            },
          ],
          { session: session || undefined }
        );

        invoiceItems.push({
          medicineId: med._id,
          medicineName: med.name,
          batchId: batch._id,
          batchNumber: batch.batchNumber,
          manufactureDate: item.manufactureDate ? new Date(item.manufactureDate) : undefined,
          expiryDate,
          unitMode: item.unitMode || 'PIECE',
          packSize: item.packSize || 1,
          packQuantity: item.packQuantity,
          packBonus: item.packBonus || 0,
          quantity: item.quantity,
          bonusQuantity: bonusQty,
          returnedQuantity: 0,
          purchasePrice: item.purchasePrice,
          discountPercent: discPct,
          sellingPrice: item.sellingPrice,
          subtotal: lineSub,
        });
      }

      const roundOff = roundMoney(Number(req.body.roundOff) || 0);
      const totalAmount = Math.max(
        0,
        roundMoney(subtotal - req.body.discountAmount + req.body.taxAmount + roundOff)
      );
      const paidAmount = Math.min(totalAmount, roundMoney(req.body.paidAmount));
      const dueAmount = roundMoney(totalAmount - paidAmount);
      const paymentStatus =
        dueAmount === 0 ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'UNPAID';
      let receivedDate = new Date();
      if (req.body.receivedDate && !Number.isNaN(new Date(req.body.receivedDate).getTime())) {
        const parsed = new Date(req.body.receivedDate);
        if (/^\d{4}-\d{2}-\d{2}$/.test(req.body.receivedDate.trim())) {
          const now = new Date();
          parsed.setUTCHours(
            now.getUTCHours(),
            now.getUTCMinutes(),
            now.getUTCSeconds(),
            now.getUTCMilliseconds()
          );
        }
        receivedDate = parsed;
      }
      const computedDueDate =
        req.body.dueDate && !Number.isNaN(new Date(req.body.dueDate).getTime())
          ? new Date(req.body.dueDate)
          : new Date(receivedDate.getTime() + (supplier.paymentTermsDays || 30) * 86400000);
      const purchaseType =
        req.body.purchaseType || (dueAmount === 0 ? 'CASH' : 'CREDIT');

      const [created] = await PurchaseInvoice.create(
        [
          {
            tenantId: req.tenantId,
            branchId: branchId!,
            supplierId: supplier._id,
            purchaseOrderId: req.body.purchaseOrderId
              ? new Types.ObjectId(req.body.purchaseOrderId)
              : undefined,
            invoiceNumber,
            supplierInvoiceRef: req.body.supplierInvoiceRef,
            idempotencyKey: req.body.idempotencyKey,
            receivedDate,
            dueDate: computedDueDate,
            purchaseType,
            items: invoiceItems,
            subtotal: roundMoney(subtotal),
            discountAmount: roundMoney(req.body.discountAmount),
            taxAmount: roundMoney(req.body.taxAmount),
            roundOff,
            totalAmount,
            paidAmount,
            dueAmount,
            paymentStatus,
            paymentMethod: req.body.paymentMethod,
            notes: req.body.notes,
            receivedBy: req.auth!.userId,
          },
        ],
        { session: session || undefined }
      );

      await Supplier.updateOne(
        { _id: supplier._id, tenantId: req.tenantId },
        {
          $inc: {
            totalPurchased: totalAmount,
            outstandingBalance: dueAmount,
          },
        },
        { session: session || undefined }
      );

      if (paidAmount > 0) {
        const payNum = await nextSequenceNumber(req.tenantId!, 'SPAY', 5, session);
        await SupplierPayment.create(
          [
            {
              tenantId: req.tenantId,
              branchId: branchId!,
              supplierId: supplier._id,
              purchaseInvoiceId: created._id,
              paymentNumber: payNum,
              amount: paidAmount,
              method: req.body.paymentMethod,
              reference: req.body.supplierInvoiceRef || invoiceNumber,
              notes: `Initial payment for ${invoiceNumber}`,
              recordedBy: req.auth!.userId,
            },
          ],
          { session: session || undefined }
        );
      }

      if (req.body.purchaseOrderId && Types.ObjectId.isValid(req.body.purchaseOrderId)) {
        const po = await PurchaseOrder.findOne({
          _id: req.body.purchaseOrderId,
          tenantId: req.tenantId,
        }).session(session || null);
        if (po) {
          for (const recItem of invoiceItems) {
            const poLine = po.items.find((l) => l.medicineId.equals(recItem.medicineId));
            if (poLine) poLine.receivedQuantity += recItem.quantity;
          }
          const allReceived = po.items.every((l) => l.receivedQuantity >= l.orderedQuantity);
          po.status = allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
          await po.save({ session: session || undefined });
        }
      }

      return created;
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'PURCHASE',
      action: 'GOODS_RECEIVED',
      entityType: 'PurchaseInvoice',
      entityId: invoice._id as Types.ObjectId,
      summary: `Received purchase ${invoice.invoiceNumber} from ${supplier.name} (Total ৳${invoice.totalAmount}, Due ৳${invoice.dueAmount})`,
    });

    const populatedInvoice = await PurchaseInvoice.findById(invoice._id)
      .populate('supplierId', 'name phone')
      .populate('branchId', 'name code')
      .populate('receivedBy', 'name')
      .lean();

    sendSuccess(res, populatedInvoice || invoice, 201, undefined, 'Stock received and purchase invoice recorded');
  })
);

// --- Purchase Returns ---
router.get(
  '/returns',
  requirePermission(PERMISSIONS.PURCHASES_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const [returns, total] = await Promise.all([
      PurchaseReturn.find({ tenantId: req.tenantId })
        .populate('supplierId', 'name')
        .populate('purchaseInvoiceId', 'invoiceNumber')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      PurchaseReturn.countDocuments({ tenantId: req.tenantId }),
    ]);
    sendSuccess(res, returns, 200, buildPaginationMeta(total, page, limit));
  })
);

const purchaseReturnSchema = z.object({
  purchaseInvoiceId: z.string().min(1),
  reason: z.string().min(2).max(300),
  items: z
    .array(
      z.object({
        batchId: z.string().min(1),
        quantity: z.coerce.number().int().min(1),
      })
    )
    .min(1),
});

router.post(
  '/returns',
  requirePermission(PERMISSIONS.PURCHASES_RETURN),
  validateBody(purchaseReturnSchema),
  asyncHandler(async (req, res) => {
    const invoice = await PurchaseInvoice.findOne({
      _id: req.body.purchaseInvoiceId,
      tenantId: req.tenantId,
    });
    if (!invoice) throw ApiError.notFound('Purchase invoice not found');

    const retDoc = await runInTransaction(async (session) => {
      const returnNumber = await nextSequenceNumber(req.tenantId!, 'PRET', 5, session);
      let totalReturn = 0;
      const returnItems = [];

      for (const reqItem of req.body.items) {
        const line = invoice.items.find((l) => l.batchId.toString() === reqItem.batchId);
        if (!line) throw ApiError.badRequest('Item batch not found on this purchase invoice');
        const returnable = line.quantity - line.returnedQuantity;
        if (reqItem.quantity > returnable) {
          throw ApiError.badRequest(
            `Cannot return ${reqItem.quantity} of "${line.medicineName}"; max returnable is ${returnable}`
          );
        }

        const updatedBatch = await InventoryBatch.findOneAndUpdate(
          {
            _id: line.batchId,
            tenantId: req.tenantId,
            quantityRemaining: { $gte: reqItem.quantity },
          },
          { $inc: { quantityRemaining: -reqItem.quantity } },
          { new: true, session: session || undefined }
        );
        if (!updatedBatch) {
          throw ApiError.badRequest(
            `Batch ${line.batchNumber} no longer has ${reqItem.quantity} units in stock to return`
          );
        }

        line.returnedQuantity += reqItem.quantity;
        const netUnitRate =
          line.quantity > 0 ? roundMoney(line.subtotal / line.quantity) : line.purchasePrice;
        const sub = roundMoney(reqItem.quantity * netUnitRate);
        totalReturn += sub;

        await StockMovement.create(
          [
            {
              tenantId: req.tenantId,
              branchId: invoice.branchId,
              medicineId: line.medicineId,
              batchId: line.batchId,
              batchNumber: line.batchNumber,
              type: 'PURCHASE_RETURN',
              quantity: -reqItem.quantity,
              balanceAfter: updatedBatch.quantityRemaining,
              unitCost: netUnitRate,
              referenceType: 'PURCHASE_RETURN',
              referenceNumber: returnNumber,
              reason: req.body.reason,
              createdBy: req.auth!.userId,
            },
          ],
          { session: session || undefined }
        );

        returnItems.push({
          medicineId: line.medicineId,
          medicineName: line.medicineName,
          batchId: line.batchId,
          batchNumber: line.batchNumber,
          quantity: reqItem.quantity,
          unitCost: netUnitRate,
          subtotal: sub,
        });
      }

      totalReturn = roundMoney(totalReturn);
      const dueReduction = Math.min(invoice.dueAmount, totalReturn);
      invoice.dueAmount = roundMoney(invoice.dueAmount - dueReduction);
      if (invoice.dueAmount === 0) invoice.paymentStatus = 'PAID';
      await invoice.save({ session: session || undefined });

      await Supplier.updateOne(
        { _id: invoice.supplierId, tenantId: req.tenantId },
        { $inc: { outstandingBalance: -totalReturn } },
        { session: session || undefined }
      );

      const [created] = await PurchaseReturn.create(
        [
          {
            tenantId: req.tenantId,
            branchId: invoice.branchId,
            purchaseInvoiceId: invoice._id,
            supplierId: invoice.supplierId,
            returnNumber,
            items: returnItems,
            totalAmount: totalReturn,
            reason: req.body.reason,
            processedBy: req.auth!.userId,
          },
        ],
        { session: session || undefined }
      );
      return created;
    });

    await recordAuditLog({
      req,
      branchId: invoice.branchId,
      module: 'PURCHASE',
      action: 'PURCHASE_RETURN',
      entityType: 'PurchaseReturn',
      entityId: retDoc._id as Types.ObjectId,
      summary: `Processed purchase return ${retDoc.returnNumber} (৳${retDoc.totalAmount})`,
    });

    sendSuccess(res, retDoc, 201, undefined, 'Purchase return completed');
  })
);

// --- Supplier Payments ---
router.get(
  '/payments',
  requirePermission(PERMISSIONS.SUPPLIERS_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (typeof req.query.supplierId === 'string' && Types.ObjectId.isValid(req.query.supplierId)) {
      filter.supplierId = new Types.ObjectId(req.query.supplierId);
    }

    const [payments, total] = await Promise.all([
      SupplierPayment.find(filter)
        .populate('supplierId', 'name phone')
        .populate('purchaseInvoiceId', 'invoiceNumber')
        .populate('recordedBy', 'name')
        .sort({ paidAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      SupplierPayment.countDocuments(filter),
    ]);
    sendSuccess(res, payments, 200, buildPaginationMeta(total, page, limit));
  })
);

const supplierPaymentSchema = z.object({
  branchId: z.string().optional(),
  supplierId: z.string().min(1),
  purchaseInvoiceId: z.string().optional(),
  idempotencyKey: z.string().max(120).optional(),
  amount: z.coerce.number().positive(),
  method: z.enum(['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD']),
  reference: z.string().max(120).optional().default(''),
  notes: z.string().max(300).optional().default(''),
});

router.post(
  '/payments',
  requirePermission(PERMISSIONS.SUPPLIERS_PAY),
  validateBody(supplierPaymentSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });

    if (req.body.idempotencyKey) {
      const dup = await SupplierPayment.findOne({
        tenantId: req.tenantId,
        idempotencyKey: req.body.idempotencyKey,
      }).lean();
      if (dup) return sendSuccess(res, dup, 200, undefined, 'Payment already recorded');
    }

    const supplier = await Supplier.findOne({
      _id: req.body.supplierId,
      tenantId: req.tenantId,
    });
    if (!supplier) throw ApiError.notFound('Supplier not found');

    const payment = await runInTransaction(async (session) => {
      const paymentNumber = await nextSequenceNumber(req.tenantId!, 'SPAY', 5, session);
      const amount = roundMoney(req.body.amount);

      const [created] = await SupplierPayment.create(
        [
          {
            tenantId: req.tenantId,
            branchId: branchId!,
            supplierId: supplier._id,
            purchaseInvoiceId: req.body.purchaseInvoiceId
              ? new Types.ObjectId(req.body.purchaseInvoiceId)
              : undefined,
            paymentNumber,
            idempotencyKey: req.body.idempotencyKey,
            amount,
            method: req.body.method,
            reference: req.body.reference,
            notes: req.body.notes,
            recordedBy: req.auth!.userId,
          },
        ],
        { session: session || undefined }
      );

      await Supplier.updateOne(
        { _id: supplier._id, tenantId: req.tenantId },
        { $inc: { outstandingBalance: -amount } },
        { session: session || undefined }
      );

      if (req.body.purchaseInvoiceId && Types.ObjectId.isValid(req.body.purchaseInvoiceId)) {
        const inv = await PurchaseInvoice.findOne({
          _id: req.body.purchaseInvoiceId,
          tenantId: req.tenantId,
        }).session(session || null);
        if (inv) {
          inv.paidAmount = roundMoney(inv.paidAmount + amount);
          inv.dueAmount = Math.max(0, roundMoney(inv.totalAmount - inv.paidAmount));
          inv.paymentStatus = inv.dueAmount === 0 ? 'PAID' : 'PARTIAL';
          await inv.save({ session: session || undefined });
        }
      }

      return created;
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'SUPPLIER',
      action: 'PAYMENT',
      entityType: 'SupplierPayment',
      entityId: payment._id as Types.ObjectId,
      summary: `Paid ৳${payment.amount} to supplier "${supplier.name}" via ${payment.method}`,
    });

    sendSuccess(res, payment, 201, undefined, 'Supplier payment recorded');
  })
);

export default router;
