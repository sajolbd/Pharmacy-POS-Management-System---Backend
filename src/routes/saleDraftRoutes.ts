import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '../config/permissions';
import { requirePermission, resolveBranchId } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { Customer } from '../models/Customer';
import { Medicine } from '../models/Medicine';
import { SaleDraft } from '../models/SaleDraft';
import { nextSequenceNumber } from '../services/sequenceService';
import { ApiError } from '../utils/ApiError';
import { asyncHandler, roundMoney, sendSuccess } from '../utils/http';

const router = Router();

const draftBodySchema = z.object({
  branchId: z.string().optional(),
  label: z.string().max(120).optional().default(''),
  customerId: z.string().optional(),
  prescriptionId: z.string().optional(),
  cartDiscountPercent: z.coerce.number().min(0).max(100).default(0),
  loyaltyPointsRedeemed: z.coerce.number().int().min(0).default(0),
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
});

async function buildNormalizedDraftData(
  tenantId: Types.ObjectId,
  redeemValue: number,
  body: z.infer<typeof draftBodySchema>
) {
  const medIds = body.items
    .map((i) => i.medicineId)
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));

  if (medIds.length !== body.items.length) {
    throw ApiError.badRequest('One or more medicine IDs are invalid');
  }

  const meds = await Medicine.find({ _id: { $in: medIds }, tenantId, isActive: true })
    .select('_id name genericName barcode sellingPrice')
    .lean();
  const medMap = new Map(meds.map((m) => [m._id.toString(), m]));

  let customerName = 'Walk-in Customer';
  let customerObjId: Types.ObjectId | undefined;
  if (body.customerId && Types.ObjectId.isValid(body.customerId)) {
    const cust = await Customer.findOne({ _id: body.customerId, tenantId })
      .select('_id name')
      .lean();
    if (!cust) throw ApiError.notFound('Customer not found');
    customerObjId = cust._id as Types.ObjectId;
    customerName = cust.name;
  }

  const normalizedItems = body.items.map((item) => {
    const med = medMap.get(item.medicineId);
    if (!med) throw ApiError.notFound(`Medicine ${item.medicineId} not found`);
    const unitPrice = item.unitPrice !== undefined ? item.unitPrice : med.sellingPrice;
    return {
      medicineId: med._id as Types.ObjectId,
      medicineName: med.name,
      genericName: med.genericName || '',
      barcode: med.barcode || '',
      quantity: item.quantity,
      unitPrice,
      discountAmount: item.discountAmount || 0,
    };
  });

  const subtotal = roundMoney(
    normalizedItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0)
  );
  const itemDiscount = roundMoney(
    normalizedItems.reduce((sum, item) => sum + item.discountAmount, 0)
  );
  const afterItem = Math.max(0, subtotal - itemDiscount);
  const cartDisc = roundMoney((afterItem * body.cartDiscountPercent) / 100);
  const afterCart = Math.max(0, afterItem - cartDisc);
  const loyaltyDisc = Math.min(afterCart, body.loyaltyPointsRedeemed * redeemValue);
  const grandTotal = roundMoney(Math.max(0, afterCart - loyaltyDisc));

  const prescriptionObjId =
    body.prescriptionId && Types.ObjectId.isValid(body.prescriptionId)
      ? new Types.ObjectId(body.prescriptionId)
      : undefined;

  return {
    label: body.label.trim() || customerName,
    customerId: customerObjId,
    customerName,
    prescriptionId: prescriptionObjId,
    items: normalizedItems,
    cartDiscountPercent: body.cartDiscountPercent,
    loyaltyPointsRedeemed: body.loyaltyPointsRedeemed,
    subtotal,
    grandTotal,
  };
}

router.get(
  '/',
  requirePermission(PERMISSIONS.POS_ACCESS),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, undefined, { required: false });
    const filter: Record<string, unknown> = { tenantId: req.tenantId };
    if (branchId) filter.branchId = branchId;

    const drafts = await SaleDraft.find(filter).sort({ updatedAt: -1 }).limit(50).lean();
    sendSuccess(res, drafts);
  })
);

router.post(
  '/',
  requirePermission(PERMISSIONS.POS_ACCESS),
  validateBody(draftBodySchema),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req, req.body.branchId, { required: true });
    const redeemValue = req.tenant?.settings?.loyaltyRedeemValue ?? 1;
    const payload = await buildNormalizedDraftData(req.tenantId!, redeemValue, req.body);
    const draftNumber = await nextSequenceNumber(req.tenantId!, 'DRF', 5);

    const draft = await SaleDraft.create({
      tenantId: req.tenantId!,
      branchId: branchId!,
      draftNumber,
      ...payload,
      cashierId: req.auth!.userId,
      cashierName: req.auth!.name,
    });

    sendSuccess(res, draft, 201, undefined, `Sale held as draft ${draftNumber}`);
  })
);

router.patch(
  '/:id',
  requirePermission(PERMISSIONS.POS_ACCESS),
  validateBody(draftBodySchema),
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) {
      throw ApiError.badRequest('Invalid draft ID');
    }
    const existing = await SaleDraft.findOne({
      _id: req.params.id,
      tenantId: req.tenantId,
    });
    if (!existing) throw ApiError.notFound('Draft sale not found');

    const redeemValue = req.tenant?.settings?.loyaltyRedeemValue ?? 1;
    const payload = await buildNormalizedDraftData(req.tenantId!, redeemValue, req.body);

    Object.assign(existing, {
      ...payload,
      cashierId: req.auth!.userId,
      cashierName: req.auth!.name,
    });
    await existing.save();

    sendSuccess(res, existing, 200, undefined, `Draft ${existing.draftNumber} updated`);
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.POS_ACCESS),
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) {
      throw ApiError.badRequest('Invalid draft ID');
    }
    const deleted = await SaleDraft.findOneAndDelete({
      _id: req.params.id,
      tenantId: req.tenantId,
    });
    if (!deleted) throw ApiError.notFound('Draft sale not found');

    sendSuccess(res, { _id: deleted._id }, 200, undefined, `Draft ${deleted.draftNumber} deleted`);
  })
);

export default router;
