import { Router } from 'express';
import { PERMISSIONS } from '../config/permissions';
import {
  requireAuth,
  requirePermission,
  requireTenant,
  resolveBranchId,
} from '../middleware/auth';
import { Customer } from '../models/Customer';
import { Expense } from '../models/Finance';
import { Branch } from '../models/Identity';
import { InventoryBatch } from '../models/Inventory';
import { Medicine } from '../models/Medicine';
import { PurchaseInvoice, Supplier } from '../models/Purchase';
import { Sale, SaleReturn } from '../models/Sale';
import { asyncHandler, roundMoney, sendSuccess } from '../utils/http';

const router = Router();
router.use(requireAuth, requireTenant());

function resolveDateRange(query: Record<string, unknown>, defaultDays = 30) {
  const now = new Date();
  const to =
    typeof query.to === 'string' && query.to
      ? new Date(`${query.to}T23:59:59.999Z`)
      : now;
  const from =
    typeof query.from === 'string' && query.from
      ? new Date(`${query.from}T00:00:00.000Z`)
      : new Date(to.getTime() - defaultDays * 86400000);
  return { from, to };
}

// 1. Main Pharmacy Dashboard Overview
router.get(
  '/dashboard',
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const periodStart = new Date(now.getTime() - days * 86400000);
    const chartStart = new Date(now.getTime() - 13 * 86400000);
    chartStart.setHours(0, 0, 0, 0);

    const warningDays = req.tenant?.settings?.expiryWarningDays ?? 60;
    const warningDate = new Date(startOfToday.getTime() + warningDays * 86400000);

    const scope: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) scope.branchId = branchId;

    const [
      todaySalesAgg,
      periodSalesAgg,
      periodReturnsAgg,
      periodExpensesAgg,
      dailySalesAgg,
      dailyExpensesAgg,
      paymentBreakdown,
      topMedicines,
      recentSales,
      batchValuationAgg,
      expiredBatches,
      expiringSoonBatches,
      allMedicines,
      validStockAgg,
    ] = await Promise.all([
      Sale.aggregate([
        { $match: { ...scope, soldAt: { $gte: startOfToday } } },
        {
          $group: {
            _id: null,
            salesCount: { $sum: 1 },
            revenue: { $sum: '$grandTotal' },
            grossProfit: { $sum: '$grossProfit' },
          },
        },
      ]),
      Sale.aggregate([
        { $match: { ...scope, soldAt: { $gte: periodStart } } },
        {
          $group: {
            _id: null,
            salesCount: { $sum: 1 },
            revenue: { $sum: '$grandTotal' },
            cogs: { $sum: '$totalCost' },
            grossProfit: { $sum: '$grossProfit' },
            dueTotal: { $sum: '$dueAmount' },
          },
        },
      ]),
      SaleReturn.aggregate([
        { $match: { ...scope, createdAt: { $gte: periodStart } } },
        { $group: { _id: null, total: { $sum: '$refundAmount' } } },
      ]),
      Expense.aggregate([
        { $match: { ...scope, expenseDate: { $gte: periodStart } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Sale.aggregate([
        { $match: { ...scope, soldAt: { $gte: chartStart } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$soldAt' } },
            revenue: { $sum: '$grandTotal' },
            profit: { $sum: '$grossProfit' },
            orders: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Expense.aggregate([
        { $match: { ...scope, expenseDate: { $gte: chartStart } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$expenseDate' } },
            expense: { $sum: '$amount' },
          },
        },
      ]),
      Sale.aggregate([
        { $match: { ...scope, soldAt: { $gte: periodStart } } },
        { $unwind: '$payments' },
        { $group: { _id: '$payments.method', amount: { $sum: '$payments.amount' } } },
      ]),
      Sale.aggregate([
        { $match: { ...scope, soldAt: { $gte: periodStart } } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.medicineId',
            name: { $first: '$items.medicineName' },
            quantity: { $sum: '$items.quantity' },
            revenue: { $sum: '$items.lineTotal' },
            profit: { $sum: { $subtract: ['$items.lineTotal', '$items.totalCost'] } },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 6 },
      ]),
      Sale.find(scope)
        .populate('branchId', 'name code')
        .sort({ soldAt: -1 })
        .limit(8)
        .lean(),
      InventoryBatch.aggregate([
        {
          $match: {
            ...scope,
            quantityRemaining: { $gt: 0 },
            isWrittenOff: false,
            expiryDate: { $gte: startOfToday },
          },
        },
        {
          $group: {
            _id: null,
            totalUnits: { $sum: '$quantityRemaining' },
            costValue: { $sum: { $multiply: ['$quantityRemaining', '$purchasePrice'] } },
            retailValue: { $sum: { $multiply: ['$quantityRemaining', '$sellingPrice'] } },
          },
        },
      ]),
      InventoryBatch.find({
        ...scope,
        quantityRemaining: { $gt: 0 },
        isWrittenOff: false,
        expiryDate: { $lt: startOfToday },
      })
        .populate('medicineId', 'name strength')
        .populate('branchId', 'name code')
        .sort({ expiryDate: 1 })
        .limit(8)
        .lean(),
      InventoryBatch.find({
        ...scope,
        quantityRemaining: { $gt: 0 },
        isWrittenOff: false,
        expiryDate: { $gte: startOfToday, $lte: warningDate },
      })
        .populate('medicineId', 'name strength')
        .populate('branchId', 'name code')
        .sort({ expiryDate: 1 })
        .limit(8)
        .lean(),
      Medicine.find({ tenantId: req.tenantId, isActive: true })
        .select('name genericName strength reorderLevel sellingPrice')
        .lean(),
      InventoryBatch.aggregate([
        {
          $match: {
            ...scope,
            quantityRemaining: { $gt: 0 },
            isWrittenOff: false,
            expiryDate: { $gte: startOfToday },
          },
        },
        { $group: { _id: '$medicineId', qty: { $sum: '$quantityRemaining' } } },
      ]),
    ]);

    const stockMap = new Map(validStockAgg.map((s) => [s._id.toString(), s.qty]));
    const lowStockAlerts = [];
    let outOfStockCount = 0;

    for (const m of allMedicines) {
      const qty = stockMap.get(m._id.toString()) || 0;
      if (qty <= 0) {
        outOfStockCount += 1;
        lowStockAlerts.push({ ...m, availableStock: 0, severity: 'OUT_OF_STOCK' });
      } else if (qty <= m.reorderLevel) {
        lowStockAlerts.push({ ...m, availableStock: qty, severity: 'LOW_STOCK' });
      }
    }

    const salesMap = new Map(dailySalesAgg.map((d) => [d._id, d]));
    const expMap = new Map(dailyExpensesAgg.map((d) => [d._id, d.expense]));
    const chartSeries = [];
    for (let i = 13; i >= 0; i--) {
      const dt = new Date(now.getTime() - i * 86400000);
      const iso = dt.toISOString().slice(0, 10);
      const s = salesMap.get(iso);
      const e = expMap.get(iso) || 0;
      chartSeries.push({
        date: iso.slice(5),
        revenue: roundMoney(s?.revenue || 0),
        profit: roundMoney((s?.profit || 0) - e),
        expense: roundMoney(e),
        orders: s?.orders || 0,
      });
    }

    const periodRevenue = roundMoney(periodSalesAgg[0]?.revenue || 0);
    const periodGrossProfit = roundMoney(periodSalesAgg[0]?.grossProfit || 0);
    const periodExpenses = roundMoney(periodExpensesAgg[0]?.total || 0);
    const periodReturns = roundMoney(periodReturnsAgg[0]?.total || 0);
    const periodNetProfit = roundMoney(periodGrossProfit - periodReturns - periodExpenses);

    sendSuccess(res, {
      kpis: {
        todaySalesCount: todaySalesAgg[0]?.salesCount || 0,
        todayRevenue: roundMoney(todaySalesAgg[0]?.revenue || 0),
        periodSalesCount: periodSalesAgg[0]?.salesCount || 0,
        periodRevenue,
        periodGrossProfit,
        periodExpenses,
        periodNetProfit,
        totalMedicines: allMedicines.length,
        totalStockUnits: batchValuationAgg[0]?.totalUnits || 0,
        stockCostValue: roundMoney(batchValuationAgg[0]?.costValue || 0),
        stockRetailValue: roundMoney(batchValuationAgg[0]?.retailValue || 0),
        lowStockCount: lowStockAlerts.length,
        outOfStockCount,
        expiredCount: expiredBatches.length,
        expiringSoonCount: expiringSoonBatches.length,
      },
      chartSeries,
      paymentBreakdown: paymentBreakdown.map((p) => ({
        method: p._id,
        amount: roundMoney(p.amount),
      })),
      topMedicines: topMedicines.map((m) => ({
        medicineId: m._id,
        name: m.name,
        quantity: m.quantity,
        revenue: roundMoney(m.revenue),
        profit: roundMoney(m.profit),
      })),
      lowStockAlerts: lowStockAlerts.slice(0, 8),
      expiredBatches,
      expiringSoonBatches,
      recentSales,
    });
  })
);

// 2. Sales Analytics Report (Daily / Weekly / Monthly)
router.get(
  '/sales',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const { from, to } = resolveDateRange(req.query as Record<string, unknown>, 30);
    const groupBy = String(req.query.groupBy || 'daily');
    const format = groupBy === 'monthly' ? '%Y-%m' : groupBy === 'weekly' ? '%G-W%V' : '%Y-%m-%d';

    const match: Record<string, unknown> = {
      tenantId: req.tenantId,
      soldAt: { $gte: from, $lte: to },
    };
    if (branchId) match.branchId = branchId;

    const [series, totals, byPayment] = await Promise.all([
      Sale.aggregate([
        { $match: match },
        {
          $group: {
            _id: { $dateToString: { format, date: '$soldAt' } },
            invoices: { $sum: 1 },
            subtotal: { $sum: '$subtotal' },
            discounts: {
              $sum: { $add: ['$itemDiscountTotal', '$cartDiscountAmount', '$loyaltyDiscountAmount'] },
            },
            vat: { $sum: '$vatAmount' },
            revenue: { $sum: '$grandTotal' },
            cogs: { $sum: '$totalCost' },
            grossProfit: { $sum: '$grossProfit' },
            due: { $sum: '$dueAmount' },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Sale.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            invoices: { $sum: 1 },
            revenue: { $sum: '$grandTotal' },
            cogs: { $sum: '$totalCost' },
            grossProfit: { $sum: '$grossProfit' },
            vat: { $sum: '$vatAmount' },
            due: { $sum: '$dueAmount' },
          },
        },
      ]),
      Sale.aggregate([
        { $match: match },
        { $unwind: '$payments' },
        { $group: { _id: '$payments.method', amount: { $sum: '$payments.amount' }, count: { $sum: 1 } } },
      ]),
    ]);

    sendSuccess(res, {
      from,
      to,
      groupBy,
      summary: {
        invoices: totals[0]?.invoices || 0,
        revenue: roundMoney(totals[0]?.revenue || 0),
        cogs: roundMoney(totals[0]?.cogs || 0),
        grossProfit: roundMoney(totals[0]?.grossProfit || 0),
        vat: roundMoney(totals[0]?.vat || 0),
        due: roundMoney(totals[0]?.due || 0),
      },
      series: series.map((s) => ({
        period: s._id,
        invoices: s.invoices,
        revenue: roundMoney(s.revenue),
        discounts: roundMoney(s.discounts),
        vat: roundMoney(s.vat),
        cogs: roundMoney(s.cogs),
        grossProfit: roundMoney(s.grossProfit),
        due: roundMoney(s.due),
      })),
      byPayment: byPayment.map((p) => ({
        method: p._id,
        amount: roundMoney(p.amount),
        count: p.count,
      })),
    });
  })
);

// 3. Profit & Loss Report
router.get(
  '/profit-loss',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const { from, to } = resolveDateRange(req.query as Record<string, unknown>, 30);

    const base: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) base.branchId = branchId;

    const [salesAgg, returnsAgg, expenseByCat] = await Promise.all([
      Sale.aggregate([
        { $match: { ...base, soldAt: { $gte: from, $lte: to } } },
        {
          $group: {
            _id: null,
            grossSales: { $sum: '$subtotal' },
            discounts: {
              $sum: { $add: ['$itemDiscountTotal', '$cartDiscountAmount', '$loyaltyDiscountAmount'] },
            },
            vatCollected: { $sum: '$vatAmount' },
            netSalesRevenue: { $sum: '$grandTotal' },
            cogs: { $sum: '$totalCost' },
          },
        },
      ]),
      SaleReturn.aggregate([
        { $match: { ...base, createdAt: { $gte: from, $lte: to } } },
        { $group: { _id: null, total: { $sum: '$refundAmount' } } },
      ]),
      Expense.aggregate([
        { $match: { ...base, expenseDate: { $gte: from, $lte: to } } },
        { $group: { _id: '$categoryName', amount: { $sum: '$amount' } } },
        { $sort: { amount: -1 } },
      ]),
    ]);

    const netSalesRevenue = roundMoney(salesAgg[0]?.netSalesRevenue || 0);
    const vatCollected = roundMoney(salesAgg[0]?.vatCollected || 0);
    const returns = roundMoney(returnsAgg[0]?.total || 0);
    const revenueExclVat = roundMoney(netSalesRevenue - vatCollected - returns);
    const cogs = roundMoney(salesAgg[0]?.cogs || 0);
    const grossProfit = roundMoney(revenueExclVat - cogs);
    const operatingExpenses = roundMoney(
      expenseByCat.reduce((sum, e) => sum + e.amount, 0)
    );
    const netProfit = roundMoney(grossProfit - operatingExpenses);
    const grossMarginPct = revenueExclVat > 0 ? roundMoney((grossProfit / revenueExclVat) * 100) : 0;
    const netMarginPct = revenueExclVat > 0 ? roundMoney((netProfit / revenueExclVat) * 100) : 0;

    sendSuccess(res, {
      from,
      to,
      grossSales: roundMoney(salesAgg[0]?.grossSales || 0),
      discounts: roundMoney(salesAgg[0]?.discounts || 0),
      returns,
      vatCollected,
      revenueExclVat,
      cogs,
      grossProfit,
      grossMarginPct,
      operatingExpenses,
      expenseBreakdown: expenseByCat.map((e) => ({
        category: e._id,
        amount: roundMoney(e.amount),
      })),
      netProfit,
      netMarginPct,
    });
  })
);

