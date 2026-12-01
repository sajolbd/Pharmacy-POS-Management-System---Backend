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
import { Customer, CustomerPayment } from '../models/Customer';
import { CashRegisterSession, Expense, ExpenseCategory } from '../models/Finance';
import { Supplier, SupplierPayment } from '../models/Purchase';
import { Sale, SaleReturn } from '../models/Sale';
import { recordAuditLog } from '../services/auditService';
import { ApiError } from '../utils/ApiError';
import {
  asyncHandler,
  buildPaginationMeta,
  parsePagination,
  roundMoney,
  sendSuccess,
} from '../utils/http';

const router = Router();
router.use(requireAuth, requireTenant());

// --- Expense Categories ---
router.get(
  '/categories',
  requirePermission(PERMISSIONS.EXPENSES_VIEW),
  asyncHandler(async (req, res) => {
    const categories = await ExpenseCategory.find({ tenantId: req.tenantId, isActive: true })
      .sort({ name: 1 })
      .lean();
    sendSuccess(res, categories);
  })
);

const categorySchema = z.object({
  name: z.string().min(2).max(80),
  description: z.string().max(240).optional().default(''),
});

router.post(
  '/categories',
  requirePermission(PERMISSIONS.EXPENSES_MANAGE),
  validateBody(categorySchema),
  asyncHandler(async (req, res) => {
    const category = await ExpenseCategory.create({
      ...req.body,
      tenantId: req.tenantId,
    });
    sendSuccess(res, category, 201, undefined, 'Expense category created');
  })
);

router.delete(
  '/categories/:id',
  requirePermission(PERMISSIONS.EXPENSES_MANAGE),
  asyncHandler(async (req, res) => {
    const cat = await ExpenseCategory.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenantId },
      { $set: { isActive: false } },
      { new: true }
    );
    if (!cat) throw ApiError.notFound('Expense category not found');
    sendSuccess(res, { archived: true });
  })
);

// --- Expenses CRUD ---
router.get(
  '/expenses',
  requirePermission(PERMISSIONS.EXPENSES_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;
    if (typeof req.query.categoryId === 'string' && Types.ObjectId.isValid(req.query.categoryId)) {
      filter.categoryId = new Types.ObjectId(req.query.categoryId);
    }
    if (typeof req.query.from === 'string' || typeof req.query.to === 'string') {
      const range: Record<string, Date> = {};
      if (typeof req.query.from === 'string' && req.query.from) range.$gte = new Date(req.query.from);
      if (typeof req.query.to === 'string' && req.query.to) {
        const end = new Date(req.query.to);
        end.setHours(23, 59, 59, 999);
        range.$lte = end;
      }
      if (Object.keys(range).length > 0) filter.expenseDate = range;
    }

    const [expenses, total, totalAgg] = await Promise.all([
      Expense.find(filter)
        .populate('branchId', 'name code')
        .populate('recordedBy', 'name')
        .sort({ expenseDate: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Expense.countDocuments(filter),
      Expense.aggregate([
        { $match: filter },
        { $group: { _id: null, totalAmount: { $sum: '$amount' } } },
      ]),
    ]);

    sendSuccess(res, expenses, 200, {
      ...buildPaginationMeta(total, page, limit),
      totalAmount: roundMoney(totalAgg[0]?.totalAmount || 0),
    });
  })
);

const createExpenseSchema = z.object({
  branchId: z.string().optional(),
  categoryId: z.string().min(1),
  title: z.string().min(2).max(160),
  amount: z.coerce.number().positive(),
  paymentMethod: z.enum(['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD']).default('CASH'),
  reference: z.string().max(100).optional().default(''),
  expenseDate: z.string().optional(),
  notes: z.string().max(400).optional().default(''),
});

router.post(
  '/expenses',
  requirePermission(PERMISSIONS.EXPENSES_MANAGE),
  validateBody(createExpenseSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });
    const category = await ExpenseCategory.findOne({
      _id: req.body.categoryId,
      tenantId: req.tenantId,
    }).lean();
    if (!category) throw ApiError.notFound('Expense category not found');

    const openShift =
      req.body.paymentMethod === 'CASH'
        ? await CashRegisterSession.findOne({
            tenantId: req.tenantId,
            branchId: branchId!,
            status: 'OPEN',
          })
        : null;

    const expense = await Expense.create({
      tenantId: req.tenantId,
      branchId: branchId!,
      categoryId: category._id,
      categoryName: category.name,
      title: req.body.title.trim(),
      amount: roundMoney(req.body.amount),
      paymentMethod: req.body.paymentMethod,
      reference: req.body.reference,
      expenseDate: req.body.expenseDate ? new Date(req.body.expenseDate) : new Date(),
      notes: req.body.notes,
      recordedBy: req.auth!.userId,
      cashRegisterSessionId: openShift?._id,
    });

    if (openShift) {
      openShift.cashExpenses = roundMoney(openShift.cashExpenses + expense.amount);
      openShift.expectedClosingBalance = roundMoney(
        openShift.openingBalance +
          openShift.cashSales +
          openShift.cashDueCollections +
          openShift.cashInTotal -
          openShift.cashRefunds -
          openShift.cashExpenses -
          openShift.cashOutTotal
      );
      await openShift.save();
    }

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'FINANCE',
      action: 'EXPENSE_CREATE',
      entityType: 'Expense',
      entityId: expense._id as Types.ObjectId,
      summary: `Recorded expense "${expense.title}" (${category.name}) — ৳${expense.amount}`,
    });

    sendSuccess(res, expense, 201, undefined, 'Expense recorded');
  })
);

