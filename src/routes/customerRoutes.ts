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
import { Customer, CustomerPayment, Prescription } from '../models/Customer';
import { CashRegisterSession } from '../models/Finance';
import { Sale } from '../models/Sale';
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

// --- Customers ---
router.get(
  '/',
  requirePermission(PERMISSIONS.CUSTOMERS_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip, sort } = parsePagination(req.query as Record<string, unknown>);
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (req.query.hasDue === 'true') {
      filter.dueBalance = { $gt: 0 };
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [{ name: rx }, { phone: rx }, { email: rx }];
    }

    const [customers, total] = await Promise.all([
      Customer.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Customer.countDocuments(filter),
    ]);
    sendSuccess(res, customers, 200, buildPaginationMeta(total, page, limit));
  })
);

const customerCreateSchema = z.object({
  name: z.string().min(2).max(120),
  phone: z.string().min(5).max(30),
  email: z.string().email().optional().or(z.literal('')),
  address: z.string().max(300).optional().default(''),
  dateOfBirth: z.string().optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional(),
  allergies: z.string().max(400).optional().default(''),
  notes: z.string().max(400).optional().default(''),
});

router.post(
  '/',
  requirePermission(PERMISSIONS.CUSTOMERS_MANAGE),
  validateBody(customerCreateSchema),
  asyncHandler(async (req, res) => {
    const customer = await Customer.create({
      ...req.body,
      tenantId: req.tenantId,
      dateOfBirth: req.body.dateOfBirth ? new Date(req.body.dateOfBirth) : undefined,
    });
    await recordAuditLog({
      req,
      module: 'CUSTOMER',
      action: 'CREATE',
      entityType: 'Customer',
      entityId: customer._id as Types.ObjectId,
      summary: `Registered customer "${customer.name}" (${customer.phone})`,
    });
    sendSuccess(res, customer, 201, undefined, 'Customer added');
  })
);

// --- Prescriptions (mounted before /:id so /prescriptions doesn't match :id) ---
router.get(
  '/prescriptions/list',
  requirePermission(PERMISSIONS.PRESCRIPTIONS_VIEW),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;
    if (typeof req.query.status === 'string' && req.query.status !== 'ALL') {
      filter.status = req.query.status;
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      filter.$or = [
        { prescriptionNumber: rx },
        { patientName: rx },
        { patientPhone: rx },
        { doctorName: rx },
        { hospitalName: rx },
      ];
    }

    const [prescriptions, total] = await Promise.all([
      Prescription.find(filter)
        .populate('customerId', 'name phone')
        .populate('branchId', 'name code')
        .populate('items.medicineId', 'name genericName strength barcode sellingPrice')
        .sort({ prescribedDate: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Prescription.countDocuments(filter),
    ]);
    sendSuccess(res, prescriptions, 200, buildPaginationMeta(total, page, limit));
  })
);

const prescriptionSchema = z.object({
  branchId: z.string().optional(),
  customerId: z.string().optional(),
  patientName: z.string().min(2).max(120),
  patientPhone: z.string().max(30).optional().default(''),
  patientAge: z.coerce.number().int().min(0).max(150).optional(),
  doctorName: z.string().min(2).max(120),
  doctorRegistration: z.string().max(60).optional().default(''),
  doctorSpecialty: z.string().max(100).optional().default(''),
  hospitalName: z.string().max(160).optional().default(''),
  diagnosis: z.string().max(400).optional().default(''),
  attachmentDataUrl: z.string().max(3000000).optional().default(''),
  attachmentName: z.string().max(160).optional().default(''),
  notes: z.string().max(500).optional().default(''),
  prescribedDate: z.string().optional(),
  items: z
    .array(
      z.object({
        medicineId: z.string().optional(),
        medicineName: z.string().min(1).max(160),
        dosageInstruction: z.string().max(160).default('1+0+1 after meal'),
        durationDays: z.coerce.number().int().min(1).optional(),
        quantity: z.coerce.number().int().min(1).default(1),
      })
    )
    .min(1),
});