// 4. Inventory Valuation & Best-Sellers & Expiry & Purchases & Customers/Suppliers & Branch Performance
router.get(
  '/inventory-valuation',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const match: Record<string, unknown> = {
      tenantId: req.tenantId,
      quantityRemaining: { $gt: 0 },
      isWrittenOff: false,
      expiryDate: { $gte: startOfToday },
    };
    if (branchId) match.branchId = branchId;

    const rows = await InventoryBatch.aggregate([
      { $match: match },
      {
        $lookup: {
          from: 'medicines',
          localField: 'medicineId',
          foreignField: '_id',
          as: 'med',
        },
      },
      { $unwind: '$med' },
      {
        $group: {
          _id: '$med.category',
          skuCount: { $addToSet: '$medicineId' },
          units: { $sum: '$quantityRemaining' },
          costValue: { $sum: { $multiply: ['$quantityRemaining', '$purchasePrice'] } },
          retailValue: { $sum: { $multiply: ['$quantityRemaining', '$sellingPrice'] } },
        },
      },
      { $sort: { costValue: -1 } },
    ]);

    const categories = rows.map((r) => ({
      category: r._id,
      skuCount: r.skuCount.length,
      units: r.units,
      costValue: roundMoney(r.costValue),
      retailValue: roundMoney(r.retailValue),
      potentialProfit: roundMoney(r.retailValue - r.costValue),
    }));

    const totals = categories.reduce(
      (acc, c) => ({
        units: acc.units + c.units,
        costValue: roundMoney(acc.costValue + c.costValue),
        retailValue: roundMoney(acc.retailValue + c.retailValue),
        potentialProfit: roundMoney(acc.potentialProfit + c.potentialProfit),
      }),
      { units: 0, costValue: 0, retailValue: 0, potentialProfit: 0 }
    );

    sendSuccess(res, { totals, categories });
  })
);

