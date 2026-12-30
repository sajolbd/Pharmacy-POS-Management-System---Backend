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
import { Customer, Prescription } from '../models/Customer';
import { CashRegisterSession } from '../models/Finance';
import { InventoryBatch, StockMovement } from '../models/Inventory';
import { Medicine } from '../models/Medicine';
import { Sale, SaleReturn } from '../models/Sale';
import { SaleDraft } from '../models/SaleDraft';
import saleDraftRoutes from './saleDraftRoutes';
import { recordAuditLog } from '../services/auditService';
import { deductStockFefo } from '../services/fefoService';
import { nextSequenceNumber } from '../services/sequenceService';
import { assertQuota } from '../services/subscriptionService';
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
router.use('/drafts', saleDraftRoutes);

const createSaleSchema = z.object({
  branchId: z.string().optional(),
  draftId: z.string().optional(),
  idempotencyKey: z.string().max(120).optional(),
  customerId: z.string().optional(),
  customerName: z.string().max(120).optional(),
  customerPhone: z.string().max(30).optional(),
  prescriptionId: z.string().optional(),
  items: z
    .array(
      z.object({
        medicineId: z.string().min(1),
        quantity: z.coerce.number().int().min(1),
        unitPrice: z.coerce.number().min(0).optional(),
        discountAmount: z.coerce.number().min(0).default(0),
      })
    )
    .min(1),
  cartDiscountType: z.enum(['FIXED', 'PERCENT']).default('FIXED'),
  cartDiscountValue: z.coerce.number().min(0).default(0),
  vatRate: z.coerce.number().min(0).max(50).optional(),
  loyaltyPointsRedeemed: z.coerce.number().int().min(0).default(0),
  payments: z
    .array(
      z.object({
        method: z.enum(['CASH', 'CARD', 'BKASH', 'NAGAD', 'BANK']),
        amount: z.coerce.number().min(0),
        reference: z.string().max(120).optional().default(''),
      })
    )
    .default([]),
  notes: z.string().max(400).optional().default(''),
});