router.post(
  '/prescriptions',
  requirePermission(PERMISSIONS.PRESCRIPTIONS_MANAGE),
  validateBody(prescriptionSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });

    // Validate safe attachment data URL if provided (PNG, JPEG, WEBP, PDF only)
    if (req.body.attachmentDataUrl) {
      const allowedPrefix = /^data:(image\/(png|jpeg|jpg|webp)|application\/pdf);base64,/i;
      if (!allowedPrefix.test(req.body.attachmentDataUrl)) {
        throw ApiError.badRequest(
          'Prescription attachment must be a valid PNG, JPEG, WEBP, or PDF file'
        );
      }
    }

    const prescriptionNumber = await nextSequenceNumber(req.tenantId!, 'RX', 5);
    const rx = await Prescription.create({
      tenantId: req.tenantId,
      branchId: branchId!,
      prescriptionNumber,
      customerId:
        req.body.customerId && Types.ObjectId.isValid(req.body.customerId)
          ? new Types.ObjectId(req.body.customerId)
          : undefined,
      patientName: req.body.patientName,
      patientPhone: req.body.patientPhone,
      patientAge: req.body.patientAge,
      doctorName: req.body.doctorName,
      doctorRegistration: req.body.doctorRegistration,
      doctorSpecialty: req.body.doctorSpecialty,
      hospitalName: req.body.hospitalName,
      diagnosis: req.body.diagnosis,
      items: req.body.items.map(
        (i: {
          medicineId?: string;
          medicineName: string;
          dosageInstruction: string;
          durationDays?: number;
          quantity: number;
        }) => ({
          ...i,
          medicineId:
            i.medicineId && Types.ObjectId.isValid(i.medicineId)
              ? new Types.ObjectId(i.medicineId)
              : undefined,
        })
      ),
      attachmentDataUrl: req.body.attachmentDataUrl,
      attachmentName: req.body.attachmentName,
      notes: req.body.notes,
      prescribedDate: req.body.prescribedDate ? new Date(req.body.prescribedDate) : new Date(),
      status: 'PENDING',
      createdBy: req.auth!.userId,
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'PRESCRIPTION',
      action: 'CREATE',
      entityType: 'Prescription',
      entityId: rx._id as Types.ObjectId,
      summary: `Recorded prescription ${rx.prescriptionNumber} for ${rx.patientName} (Dr. ${rx.doctorName})`,
    });

    sendSuccess(res, rx, 201, undefined, 'Prescription recorded');
  })
);

router.patch(
  '/prescriptions/:rxId',
  requirePermission(PERMISSIONS.PRESCRIPTIONS_MANAGE),
  asyncHandler(async (req, res) => {
    const { tenantId: _s, _id: _i, ...updates } = req.body || {};
    const rx = await Prescription.findOneAndUpdate(
      { _id: req.params.rxId, tenantId: req.tenantId },
      { $set: updates },
      { new: true }
    );
    if (!rx) throw ApiError.notFound('Prescription not found');
    sendSuccess(res, rx, 200, undefined, 'Prescription updated');
  })
);

// --- Individual Customer Details, Payments, Loyalty ---
router.get(
  '/:id',
  requirePermission(PERMISSIONS.CUSTOMERS_VIEW),
  asyncHandler(async (req, res) => {
    const customer = await Customer.findOne({ _id: req.params.id, tenantId: req.tenantId }).lean();
    if (!customer) throw ApiError.notFound('Customer not found');

    const [sales, payments, prescriptions] = await Promise.all([
      Sale.find({ tenantId: req.tenantId, customerId: customer._id })
        .sort({ soldAt: -1 })
        .limit(30)
        .lean(),
      CustomerPayment.find({ tenantId: req.tenantId, customerId: customer._id })
        .sort({ paidAt: -1 })
        .limit(30)
        .lean(),
      Prescription.find({ tenantId: req.tenantId, customerId: customer._id })
        .sort({ prescribedDate: -1 })
        .limit(20)
        .lean(),
    ]);

    sendSuccess(res, { customer, sales, payments, prescriptions });
  })
);

router.patch(
  '/:id',
  requirePermission(PERMISSIONS.CUSTOMERS_MANAGE),
  asyncHandler(async (req, res) => {
    const { tenantId: _s, dueBalance: _d, loyaltyPoints: _l, totalSpent: _t, ...updates } =
      req.body || {};
    const customer = await Customer.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenantId },
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!customer) throw ApiError.notFound('Customer not found');
    sendSuccess(res, customer, 200, undefined, 'Customer updated');
  })
);

const collectDueSchema = z.object({
  branchId: z.string().optional(),
  saleId: z.string().optional(),
  idempotencyKey: z.string().max(120).optional(),
  amount: z.coerce.number().positive(),
  method: z.enum(['CASH', 'CARD', 'BKASH', 'NAGAD', 'BANK']).default('CASH'),
  reference: z.string().max(120).optional().default(''),
  notes: z.string().max(300).optional().default(''),
});