router.get(
  '/best-sellers',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const { from, to } = resolveDateRange(req.query as Record<string, unknown>, 30);
    const match: Record<string, unknown> = {
      tenantId: req.tenantId,
      soldAt: { $gte: from, $lte: to },
    };
    if (branchId) match.branchId = branchId;

    const items = await Sale.aggregate([
      { $match: match },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.medicineId',
          medicineName: { $first: '$items.medicineName' },
          genericName: { $first: '$items.genericName' },
          quantitySold: { $sum: '$items.quantity' },
          revenue: { $sum: '$items.lineTotal' },
          cost: { $sum: '$items.totalCost' },
        },
      },
      { $sort: { quantitySold: -1 } },
      { $limit: 30 },
    ]);

    sendSuccess(
      res,
      items.map((i) => ({
        medicineId: i._id,
        medicineName: i.medicineName,
        genericName: i.genericName,
        quantitySold: i.quantitySold,
        revenue: roundMoney(i.revenue),
        cost: roundMoney(i.cost),
        profit: roundMoney(i.revenue - i.cost),
      }))
    );
  })
);

router.get(
  '/expiry',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const in90 = new Date(now.getTime() + 90 * 86400000);

    const scope: Record<string, unknown> = {
      tenantId: req.tenantId,
      quantityRemaining: { $gt: 0 },
      isWrittenOff: false,
      expiryDate: { $lte: in90 },
    };
    if (branchId) scope.branchId = branchId;

    const batches = await InventoryBatch.find(scope)
      .populate('medicineId', 'name genericName strength barcode')
      .populate('branchId', 'name code')
      .sort({ expiryDate: 1 })
      .lean();

    const mapped = batches.map((b) => {
      const daysLeft = Math.ceil((new Date(b.expiryDate).getTime() - now.getTime()) / 86400000);
      const bucket =
        daysLeft < 0 ? 'EXPIRED' : daysLeft <= 30 ? '0_30_DAYS' : daysLeft <= 60 ? '31_60_DAYS' : '61_90_DAYS';
      return {
        ...b,
        daysLeft,
        bucket,
        costLoss: roundMoney(b.quantityRemaining * b.purchasePrice),
      };
    });

    sendSuccess(res, {
      expiredValue: roundMoney(
        mapped.filter((m) => m.bucket === 'EXPIRED').reduce((s, m) => s + m.costLoss, 0)
      ),
      expiring90Value: roundMoney(
        mapped.filter((m) => m.bucket !== 'EXPIRED').reduce((s, m) => s + m.costLoss, 0)
      ),
      batches: mapped,
    });
  })
);