router.post(
  '/',
  requirePermission(PERMISSIONS.SALES_CREATE),
  validateBody(createSaleSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });

    // Idempotency guard: prevent duplicate invoices and double billing
    if (req.body.idempotencyKey) {
      const existing = await Sale.findOne({
        tenantId: req.tenantId,
        idempotencyKey: req.body.idempotencyKey,
      }).lean();
      if (existing) {
        return sendSuccess(
          res,
          existing,
          200,
          { deduplicated: true },
          'Duplicate invoice prevented (idempotent replay)'
        );
      }
    }

    await assertQuota(req.tenantId!, req.effectivePlan!.limits, 'maxMonthlyInvoices');

    const settings = req.tenant!.settings;
    const vatRate = req.body.vatRate !== undefined ? req.body.vatRate : (settings?.vatRate ?? 0);

    const sale = await runInTransaction(async (session) => {
      const prefix = settings?.invoicePrefix || 'INV';
      const invoiceNumber = await nextSequenceNumber(req.tenantId!, prefix, 5, session);

      // Optional customer validation
      let customer = null;
      if (req.body.customerId && Types.ObjectId.isValid(req.body.customerId)) {
        customer = await Customer.findOne({
          _id: req.body.customerId,
          tenantId: req.tenantId,
        }).session(session || null);
        if (!customer) throw ApiError.notFound('Customer not found');
      }

      // Loyalty redemption check
      let loyaltyPointsRedeemed = 0;
      let loyaltyDiscountAmount = 0;
      if (req.body.loyaltyPointsRedeemed > 0) {
        if (!customer) {
          throw ApiError.badRequest('A registered customer is required to redeem loyalty points');
        }
        if (customer.loyaltyPoints < req.body.loyaltyPointsRedeemed) {
          throw ApiError.badRequest(
            `Customer only has ${customer.loyaltyPoints} loyalty points available`
          );
        }
        loyaltyPointsRedeemed = req.body.loyaltyPointsRedeemed;
        loyaltyDiscountAmount = roundMoney(
          loyaltyPointsRedeemed * (settings?.loyaltyRedeemValue ?? 1)
        );
      }

      let subtotal = 0;
      let itemDiscountTotal = 0;
      let totalCost = 0;
      const saleItems = [];

      for (const reqItem of req.body.items) {
        const med = await Medicine.findOne({
          _id: reqItem.medicineId,
          tenantId: req.tenantId,
          isActive: true,
        })
          .session(session || null)
          .lean();
        if (!med) throw ApiError.notFound(`Medicine ${reqItem.medicineId} not found`);

        const fefoResult = await deductStockFefo({
          tenantId: req.tenantId!,
          branchId: branchId!,
          medicineId: med._id as Types.ObjectId,
          quantity: reqItem.quantity,
          referenceType: 'SALE',
          referenceNumber: invoiceNumber,
          userId: req.auth!.userId,
          session,
        });

        const unitPrice = reqItem.unitPrice ?? fefoResult.weightedSellingPrice ?? med.sellingPrice;
        const grossLine = roundMoney(unitPrice * reqItem.quantity);
        const lineDiscount = Math.min(grossLine, roundMoney(reqItem.discountAmount || 0));
        const lineTotal = roundMoney(grossLine - lineDiscount);

        subtotal += grossLine;
        itemDiscountTotal += lineDiscount;
        totalCost += fefoResult.totalCost;

        saleItems.push({
          medicineId: med._id,
          medicineName: med.name,
          genericName: med.genericName,
          barcode: med.barcode,
          quantity: reqItem.quantity,
          returnedQuantity: 0,
          unitPrice,
          discountAmount: lineDiscount,
          lineTotal,
          totalCost: fefoResult.totalCost,
          batchAllocations: fefoResult.allocations,
        });
      }

      subtotal = roundMoney(subtotal);
      itemDiscountTotal = roundMoney(itemDiscountTotal);
      const afterItemDiscount = roundMoney(subtotal - itemDiscountTotal);

      const cartDiscountAmount =
        req.body.cartDiscountType === 'PERCENT'
          ? roundMoney((afterItemDiscount * Math.min(100, req.body.cartDiscountValue)) / 100)
          : Math.min(afterItemDiscount, roundMoney(req.body.cartDiscountValue));

      const afterCartDiscount = Math.max(0, roundMoney(afterItemDiscount - cartDiscountAmount));
      loyaltyDiscountAmount = Math.min(afterCartDiscount, loyaltyDiscountAmount);
      const taxableAmount = Math.max(0, roundMoney(afterCartDiscount - loyaltyDiscountAmount));

      const vatAmount = settings?.vatInclusive
        ? roundMoney(taxableAmount - taxableAmount / (1 + vatRate / 100))
        : roundMoney((taxableAmount * vatRate) / 100);

      const grandTotal = settings?.vatInclusive
        ? taxableAmount
        : roundMoney(taxableAmount + vatAmount);

      const validPayments = (req.body.payments || []).filter(
        (p: { amount: number }) => p.amount > 0
      );
      const totalTendered = roundMoney(
        validPayments.reduce((sum: number, p: { amount: number }) => sum + p.amount, 0)
      );
      const paidAmount = Math.min(grandTotal, totalTendered);
      const changeAmount = Math.max(0, roundMoney(totalTendered - grandTotal));
      const dueAmount = Math.max(0, roundMoney(grandTotal - paidAmount));

      if (dueAmount > 0 && !customer) {
        throw ApiError.badRequest(
          'Please select or register a customer to record a partial or due credit sale'
        );
      }

      const paymentStatus =
        dueAmount === 0 ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'DUE';

      const earnPer = settings?.loyaltyEarnPerAmount || 100;
      const loyaltyPointsEarned =
        customer && settings?.loyaltyEnabled && req.effectivePlan?.features.loyalty
          ? Math.floor(grandTotal / earnPer)
          : 0;

      // Link open cash register session for this branch if present
      const openShift = await CashRegisterSession.findOne({
        tenantId: req.tenantId,
        branchId: branchId!,
        status: 'OPEN',
      }).session(session || null);

      const netRevenue = settings?.vatInclusive
        ? roundMoney(grandTotal - vatAmount)
        : taxableAmount;
      const grossProfit = roundMoney(netRevenue - totalCost);

      const [createdSale] = await Sale.create(
        [
          {
            tenantId: req.tenantId,
            branchId: branchId!,
            invoiceNumber,
            idempotencyKey: req.body.idempotencyKey,
            customerId: customer?._id,
            customerName: customer?.name || req.body.customerName || 'Walk-in Customer',
            customerPhone: customer?.phone || req.body.customerPhone || '',
            prescriptionId: req.body.prescriptionId
              ? new Types.ObjectId(req.body.prescriptionId)
              : undefined,
            items: saleItems,
            subtotal,
            itemDiscountTotal,
            cartDiscountType: req.body.cartDiscountType,
            cartDiscountValue: req.body.cartDiscountValue,
            cartDiscountAmount,
            loyaltyPointsRedeemed,
            loyaltyDiscountAmount,
            loyaltyPointsEarned,
            vatRate,
            vatAmount,
            grandTotal,
            totalCost: roundMoney(totalCost),
            grossProfit,
            payments: validPayments,
            paidAmount,
            changeAmount,
            dueAmount,
            paymentStatus,
            status: 'COMPLETED',
            notes: req.body.notes,
            cashierId: req.auth!.userId,
            cashierName: req.auth!.name,
            cashRegisterSessionId: openShift?._id,
            soldAt: new Date(),
          },
        ],
        { session: session || undefined }
      );

      // Update customer balances & loyalty points
      if (customer) {
        customer.totalSpent = roundMoney(customer.totalSpent + grandTotal);
        customer.visitCount += 1;
        customer.dueBalance = roundMoney(customer.dueBalance + dueAmount);
        customer.loyaltyPoints = Math.max(
          0,
          customer.loyaltyPoints - loyaltyPointsRedeemed + loyaltyPointsEarned
        );
        await customer.save({ session: session || undefined });
      }

      // Mark prescription as dispensed if linked
      if (req.body.prescriptionId && Types.ObjectId.isValid(req.body.prescriptionId)) {
        await Prescription.updateOne(
          { _id: req.body.prescriptionId, tenantId: req.tenantId },
          {
            $set: { status: 'DISPENSED' },
            $addToSet: { dispensedSaleIds: createdSale._id },
          },
          { session: session || undefined }
        );
      }

      // Update cash register cashSales (net of change returned)
      if (openShift) {
        const cashTendered = validPayments
          .filter((p: { method: string }) => p.method === 'CASH')
          .reduce((s: number, p: { amount: number }) => s + p.amount, 0);
        const netCashInDrawer = Math.max(0, roundMoney(cashTendered - changeAmount));
        if (netCashInDrawer > 0) {
          openShift.cashSales = roundMoney(openShift.cashSales + netCashInDrawer);
          openShift.expectedClosingBalance = roundMoney(
            openShift.openingBalance +
              openShift.cashSales +
              openShift.cashDueCollections +
              openShift.cashInTotal -
              openShift.cashRefunds -
              openShift.cashExpenses -
              openShift.cashOutTotal
          );
          await openShift.save({ session: session || undefined });
        }
      }

      return createdSale;
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'POS',
      action: 'SALE_CREATE',
      entityType: 'Sale',
      entityId: sale._id as Types.ObjectId,
      summary: `Completed POS invoice ${sale.invoiceNumber} — Total ৳${sale.grandTotal} (${sale.paymentStatus})`,
    });

    // Attach prescription details so the receipt can print Rx info & dosage instructions
    let salePayload: Record<string, unknown> = { ...sale.toObject() };
    if (req.body.prescriptionId && Types.ObjectId.isValid(req.body.prescriptionId)) {
      const rx = await Prescription.findOne({
        _id: req.body.prescriptionId,
        tenantId: req.tenantId,
      })
        .populate('items.medicineId', 'name strength')
        .select('prescriptionNumber doctorName hospitalName items')
        .lean();
      if (rx) {
        salePayload.prescription = {
          prescriptionNumber: rx.prescriptionNumber,
          doctorName: rx.doctorName,
          hospitalName: rx.hospitalName || '',
          items: (rx.items || []).map((it) => ({
            medicineName: it.medicineName,
            strength: (it.medicineId as { name?: string; strength?: string } | null)?.strength,
            dosageInstruction: it.dosageInstruction,
            durationDays: it.durationDays,
            quantity: it.quantity,
          })),
        };
      }
    }

    // Auto-clear held draft if this sale was resumed from a draft
    if (req.body.draftId && Types.ObjectId.isValid(req.body.draftId)) {
      await SaleDraft.deleteOne({ _id: req.body.draftId, tenantId: req.tenantId }).catch(() => {});
    }

    sendSuccess(res, salePayload, 201, undefined, 'Sale invoice generated');
  })
);