router.delete(
  '/expenses/:id',
  requirePermission(PERMISSIONS.EXPENSES_MANAGE),
  asyncHandler(async (req, res) => {
    const deleted = await Expense.findOneAndDelete({
      _id: req.params.id,
      tenantId: req.tenantId,
    });
    if (!deleted) throw ApiError.notFound('Expense not found');
    sendSuccess(res, { deleted: true });
  })
);

// --- Cash Register Management (Opening / Movements / Closing Balance) ---
function computeExpectedBalance(s: {
  openingBalance: number;
  cashSales: number;
  cashDueCollections: number;
  cashInTotal: number;
  cashRefunds: number;
  cashExpenses: number;
  cashOutTotal: number;
}) {
  return roundMoney(
    s.openingBalance +
      s.cashSales +
      s.cashDueCollections +
      s.cashInTotal -
      s.cashRefunds -
      s.cashExpenses -
      s.cashOutTotal
  );
}

router.get(
  '/register/current',
  requirePermission(PERMISSIONS.CASH_REGISTER_USE),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: true });
    const session = await CashRegisterSession.findOne({
      tenantId: req.tenantId,
      branchId: branchId!,
      status: 'OPEN',
    })
      .populate('branchId', 'name code')
      .lean();
    sendSuccess(res, session || null);
  })
);

router.get(
  '/register/history',
  requirePermission(PERMISSIONS.CASH_REGISTER_USE),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;

    const [sessions, total] = await Promise.all([
      CashRegisterSession.find(filter)
        .populate('branchId', 'name code')
        .sort({ openedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      CashRegisterSession.countDocuments(filter),
    ]);
    sendSuccess(res, sessions, 200, buildPaginationMeta(total, page, limit));
  })
);

const openRegisterSchema = z.object({
  branchId: z.string().optional(),
  openingBalance: z.coerce.number().min(0),
});

router.post(
  '/register/open',
  requirePermission(PERMISSIONS.CASH_REGISTER_USE),
  validateBody(openRegisterSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });
    const existing = await CashRegisterSession.findOne({
      tenantId: req.tenantId,
      branchId: branchId!,
      status: 'OPEN',
    }).lean();
    if (existing) {
      throw ApiError.conflict('A cash register shift is already open for this branch');
    }

    const opening = roundMoney(req.body.openingBalance);
    const shift = await CashRegisterSession.create({
      tenantId: req.tenantId,
      branchId: branchId!,
      openedBy: req.auth!.userId,
      openedByName: req.auth!.name,
      openedAt: new Date(),
      openingBalance: opening,
      expectedClosingBalance: opening,
      status: 'OPEN',
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'CASH_REGISTER',
      action: 'OPEN',
      entityType: 'CashRegisterSession',
      entityId: shift._id as Types.ObjectId,
      summary: `Opened cash register shift with opening balance ৳${opening}`,
    });

    sendSuccess(res, shift, 201, undefined, 'Cash register opened');
  })
);

const cashMovementSchema = z.object({
  branchId: z.string().optional(),
  type: z.enum(['CASH_IN', 'CASH_OUT']),
  amount: z.coerce.number().positive(),
  reason: z.string().min(2).max(240),
});

router.post(
  '/register/movement',
  requirePermission(PERMISSIONS.CASH_REGISTER_USE),
  validateBody(cashMovementSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });
    const shift = await CashRegisterSession.findOne({
      tenantId: req.tenantId,
      branchId: branchId!,
      status: 'OPEN',
    });
    if (!shift) throw ApiError.badRequest('No open cash register shift for this branch');

    const amount = roundMoney(req.body.amount);
    shift.movements.push({
      type: req.body.type,
      amount,
      reason: req.body.reason,
      recordedBy: req.auth!.userId,
      createdAt: new Date(),
    });
    if (req.body.type === 'CASH_IN') {
      shift.cashInTotal = roundMoney(shift.cashInTotal + amount);
    } else {
      shift.cashOutTotal = roundMoney(shift.cashOutTotal + amount);
    }
    shift.expectedClosingBalance = computeExpectedBalance(shift);
    await shift.save();

    sendSuccess(res, shift, 200, undefined, 'Cash drawer movement logged');
  })
);

const closeRegisterSchema = z.object({
  branchId: z.string().optional(),
  actualClosingBalance: z.coerce.number().min(0),
  closingNotes: z.string().max(400).optional().default(''),
});