router.get(
  '/purchases',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const { from, to } = resolveDateRange(req.query as Record<string, unknown>, 30);
    const match: Record<string, unknown> = {
      tenantId: req.tenantId,
      receivedDate: { $gte: from, $lte: to },
    };
    if (branchId) match.branchId = branchId;

    const [totals, bySupplier] = await Promise.all([
      PurchaseInvoice.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            invoices: { $sum: 1 },
            totalAmount: { $sum: '$totalAmount' },
            paidAmount: { $sum: '$paidAmount' },
            dueAmount: { $sum: '$dueAmount' },
          },
        },
      ]),
      PurchaseInvoice.aggregate([
        { $match: match },
        {
          $group: {
            _id: '$supplierId',
            invoices: { $sum: 1 },
            totalAmount: { $sum: '$totalAmount' },
            paidAmount: { $sum: '$paidAmount' },
            dueAmount: { $sum: '$dueAmount' },
          },
        },
        {
          $lookup: {
            from: 'suppliers',
            localField: '_id',
            foreignField: '_id',
            as: 'supplier',
          },
        },
        { $unwind: '$supplier' },
        { $sort: { totalAmount: -1 } },
      ]),
    ]);

    sendSuccess(res, {
      summary: {
        invoices: totals[0]?.invoices || 0,
        totalAmount: roundMoney(totals[0]?.totalAmount || 0),
        paidAmount: roundMoney(totals[0]?.paidAmount || 0),
        dueAmount: roundMoney(totals[0]?.dueAmount || 0),
      },
      bySupplier: bySupplier.map((s) => ({
        supplierId: s._id,
        supplierName: s.supplier.name,
        invoices: s.invoices,
        totalAmount: roundMoney(s.totalAmount),
        paidAmount: roundMoney(s.paidAmount),
        dueAmount: roundMoney(s.dueAmount),
      })),
    });
  })
);