router.get(
  '/returns',
  requirePermission(PERMISSIONS.SALES_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;

    const [returns, total] = await Promise.all([
      SaleReturn.find(filter)
        .populate('branchId', 'name code')
        .populate('processedBy', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      SaleReturn.countDocuments(filter),
    ]);
    sendSuccess(res, returns, 200, buildPaginationMeta(total, page, limit));
  })
);

router.get(
  '/',
  requirePermission(PERMISSIONS.SALES_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;

    if (typeof req.query.paymentStatus === 'string' && req.query.paymentStatus !== 'ALL') {
      filter.paymentStatus = req.query.paymentStatus;
    }
    if (typeof req.query.status === 'string' && req.query.status !== 'ALL') {
      filter.status = req.query.status;
    }
    if (typeof req.query.customerId === 'string' && Types.ObjectId.isValid(req.query.customerId)) {
      filter.customerId = new Types.ObjectId(req.query.customerId);
    }
    if (typeof req.query.from === 'string' || typeof req.query.to === 'string') {
      const dateRange: Record<string, Date> = {};
      if (typeof req.query.from === 'string' && req.query.from) {
        dateRange.$gte = new Date(req.query.from);
      }
      if (typeof req.query.to === 'string' && req.query.to) {
        const toDate = new Date(req.query.to);
        toDate.setHours(23, 59, 59, 999);
        dateRange.$lte = toDate;
      }
      if (Object.keys(dateRange).length > 0) filter.soldAt = dateRange;
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [
        { invoiceNumber: rx },
        { customerName: rx },
        { customerPhone: rx },
        { cashierName: rx },
      ];
    }

    const [sales, total] = await Promise.all([
      Sale.find(filter)
        .populate('branchId', 'name code address phone drugLicenseNumber')
        .sort({ soldAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Sale.countDocuments(filter),
    ]);

    sendSuccess(res, sales, 200, buildPaginationMeta(total, page, limit));
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.SALES_VIEW),
  asyncHandler(async (req, res) => {
    const sale = await Sale.findOne({ _id: req.params.id, tenantId: req.tenantId })
      .populate('branchId', 'name code address phone drugLicenseNumber')
      .populate('customerId', 'name phone address loyaltyPoints dueBalance')
      .populate({
        path: 'prescriptionId',
        select: 'prescriptionNumber doctorName hospitalName items',
        populate: { path: 'items.medicineId', select: 'name strength' },
      })
      .lean();
    if (!sale) throw ApiError.notFound('Sale invoice not found');

    const returns = await SaleReturn.find({ tenantId: req.tenantId, saleId: sale._id })
      .sort({ createdAt: -1 })
      .lean();

    const rx = sale.prescriptionId as
      | {
          prescriptionNumber?: string;
          doctorName?: string;
          hospitalName?: string;
          items?: Array<{
            medicineId?: { name?: string; strength?: string } | null;
            medicineName?: string;
            dosageInstruction?: string;
            durationDays?: number;
            quantity: number;
          }>;
        }
      | null
      | undefined;
    const prescription = rx?.prescriptionNumber
      ? {
          prescriptionNumber: rx.prescriptionNumber,
          doctorName: rx.doctorName || '',
          hospitalName: rx.hospitalName || '',
          items: (rx.items || []).map((it) => ({
            medicineName: it.medicineName,
            strength: it.medicineId?.strength,
            dosageInstruction: it.dosageInstruction,
            durationDays: it.durationDays,
            quantity: it.quantity,
          })),
        }
      : undefined;

    sendSuccess(res, { ...sale, prescription, returns });
  })
);

const saleReturnSchema = z.object({
  reason: z.string().min(2).max(300),
  refundMethod: z.enum(['CASH', 'CARD', 'BKASH', 'NAGAD', 'BANK']).default('CASH'),
  restock: z.boolean().default(true),
  items: z
    .array(
      z.object({
        medicineId: z.string().min(1),
        quantity: z.coerce.number().int().min(1),
      })
    )
    .min(1),
});

router.post(
  '/:id/return',
  requirePermission(PERMISSIONS.SALES_RETURN),
  validateBody(saleReturnSchema),
  asyncHandler(async (req, res) => {
    const sale = await Sale.findOne({ _id: req.params.id, tenantId: req.tenantId });
    if (!sale) throw ApiError.notFound('Sale invoice not found');

    const retDoc = await runInTransaction(async (session) => {
      const returnNumber = await nextSequenceNumber(req.tenantId!, 'SRET', 5, session);
      let refundGross = 0;
      const returnItems = [];
      const now = new Date();

      for (const reqItem of req.body.items) {
        const saleLine = sale.items.find((i) => i.medicineId.toString() === reqItem.medicineId);
        if (!saleLine) throw ApiError.badRequest('Medicine not found on this invoice');

        const returnable = saleLine.quantity - saleLine.returnedQuantity;
        if (reqItem.quantity > returnable) {
          throw ApiError.badRequest(
            `Cannot return ${reqItem.quantity} of "${saleLine.medicineName}"; max returnable is ${returnable}`
          );
        }

        const effectiveUnitNet = roundMoney(saleLine.lineTotal / saleLine.quantity);
        const refundSub = roundMoney(effectiveUnitNet * reqItem.quantity);
        refundGross += refundSub;
        saleLine.returnedQuantity += reqItem.quantity;

        // Restock back to original FEFO batches (only if not expired and restock enabled)
        let didRestock = false;
        if (req.body.restock) {
          let toRestock = reqItem.quantity;
          for (const alloc of saleLine.batchAllocations) {
            if (toRestock <= 0) break;
            if (new Date(alloc.expiryDate) < now) continue;
            const putBack = Math.min(alloc.quantity, toRestock);
            const updatedBatch = await InventoryBatch.findOneAndUpdate(
              { _id: alloc.batchId, tenantId: req.tenantId },
              { $inc: { quantityRemaining: putBack } },
              { new: true, session: session || undefined }
            );
            if (updatedBatch) {
              didRestock = true;
              await StockMovement.create(
                [
                  {
                    tenantId: req.tenantId,
                    branchId: sale.branchId,
                    medicineId: saleLine.medicineId,
                    batchId: alloc.batchId,
                    batchNumber: alloc.batchNumber,
                    type: 'SALE_RETURN',
                    quantity: putBack,
                    balanceAfter: updatedBatch.quantityRemaining,
                    unitCost: alloc.purchasePrice,
                    referenceType: 'SALE_RETURN',
                    referenceId: sale._id,
                    referenceNumber: returnNumber,
                    reason: req.body.reason,
                    createdBy: req.auth!.userId,
                  },
                ],
                { session: session || undefined }
              );
              toRestock -= putBack;
            }
          }
        }

        returnItems.push({
          medicineId: saleLine.medicineId,
          medicineName: saleLine.medicineName,
          quantity: reqItem.quantity,
          unitPrice: effectiveUnitNet,
          refundSubtotal: refundSub,
          restocked: didRestock,
        });
      }

      // Proportional ratio of grandTotal to net line totals (accounts for cart discount + VAT)
      const totalLineTotals = sale.items.reduce((s, i) => s + i.lineTotal, 0) || 1;
      const ratio = sale.grandTotal / totalLineTotals;
      const refundAmount = roundMoney(Math.min(sale.grandTotal, refundGross * ratio));

      const allReturned = sale.items.every((i) => i.returnedQuantity >= i.quantity);
      sale.status = allReturned ? 'RETURNED' : 'PARTIALLY_RETURNED';

      // Reduce due first if invoice had remaining due
      const dueReduction = Math.min(sale.dueAmount, refundAmount);
      const cashOrGatewayRefund = roundMoney(refundAmount - dueReduction);
      sale.dueAmount = roundMoney(sale.dueAmount - dueReduction);
      if (sale.dueAmount === 0 && sale.paymentStatus !== 'PAID') {
        sale.paymentStatus = 'PAID';
      }
      await sale.save({ session: session || undefined });

      if (sale.customerId && dueReduction > 0) {
        await Customer.updateOne(
          { _id: sale.customerId, tenantId: req.tenantId },
          { $inc: { dueBalance: -dueReduction } },
          { session: session || undefined }
        );
      }

      if (req.body.refundMethod === 'CASH' && cashOrGatewayRefund > 0) {
        const openShift = await CashRegisterSession.findOne({
          tenantId: req.tenantId,
          branchId: sale.branchId,
          status: 'OPEN',
        }).session(session || null);
        if (openShift) {
          openShift.cashRefunds = roundMoney(openShift.cashRefunds + cashOrGatewayRefund);
          openShift.expectedClosingBalance = roundMoney(
            openShift.openingBalance +
              openShift.cashSales +
              openShift.cashDueCollections +
              openShift.cashInTotal -
              openShift.cashRefunds -
              openShift.cashExpenses -
              openShift.cashOutTotal
          );
          await openShift.save({ session: session || undefined });
        }
      }

      const [created] = await SaleReturn.create(
        [
          {
            tenantId: req.tenantId,
            branchId: sale.branchId,
            saleId: sale._id,
            saleInvoiceNumber: sale.invoiceNumber,
            returnNumber,
            customerId: sale.customerId,
            items: returnItems,
            refundAmount,
            refundMethod: req.body.refundMethod,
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
      branchId: sale.branchId,
      module: 'POS',
      action: 'SALE_RETURN',
      entityType: 'SaleReturn',
      entityId: retDoc._id as Types.ObjectId,
      summary: `Processed sale return ${retDoc.returnNumber} for ${sale.invoiceNumber} (Refund ৳${retDoc.refundAmount})`,
    });

    sendSuccess(res, retDoc, 201, undefined, 'Sale return & refund processed');
  })
);

export default router;