router.post(
  '/register/close',
  requirePermission(PERMISSIONS.CASH_REGISTER_USE),
  validateBody(closeRegisterSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });
    const shift = await CashRegisterSession.findOne({
      tenantId: req.tenantId,
      branchId: branchId!,
      status: 'OPEN',
    });
    if (!shift) throw ApiError.badRequest('No open cash register shift found');

    shift.expectedClosingBalance = computeExpectedBalance(shift);
    shift.actualClosingBalance = roundMoney(req.body.actualClosingBalance);
    shift.variance = roundMoney(shift.actualClosingBalance - shift.expectedClosingBalance);
    shift.closingNotes = req.body.closingNotes;
    shift.closedBy = req.auth!.userId;
    shift.closedByName = req.auth!.name;
    shift.closedAt = new Date();
    shift.status = 'CLOSED';
    await shift.save();

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'CASH_REGISTER',
      action: 'CLOSE',
      entityType: 'CashRegisterSession',
      entityId: shift._id as Types.ObjectId,
      summary: `Closed cash register shift — Expected ৳${shift.expectedClosingBalance}, Actual ৳${shift.actualClosingBalance}, Variance ৳${shift.variance}`,
    });

    sendSuccess(res, shift, 200, undefined, 'Cash register closed');
  })
);

// --- Financial Summary (Income, Expenses, Accounts Receivable, Accounts Payable, Payment Methods) ---
router.get(
  '/summary',
  requirePermission(PERMISSIONS.FINANCE_VIEW),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    const since = new Date(Date.now() - days * 86400000);

    const branchMatch: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) branchMatch.branchId = branchId;

    const [
      salesAgg,
      paymentBreakdown,
      returnsAgg,
      expenseAgg,
      expenseByCategory,
      dueCollectionsAgg,
      supplierPaymentsAgg,
      receivablesAgg,
      payablesAgg,
    ] = await Promise.all([
      Sale.aggregate([
        { $match: { ...branchMatch, soldAt: { $gte: since } } },
        {
          $group: {
            _id: null,
            revenue: { $sum: '$grandTotal' },
            paid: { $sum: '$paidAmount' },
            cogs: { $sum: '$totalCost' },
            grossProfit: { $sum: '$grossProfit' },
            count: { $sum: 1 },
          },
        },
      ]),
      Sale.aggregate([
        { $match: { ...branchMatch, soldAt: { $gte: since } } },
        { $unwind: '$payments' },
        {
          $group: {
            _id: '$payments.method',
            amount: { $sum: '$payments.amount' },
            count: { $sum: 1 },
          },
        },
      ]),
      SaleReturn.aggregate([
        { $match: { ...branchMatch, createdAt: { $gte: since } } },
        { $group: { _id: null, total: { $sum: '$refundAmount' } } },
      ]),
      Expense.aggregate([
        { $match: { ...branchMatch, expenseDate: { $gte: since } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Expense.aggregate([
        { $match: { ...branchMatch, expenseDate: { $gte: since } } },
        { $group: { _id: '$categoryName', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
        { $sort: { amount: -1 } },
      ]),
      CustomerPayment.aggregate([
        { $match: { ...branchMatch, paidAt: { $gte: since } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      SupplierPayment.aggregate([
        { $match: { ...branchMatch, paidAt: { $gte: since } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Customer.aggregate([
        { $match: { tenantId: req.tenantId, dueBalance: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: '$dueBalance' }, count: { $sum: 1 } } },
      ]),
      Supplier.aggregate([
        { $match: { tenantId: req.tenantId, outstandingBalance: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: '$outstandingBalance' }, count: { $sum: 1 } } },
      ]),
    ]);

    const revenue = roundMoney(salesAgg[0]?.revenue || 0);
    const grossProfit = roundMoney(salesAgg[0]?.grossProfit || 0);
    const refunds = roundMoney(returnsAgg[0]?.total || 0);
    const expenses = roundMoney(expenseAgg[0]?.total || 0);
    const netProfit = roundMoney(grossProfit - refunds - expenses);
    const cashInflow = roundMoney((salesAgg[0]?.paid || 0) + (dueCollectionsAgg[0]?.total || 0));
    const cashOutflow = roundMoney(expenses + refunds + (supplierPaymentsAgg[0]?.total || 0));

    sendSuccess(res, {
      periodDays: days,
      revenue,
      cogs: roundMoney(salesAgg[0]?.cogs || 0),
      grossProfit,
      refunds,
      expenses,
      netProfit,
      cashInflow,
      cashOutflow,
      netCashflow: roundMoney(cashInflow - cashOutflow),
      accountsReceivable: {
        total: roundMoney(receivablesAgg[0]?.total || 0),
        customerCount: receivablesAgg[0]?.count || 0,
      },
      accountsPayable: {
        total: roundMoney(payablesAgg[0]?.total || 0),
        supplierCount: payablesAgg[0]?.count || 0,
      },
      paymentBreakdown: paymentBreakdown.map((p) => ({
        method: p._id,
        amount: roundMoney(p.amount),
        count: p.count,
      })),
      expenseByCategory: expenseByCategory.map((e) => ({
        category: e._id,
        amount: roundMoney(e.amount),
        count: e.count,
      })),
    });
  })
);

export default router;