router.get(
  '/parties',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const [topCustomers, dueCustomers, suppliers] = await Promise.all([
      Customer.find({ tenantId: req.tenantId }).sort({ totalSpent: -1 }).limit(15).lean(),
      Customer.find({ tenantId: req.tenantId, dueBalance: { $gt: 0 } })
        .sort({ dueBalance: -1 })
        .limit(20)
        .lean(),
      Supplier.find({ tenantId: req.tenantId }).sort({ outstandingBalance: -1 }).limit(20).lean(),
    ]);
    sendSuccess(res, { topCustomers, dueCustomers, suppliers });
  })
);

router.get(
  '/branches',
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const { from, to } = resolveDateRange(req.query as Record<string, unknown>, 30);
    const branches = await Branch.find({ tenantId: req.tenantId }).lean();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [salesByBranch, expensesByBranch, stockByBranch] = await Promise.all([
      Sale.aggregate([
        { $match: { tenantId: req.tenantId, soldAt: { $gte: from, $lte: to } } },
        {
          $group: {
            _id: '$branchId',
            invoices: { $sum: 1 },
            revenue: { $sum: '$grandTotal' },
            grossProfit: { $sum: '$grossProfit' },
          },
        },
      ]),
      Expense.aggregate([
        { $match: { tenantId: req.tenantId, expenseDate: { $gte: from, $lte: to } } },
        { $group: { _id: '$branchId', expenses: { $sum: '$amount' } } },
      ]),
      InventoryBatch.aggregate([
        {
          $match: {
            tenantId: req.tenantId,
            quantityRemaining: { $gt: 0 },
            isWrittenOff: false,
            expiryDate: { $gte: startOfToday },
          },
        },
        {
          $group: {
            _id: '$branchId',
            units: { $sum: '$quantityRemaining' },
            stockValue: { $sum: { $multiply: ['$quantityRemaining', '$purchasePrice'] } },
          },
        },
      ]),
    ]);

    const sMap = new Map(salesByBranch.map((s) => [s._id.toString(), s]));
    const eMap = new Map(expensesByBranch.map((e) => [e._id.toString(), e.expenses]));
    const stMap = new Map(stockByBranch.map((st) => [st._id.toString(), st]));

    const report = branches.map((b) => {
      const id = b._id.toString();
      const s = sMap.get(id);
      const exp = roundMoney(eMap.get(id) || 0);
      const st = stMap.get(id);
      const grossProfit = roundMoney(s?.grossProfit || 0);
      return {
        branchId: id,
        name: b.name,
        code: b.code,
        isMain: b.isMain,
        invoices: s?.invoices || 0,
        revenue: roundMoney(s?.revenue || 0),
        grossProfit,
        expenses: exp,
        netProfit: roundMoney(grossProfit - exp),
        stockUnits: st?.units || 0,
        stockValue: roundMoney(st?.stockValue || 0),
      };
    });

    sendSuccess(res, report);
  })
);

export default router;