router.post(
  '/:id/payments',
  requirePermission(PERMISSIONS.CUSTOMERS_COLLECT_DUE),
  validateBody(collectDueSchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });

    if (req.body.idempotencyKey) {
      const dup = await CustomerPayment.findOne({
        tenantId: req.tenantId,
        idempotencyKey: req.body.idempotencyKey,
      }).lean();
      if (dup) return sendSuccess(res, dup, 200, undefined, 'Due payment already recorded');
    }

    const customer = await Customer.findOne({ _id: req.params.id, tenantId: req.tenantId });
    if (!customer) throw ApiError.notFound('Customer not found');

    const amount = roundMoney(req.body.amount);
    if (amount > roundMoney(customer.dueBalance + 0.01)) {
      throw ApiError.badRequest(
        `Payment amount (৳${amount}) exceeds customer's due balance (৳${customer.dueBalance})`
      );
    }

    const payment = await runInTransaction(async (session) => {
      const paymentNumber = await nextSequenceNumber(req.tenantId!, 'CPAY', 5, session);

      const [created] = await CustomerPayment.create(
        [
          {
            tenantId: req.tenantId,
            branchId: branchId!,
            customerId: customer._id,
            saleId: req.body.saleId ? new Types.ObjectId(req.body.saleId) : undefined,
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

      customer.dueBalance = Math.max(0, roundMoney(customer.dueBalance - amount));
      await customer.save({ session: session || undefined });

      // Apply payment to specified sale or oldest due sales FIFO
      let remaining = amount;
      const dueSalesQuery: Record<string, unknown> = {
        tenantId: req.tenantId,
        customerId: customer._id,
        dueAmount: { $gt: 0 },
      };
      if (req.body.saleId && Types.ObjectId.isValid(req.body.saleId)) {
        dueSalesQuery._id = new Types.ObjectId(req.body.saleId);
      }

      const dueSales = await Sale.find(dueSalesQuery)
        .sort({ soldAt: 1 })
        .session(session || null);
      for (const sale of dueSales) {
        if (remaining <= 0) break;
        const apply = Math.min(sale.dueAmount, remaining);
        sale.paidAmount = roundMoney(sale.paidAmount + apply);
        sale.dueAmount = roundMoney(sale.dueAmount - apply);
        sale.paymentStatus = sale.dueAmount === 0 ? 'PAID' : 'PARTIAL';
        await sale.save({ session: session || undefined });
        remaining = roundMoney(remaining - apply);
      }

      if (req.body.method === 'CASH') {
        const openShift = await CashRegisterSession.findOne({
          tenantId: req.tenantId,
          branchId: branchId!,
          status: 'OPEN',
        }).session(session || null);
        if (openShift) {
          openShift.cashDueCollections = roundMoney(openShift.cashDueCollections + amount);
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

      return created;
    });

    await recordAuditLog({
      req,
      branchId: branchId!,
      module: 'CUSTOMER',
      action: 'DUE_COLLECTED',
      entityType: 'CustomerPayment',
      entityId: payment._id as Types.ObjectId,
      summary: `Collected ৳${amount} due from "${customer.name}" via ${payment.method}`,
    });

    sendSuccess(res, { payment, dueBalance: customer.dueBalance }, 201, undefined, 'Due payment collected');
  })
);

const adjustLoyaltySchema = z.object({
  pointsDelta: z.coerce.number().int(),
  reason: z.string().min(2).max(200),
});

router.post(
  '/:id/loyalty',
  requirePermission(PERMISSIONS.CUSTOMERS_MANAGE),
  validateBody(adjustLoyaltySchema),
  asyncHandler(async (req, res) => {
    const customer = await Customer.findOne({ _id: req.params.id, tenantId: req.tenantId });
    if (!customer) throw ApiError.notFound('Customer not found');

    const nextPoints = Math.max(0, customer.loyaltyPoints + req.body.pointsDelta);
    customer.loyaltyPoints = nextPoints;
    await customer.save();

    await recordAuditLog({
      req,
      module: 'CUSTOMER',
      action: 'LOYALTY_ADJUST',
      entityType: 'Customer',
      entityId: customer._id as Types.ObjectId,
      summary: `Adjusted loyalty points for "${customer.name}" by ${req.body.pointsDelta}: ${req.body.reason}`,
    });

    sendSuccess(res, customer, 200, undefined, 'Loyalty points updated');
  })
);

export default router;
