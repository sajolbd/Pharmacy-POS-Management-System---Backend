import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import { SYSTEM_ROLE_KEYS } from '../config/permissions';
import { Customer, Prescription } from '../models/Customer';
import { CashRegisterSession, Expense, ExpenseCategory } from '../models/Finance';
import { Branch, Role, User } from '../models/Identity';
import { InventoryBatch, StockMovement } from '../models/Inventory';
import { Medicine } from '../models/Medicine';
import { Announcement, AuditLog, PlatformSetting, SequenceCounter } from '../models/Platform';
import { PurchaseInvoice, PurchaseOrder, Supplier } from '../models/Purchase';
import { Sale } from '../models/Sale';
import { PromoCode, Subscription, SubscriptionPayment } from '../models/Subscription';
import { SubscriptionPlan } from '../models/SubscriptionPlan';
import { Tenant } from '../models/Tenant';
import {
  provisionDefaultExpenseCategories,
  provisionTenantSystemRoles,
} from '../services/authService';
import { changeTenantSubscription, ensureDefaultPlans } from '../services/subscriptionService';

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 86400000);
}

export async function seedPlatformData(options: { reset?: boolean } = {}) {
  if (options.reset) {
    await Promise.all([
      User.deleteMany({}),
      Tenant.deleteMany({}),
      Branch.deleteMany({}),
      Role.deleteMany({}),
      Subscription.deleteMany({}),
      SubscriptionPayment.deleteMany({}),
      PromoCode.deleteMany({}),
      Announcement.deleteMany({}),
      Medicine.deleteMany({}),
      InventoryBatch.deleteMany({}),
      StockMovement.deleteMany({}),
      Supplier.deleteMany({}),
      PurchaseOrder.deleteMany({}),
      PurchaseInvoice.deleteMany({}),
      Customer.deleteMany({}),
      Prescription.deleteMany({}),
      Sale.deleteMany({}),
      ExpenseCategory.deleteMany({}),
      Expense.deleteMany({}),
      CashRegisterSession.deleteMany({}),
      AuditLog.deleteMany({}),
      SequenceCounter.deleteMany({}),
    ]);
  }

  await ensureDefaultPlans();

  // Platform settings (keep requireAdminApproval=false in test/demo seed baseline; live default is true)
  await PlatformSetting.findOneAndUpdate(
    { key: 'default' },
    {
      $setOnInsert: {
        key: 'default',
        'subscriptionConfig.requireAdminApproval': false,
      },
    },
    { upsert: true, new: true }
  );

  // Skip if already seeded
  const existingAdmin = await User.findOne({ email: 'superadmin@pharmacookies.com' }).lean();
  if (existingAdmin && !options.reset) {
    return;
  }

  // 1. Super Admin
  const adminHash = await bcrypt.hash('Admin@123', 10);
  const superAdmin = await User.create({
    tenantId: null,
    name: 'Platform Super Admin',
    email: 'superadmin@pharmacookies.com',
    phone: '+880 1700-000001',
    passwordHash: adminHash,
    isSuperAdmin: true,
    roleKey: SYSTEM_ROLE_KEYS.SUPER_ADMIN,
    allowedBranchIds: [],
    isActive: true,
  });

  // 2. Promo Codes
  await PromoCode.insertMany([
    {
      code: 'LAUNCH20',
      description: '20% off first subscription billing cycle',
      discountType: 'PERCENT',
      discountValue: 20,
      applicablePlans: ['BASIC', 'PROFESSIONAL', 'ENTERPRISE'],
      maxUses: 500,
      usedCount: 12,
      expiresAt: daysFromNow(180),
      isActive: true,
    },
    {
      code: 'PHARMA500',
      description: 'Flat ৳500 discount on Professional or Enterprise',
      discountType: 'FIXED',
      discountValue: 500,
      applicablePlans: ['PROFESSIONAL', 'ENTERPRISE'],
      maxUses: 200,
      usedCount: 5,
      expiresAt: daysFromNow(120),
      isActive: true,
    },
  ]);

  // 3. Platform Announcements
  await Announcement.insertMany([
    {
      title: 'Instant bKash, Nagad & SSLCommerz Renewals Live',
      message:
        'Save up to 17% by switching to annual billing. Use promo code LAUNCH20 for an extra 20% off.',
      type: 'PROMO',
      targetPlans: [],
      isActive: true,
      createdBy: superAdmin._id,
    },
    {
      title: 'Automated FEFO Expiry Protection Active',
      message:
        'POS automatically selects your earliest valid batch and blocks expired stock across all branches.',
      type: 'INFO',
      targetPlans: [],
      isActive: true,
      createdBy: superAdmin._id,
    },
  ]);

  const staffHash = await bcrypt.hash('Password@123', 10);

  // ==========================================================
  // TENANT 1: GreenLife Pharmacy Ltd. (Primary Demo Tenant)
  // ==========================================================
  const t1 = await Tenant.create({
    tenantCode: 'PHM-1001',
    name: 'GreenLife Pharmacy Ltd.',
    slug: 'greenlife-pharmacy',
    customSubdomain: 'greenlife',
    status: 'ACTIVE',
    onboardingCompleted: true,
    onboardingStep: 4,
    activePlanCode: 'PROFESSIONAL',
    approvedAt: daysFromNow(-60),
    approvedBy: superAdmin._id,
    profile: {
      legalName: 'GreenLife Pharmacy & Healthcare Ltd.',
      tagline: '24/7 Authentic Medicines & Clinical Care',
      email: 'owner@greenlife.com',
      phone: '+880 1711-223344',
      address: 'House 42, Road 9/A, Dhanmondi, Dhaka 1209',
      city: 'Dhaka',
      tradeLicense: 'TRAD/DSCC/024981/2025',
      drugLicense: 'DGDA-DHK-2025-8841',
      binNumber: '004218912-0101',
    },
    settings: {
      currency: 'BDT',
      currencySymbol: '৳',
      vatRate: 2.4,
      vatInclusive: false,
      invoicePrefix: 'GLP',
      thermalPaperWidth: '80mm',
      showLogoOnReceipt: true,
      showBatchOnReceipt: true,
      showDoctorOnReceipt: true,
      receiptHeader: 'GreenLife Pharmacy — Authentic DGDA Verified Medicines',
      receiptFooter: 'Keep medicines out of reach of children. Returns accepted within 7 days with receipt.',
      loyaltyEnabled: true,
      loyaltyEarnPerAmount: 100,
      loyaltyRedeemValue: 1,
      defaultLowStockThreshold: 25,
      expiryWarningDays: 60,
      paymentMethods: {
        cash: true,
        card: true,
        bkash: true,
        nagad: true,
        bank: true,
        bkashMerchant: '01711-223344',
        nagadMerchant: '01811-223344',
        bankDetails: 'City Bank PLC — A/C 14029910023',
      },
    },
  });

  const t1Roles = await provisionTenantSystemRoles(t1._id as Types.ObjectId);
  await provisionDefaultExpenseCategories(t1._id as Types.ObjectId);

  const [b1Main, b1Uttara] = await Branch.insertMany([
    {
      tenantId: t1._id,
      name: 'Dhanmondi Main Branch',
      code: 'DHK-01',
      address: 'House 42, Road 9/A, Dhanmondi, Dhaka',
      phone: '+880 1711-223344',
      drugLicenseNumber: 'DGDA-DHK-2025-8841',
      managerName: 'Dr. Mahmudul Hasan',
      isMain: true,
      isActive: true,
    },
    {
      tenantId: t1._id,
      name: 'Uttara Sector-7 Branch',
      code: 'UTR-02',
      address: 'Plot 14, Rabindra Sarani, Sector 7, Uttara, Dhaka',
      phone: '+880 1711-223355',
      drugLicenseNumber: 'DGDA-DHK-2025-8842',
      managerName: 'Nusrat Jahan',
      isMain: false,
      isActive: true,
    },
  ]);

  const ownerRole = t1Roles.find((r) => r.key === SYSTEM_ROLE_KEYS.PHARMACY_OWNER)!;
  const managerRole = t1Roles.find((r) => r.key === SYSTEM_ROLE_KEYS.BRANCH_MANAGER)!;
  const pharmacistRole = t1Roles.find((r) => r.key === SYSTEM_ROLE_KEYS.PHARMACIST)!;
  const cashierRole = t1Roles.find((r) => r.key === SYSTEM_ROLE_KEYS.CASHIER)!;

  const [t1Owner, t1Manager, t1Pharmacist, t1Cashier] = await User.insertMany([
    {
      tenantId: t1._id,
      name: 'Dr. Mahmudul Hasan',
      email: 'owner@greenlife.com',
      phone: '+880 1711-223344',
      passwordHash: staffHash,
      isSuperAdmin: false,
      roleKey: ownerRole.key,
      roleId: ownerRole._id,
      allowedBranchIds: [b1Main._id, b1Uttara._id],
      defaultBranchId: b1Main._id,
      isActive: true,
    },
    {
      tenantId: t1._id,
      name: 'Nusrat Jahan',
      email: 'manager@greenlife.com',
      phone: '+880 1711-223355',
      passwordHash: staffHash,
      isSuperAdmin: false,
      roleKey: managerRole.key,
      roleId: managerRole._id,
      allowedBranchIds: [b1Main._id, b1Uttara._id],
      defaultBranchId: b1Uttara._id,
      isActive: true,
    },
    {
      tenantId: t1._id,
      name: 'Farhana Rahman',
      email: 'pharmacist@greenlife.com',
      phone: '+880 1711-223366',
      passwordHash: staffHash,
      isSuperAdmin: false,
      roleKey: pharmacistRole.key,
      roleId: pharmacistRole._id,
      allowedBranchIds: [b1Main._id],
      defaultBranchId: b1Main._id,
      isActive: true,
    },
    {
      tenantId: t1._id,
      name: 'Tanvir Ahmed',
      email: 'cashier@greenlife.com',
      phone: '+880 1711-223377',
      passwordHash: staffHash,
      isSuperAdmin: false,
      roleKey: cashierRole.key,
      roleId: cashierRole._id,
      allowedBranchIds: [b1Main._id],
      defaultBranchId: b1Main._id,
      isActive: true,
    },
  ]);

  t1.ownerId = t1Owner._id as Types.ObjectId;
  await t1.save();

  await changeTenantSubscription({
    tenantId: t1._id as Types.ObjectId,
    planCode: 'PROFESSIONAL',
    billingCycle: 'MONTHLY',
    gateway: 'BKASH',
    payerAccount: '01711-223344',
    idempotencyKey: 'SEED-T1-PRO-001',
    userId: t1Owner._id as Types.ObjectId,
  });

  // Suppliers (Pharmaceutical Companies) for Tenant 1
  const [supSquare, supBeximco, supIncepta, supRenata, supHealthcare, supAcme, supSmc] =
    await Supplier.insertMany([
      {
        tenantId: t1._id,
        name: 'Square Pharmaceuticals PLC',
        contactPerson: 'Kamrul Islam',
        phone: '+880 1713-001100',
        email: 'orders@squarepharma.com.bd',
        address: 'Square Centre, 48 Mohakhali C/A, Dhaka',
        tradeLicense: 'TRAD-SQ-9012',
        paymentTermsDays: 30,
        outstandingBalance: 18500,
        totalPurchased: 145000,
      },
      {
        tenantId: t1._id,
        name: 'Beximco Pharmaceuticals Ltd.',
        contactPerson: 'Sadia Afrin',
        phone: '+880 1713-002200',
        email: 'sales@beximcopharma.com',
        address: '19 Dhanmondi R/A, Road 7, Dhaka',
        tradeLicense: 'TRAD-BX-4421',
        paymentTermsDays: 30,
        outstandingBalance: 12400,
        totalPurchased: 98000,
      },
      {
        tenantId: t1._id,
        name: 'Incepta Pharmaceuticals Ltd.',
        contactPerson: 'Rashedul Karim',
        phone: '+880 1713-003300',
        email: 'dist@inceptapharma.com',
        address: '40 Shahid Tajuddin Ahmed Sarani, Tejgaon, Dhaka',
        tradeLicense: 'TRAD-IN-7731',
        paymentTermsDays: 15,
        outstandingBalance: 0,
        totalPurchased: 64000,
      },
      {
        tenantId: t1._id,
        name: 'Renata PLC',
        contactPerson: 'Tariq Mahmud',
        phone: '+880 1713-004400',
        email: 'sales@renata-ltd.com',
        address: 'Plot 1, Milk Vita Road, Mirpur, Dhaka',
        paymentTermsDays: 30,
        outstandingBalance: 0,
        totalPurchased: 42000,
      },
      {
        tenantId: t1._id,
        name: 'Healthcare Pharmaceuticals Ltd.',
        contactPerson: 'Farhan Kabir',
        phone: '+880 1713-005500',
        email: 'orders@hplbd.com',
        address: 'Nasir Trade Centre, Banglamotor, Dhaka',
        paymentTermsDays: 30,
        outstandingBalance: 0,
        totalPurchased: 36000,
      },
      {
        tenantId: t1._id,
        name: 'ACME Laboratories Ltd.',
        contactPerson: 'Shafiqul Alam',
        phone: '+880 1713-006600',
        email: 'dist@acmeglobal.com',
        address: 'Court de la ACME, Kallayanpur, Dhaka',
        paymentTermsDays: 30,
        outstandingBalance: 0,
        totalPurchased: 28000,
      },
      {
        tenantId: t1._id,
        name: 'SMC Enterprise Ltd.',
        contactPerson: 'Naimur Rahman',
        phone: '+880 1713-007700',
        email: 'orders@smc-bd.org',
        address: 'SMC Tower, 33 Banani C/A, Dhaka',
        paymentTermsDays: 15,
        outstandingBalance: 0,
        totalPurchased: 19000,
      },
    ]);

  // Realistic Bangladesh Pharmacy Catalog (14 Medicines — strictly linked to their Pharma Company!)
  const medCatalog = [
    { name: 'Napa Extend', genericName: 'Paracetamol', brand: 'Napa', manufacturer: 'Beximco Pharmaceuticals Ltd.', supplierId: supBeximco._id, category: 'Analgesic & Antipyretic', dosageForm: 'Tablet', strength: '665mg', packSize: 12, barcode: '894110000101', purchasePrice: 1.6, sellingPrice: 2.0, reorderLevel: 60, rackLocation: 'A-01', prescriptionRequired: false },
    { name: 'Seclo 20mg', genericName: 'Omeprazole', brand: 'Seclo', manufacturer: 'Square Pharmaceuticals PLC', supplierId: supSquare._id, category: 'Gastrointestinal', dosageForm: 'Capsule', strength: '20mg', packSize: 10, barcode: '894110000102', purchasePrice: 4.8, sellingPrice: 6.0, reorderLevel: 50, rackLocation: 'A-04', prescriptionRequired: false },
    { name: 'Sergel 20mg', genericName: 'Esomeprazole', brand: 'Sergel', manufacturer: 'Healthcare Pharmaceuticals Ltd.', supplierId: supHealthcare._id, category: 'Gastrointestinal', dosageForm: 'Capsule', strength: '20mg', packSize: 10, barcode: '894110000103', purchasePrice: 5.5, sellingPrice: 7.0, reorderLevel: 50, rackLocation: 'A-05', prescriptionRequired: false },
    { name: 'Monas 10mg', genericName: 'Montelukast', brand: 'Monas', manufacturer: 'ACME Laboratories Ltd.', supplierId: supAcme._id, category: 'Respiratory', dosageForm: 'Tablet', strength: '10mg', packSize: 10, barcode: '894110000104', purchasePrice: 13.5, sellingPrice: 17.5, reorderLevel: 30, rackLocation: 'B-02', prescriptionRequired: true },
    { name: 'Azithrocin 500mg', genericName: 'Azithromycin', brand: 'Azithrocin', manufacturer: 'Beximco Pharmaceuticals Ltd.', supplierId: supBeximco._id, category: 'Antibiotic', dosageForm: 'Tablet', strength: '500mg', packSize: 6, barcode: '894110000105', purchasePrice: 28.0, sellingPrice: 35.0, reorderLevel: 25, rackLocation: 'C-01', prescriptionRequired: true },
    { name: 'Cef-3 200mg', genericName: 'Cefixime Trihydrate', brand: 'Cef-3', manufacturer: 'Square Pharmaceuticals PLC', supplierId: supSquare._id, category: 'Antibiotic', dosageForm: 'Capsule', strength: '200mg', packSize: 12, barcode: '894110000106', purchasePrice: 27.5, sellingPrice: 35.0, reorderLevel: 30, rackLocation: 'C-02', prescriptionRequired: true },
    { name: 'Maxpro 40mg', genericName: 'Esomeprazole', brand: 'Maxpro', manufacturer: 'Renata PLC', supplierId: supRenata._id, category: 'Gastrointestinal', dosageForm: 'Tablet', strength: '40mg', packSize: 10, barcode: '894110000107', purchasePrice: 8.2, sellingPrice: 10.0, reorderLevel: 40, rackLocation: 'A-06', prescriptionRequired: false },
    { name: 'Fexo 120mg', genericName: 'Fexofenadine HCl', brand: 'Fexo', manufacturer: 'Square Pharmaceuticals PLC', supplierId: supSquare._id, category: 'Antihistamine', dosageForm: 'Tablet', strength: '120mg', packSize: 10, barcode: '894110000108', purchasePrice: 7.0, sellingPrice: 9.0, reorderLevel: 35, rackLocation: 'B-05', prescriptionRequired: false },
    { name: 'Amdocal 5mg', genericName: 'Amlodipine', brand: 'Amdocal', manufacturer: 'Beximco Pharmaceuticals Ltd.', supplierId: supBeximco._id, category: 'Cardiovascular', dosageForm: 'Tablet', strength: '5mg', packSize: 10, barcode: '894110000109', purchasePrice: 3.9, sellingPrice: 5.0, reorderLevel: 40, rackLocation: 'D-01', prescriptionRequired: true },
    { name: 'Comet 500mg', genericName: 'Metformin HCl', brand: 'Comet', manufacturer: 'Square Pharmaceuticals PLC', supplierId: supSquare._id, category: 'Antidiabetic', dosageForm: 'Tablet', strength: '500mg', packSize: 10, barcode: '894110000110', purchasePrice: 3.1, sellingPrice: 4.0, reorderLevel: 50, rackLocation: 'D-04', prescriptionRequired: true },
    { name: 'Napa Syrup 60ml', genericName: 'Paracetamol', brand: 'Napa', manufacturer: 'Beximco Pharmaceuticals Ltd.', supplierId: supBeximco._id, category: 'Pediatric', dosageForm: 'Syrup', strength: '120mg/5ml', packSize: 1, barcode: '894110000111', purchasePrice: 28.0, sellingPrice: 35.0, reorderLevel: 20, rackLocation: 'E-01', prescriptionRequired: false },
    { name: 'Insulin Glargine Pen', genericName: 'Insulin Glargine', brand: 'Vibrenta', manufacturer: 'Incepta Pharmaceuticals Ltd.', supplierId: supIncepta._id, category: 'Antidiabetic', dosageForm: 'Injection', strength: '100 IU/ml', packSize: 1, barcode: '894110000112', purchasePrice: 560.0, sellingPrice: 680.0, reorderLevel: 10, rackLocation: 'FRIDGE-1', prescriptionRequired: true },
    { name: 'Orsaline-N', genericName: 'Oral Rehydration Salt', brand: 'SMC', manufacturer: 'SMC Enterprise Ltd.', supplierId: supSmc._id, category: 'Electrolytes', dosageForm: 'Sachet', strength: '10.25g', packSize: 20, barcode: '894110000113', purchasePrice: 4.9, sellingPrice: 6.0, reorderLevel: 80, rackLocation: 'F-01', prescriptionRequired: false },
    { name: 'Pantonix 20mg', genericName: 'Pantoprazole', brand: 'Pantonix', manufacturer: 'Incepta Pharmaceuticals Ltd.', supplierId: supIncepta._id, category: 'Gastrointestinal', dosageForm: 'Tablet', strength: '20mg', packSize: 10, barcode: '894110000114', purchasePrice: 5.4, sellingPrice: 7.0, reorderLevel: 30, rackLocation: 'A-08', prescriptionRequired: false },
  ];

  const meds = await Medicine.insertMany(medCatalog.map((m) => ({ ...m, tenantId: t1._id })));

  // Batches across Main & Uttara branches (with FEFO variety: expired, expiring soon, low stock, healthy)
  const batchDocs = [];
  for (let i = 0; i < meds.length; i++) {
    const m = meds[i];
    const supId = i % 3 === 0 ? supSquare._id : i % 3 === 1 ? supBeximco._id : supIncepta._id;

    if (i === 13) {
      // Leave Pantonix out-of-stock in main branch to showcase out-of-stock alert
      batchDocs.push({
        tenantId: t1._id,
        branchId: b1Uttara._id,
        medicineId: m._id,
        batchNumber: `B-${2026}U${i}`,
        expiryDate: daysFromNow(240),
        purchasePrice: m.purchasePrice,
        sellingPrice: m.sellingPrice,
        quantityReceived: 60,
        quantityRemaining: 45,
        supplierId: supId,
      });
      continue;
    }

    // Earlier FEFO batch (some expiring soon to show alerts)
    const nearDays = i === 1 || i === 4 ? 22 : i === 7 ? 45 : 160;
    const qtyMain1 = i === 11 ? 6 : i === 4 ? 14 : 90; // Insulin & Azithrocin intentionally low stock!
    batchDocs.push({
      tenantId: t1._id,
      branchId: b1Main._id,
      medicineId: m._id,
      batchNumber: `B26-${String(i + 1).padStart(2, '0')}A`,
      manufactureDate: daysFromNow(-120),
      expiryDate: daysFromNow(nearDays),
      purchasePrice: m.purchasePrice,
      sellingPrice: m.sellingPrice,
      quantityReceived: qtyMain1 + 30,
      quantityRemaining: qtyMain1,
      supplierId: supId,
    });

    // Second later FEFO batch for most items
    if (i < 10 && i !== 4) {
      batchDocs.push({
        tenantId: t1._id,
        branchId: b1Main._id,
        medicineId: m._id,
        batchNumber: `B26-${String(i + 1).padStart(2, '0')}B`,
        manufactureDate: daysFromNow(-30),
        expiryDate: daysFromNow(360 + i * 20),
        purchasePrice: m.purchasePrice,
        sellingPrice: m.sellingPrice,
        quantityReceived: 120,
        quantityRemaining: 120,
        supplierId: supId,
      });
    }

    // Uttara branch batch
    batchDocs.push({
      tenantId: t1._id,
      branchId: b1Uttara._id,
      medicineId: m._id,
      batchNumber: `U26-${String(i + 1).padStart(2, '0')}A`,
      manufactureDate: daysFromNow(-60),
      expiryDate: daysFromNow(280),
      purchasePrice: m.purchasePrice,
      sellingPrice: m.sellingPrice,
      quantityReceived: 80,
      quantityRemaining: i === 11 ? 4 : 65,
      supplierId: supId,
    });
  }

  // Add 2 expired batches for realistic Expiry Management showcase
  batchDocs.push(
    {
      tenantId: t1._id,
      branchId: b1Main._id,
      medicineId: meds[10]._id,
      batchNumber: 'EXP-2501',
      manufactureDate: daysFromNow(-420),
      expiryDate: daysFromNow(-18),
      purchasePrice: meds[10].purchasePrice,
      sellingPrice: meds[10].sellingPrice,
      quantityReceived: 20,
      quantityRemaining: 7,
      supplierId: supBeximco._id,
    },
    {
      tenantId: t1._id,
      branchId: b1Main._id,
      medicineId: meds[7]._id,
      batchNumber: 'EXP-2502',
      manufactureDate: daysFromNow(-400),
      expiryDate: daysFromNow(-9),
      purchasePrice: meds[7].purchasePrice,
      sellingPrice: meds[7].sellingPrice,
      quantityReceived: 40,
      quantityRemaining: 12,
      supplierId: supSquare._id,
    }
  );

  const insertedBatches = await InventoryBatch.insertMany(batchDocs);

  // Customers
  const [c1, c2, c3, c4] = await Customer.insertMany([
    {
      tenantId: t1._id,
      name: 'Md. Rafiqul Islam',
      phone: '01711-889900',
      email: 'rafiq@example.com',
      address: 'Road 5, Dhanmondi, Dhaka',
      gender: 'MALE',
      allergies: 'Sulfa drugs',
      dueBalance: 450,
      loyaltyPoints: 185,
      totalSpent: 18540,
      visitCount: 14,
    },
    {
      tenantId: t1._id,
      name: 'Tasnim Akter',
      phone: '01819-334455',
      email: 'tasnim@example.com',
      address: 'Kalabagan, Dhaka',
      gender: 'FEMALE',
      dueBalance: 0,
      loyaltyPoints: 92,
      totalSpent: 9210,
      visitCount: 8,
    },
    {
      tenantId: t1._id,
      name: 'Shakib Al Hasan',
      phone: '01912-667788',
      address: 'Sector 7, Uttara, Dhaka',
      gender: 'MALE',
      dueBalance: 1200,
      loyaltyPoints: 240,
      totalSpent: 24100,
      visitCount: 19,
    },
    {
      tenantId: t1._id,
      name: 'Dr. Shamima Nasrin',
      phone: '01675-112299',
      address: 'Green Road, Dhaka',
      gender: 'FEMALE',
      dueBalance: 0,
      loyaltyPoints: 310,
      totalSpent: 31400,
      visitCount: 22,
    },
  ]);

  // Prescriptions
  await Prescription.insertMany([
    {
      tenantId: t1._id,
      branchId: b1Main._id,
      prescriptionNumber: 'RX-202612-00001',
      customerId: c1._id,
      patientName: c1.name,
      patientPhone: c1.phone,
      patientAge: 52,
      doctorName: 'Prof. Dr. A.K.M. Fazlul Haque',
      doctorRegistration: 'BMDC-A-29411',
      doctorSpecialty: 'Internal Medicine',
      hospitalName: 'Labaid Specialized Hospital',
      diagnosis: 'Type 2 Diabetes & Hypertension',
      items: [
        { medicineId: meds[9]._id, medicineName: meds[9].name, dosageInstruction: '1+0+1 after meal', durationDays: 30, quantity: 30 },
        { medicineId: meds[8]._id, medicineName: meds[8].name, dosageInstruction: '0+0+1 at night', durationDays: 30, quantity: 30 },
        { medicineId: meds[1]._id, medicineName: meds[1].name, dosageInstruction: '1+0+0 before breakfast', durationDays: 30, quantity: 30 },
      ],
      status: 'PENDING',
      createdBy: t1Pharmacist._id,
    },
    {
      tenantId: t1._id,
      branchId: b1Main._id,
      prescriptionNumber: 'RX-202612-00002',
      customerId: c2._id,
      patientName: c2.name,
      patientPhone: c2.phone,
      patientAge: 29,
      doctorName: 'Dr. Farzana Yasmin',
      doctorRegistration: 'BMDC-A-48120',
      doctorSpecialty: 'Pulmonology',
      hospitalName: 'Square Hospital',
      diagnosis: 'Allergic Rhinitis & Mild Asthma',
      items: [
        { medicineId: meds[3]._id, medicineName: meds[3].name, dosageInstruction: '0+0+1 at night', durationDays: 14, quantity: 14 },
        { medicineId: meds[7]._id, medicineName: meds[7].name, dosageInstruction: '1+0+0 morning', durationDays: 14, quantity: 14 },
      ],
      status: 'PENDING',
      createdBy: t1Pharmacist._id,
    },
  ]);

  // Sample Purchase Invoice & PO
  const firstBatch = insertedBatches[0];
  await PurchaseInvoice.create({
    tenantId: t1._id,
    branchId: b1Main._id,
    supplierId: supSquare._id,
    invoiceNumber: 'PINV-202612-00001',
    supplierInvoiceRef: 'SQ-INV-99812',
    receivedDate: daysFromNow(-5),
    items: [
      {
        medicineId: meds[1]._id,
        medicineName: meds[1].name,
        batchId: firstBatch._id,
        batchNumber: 'B26-02A',
        expiryDate: daysFromNow(160),
        quantity: 200,
        returnedQuantity: 0,
        purchasePrice: meds[1].purchasePrice,
        sellingPrice: meds[1].sellingPrice,
        subtotal: 960,
      },
      {
        medicineId: meds[5]._id,
        medicineName: meds[5].name,
        batchId: firstBatch._id,
        batchNumber: 'B26-06A',
        expiryDate: daysFromNow(220),
        quantity: 120,
        returnedQuantity: 0,
        purchasePrice: meds[5].purchasePrice,
        sellingPrice: meds[5].sellingPrice,
        subtotal: 3300,
      },
    ],
    subtotal: 4260,
    discountAmount: 160,
    taxAmount: 0,
    totalAmount: 4100,
    paidAmount: 2500,
    dueAmount: 1600,
    paymentStatus: 'PARTIAL',
    paymentMethod: 'BANK',
    receivedBy: t1Owner._id,
  });

  await PurchaseOrder.create({
    tenantId: t1._id,
    branchId: b1Main._id,
    supplierId: supIncepta._id,
    poNumber: 'PO-202612-00001',
    status: 'ORDERED',
    expectedDeliveryDate: daysFromNow(3),
    items: [
      {
        medicineId: meds[11]._id,
        medicineName: meds[11].name,
        orderedQuantity: 25,
        receivedQuantity: 0,
        expectedUnitCost: 560,
        subtotal: 14000,
      },
      {
        medicineId: meds[13]._id,
        medicineName: meds[13].name,
        orderedQuantity: 200,
        receivedQuantity: 0,
        expectedUnitCost: 5.4,
        subtotal: 1080,
      },
    ],
    totalAmount: 15080,
    notes: 'Urgent restock for cold-chain insulin and Pantonix',
    createdBy: t1Owner._id,
  });

  // Historical Sales across last 12 days so charts & analytics pop!
  const methods: Array<'CASH' | 'BKASH' | 'NAGAD' | 'CARD'> = ['CASH', 'BKASH', 'NAGAD', 'CARD'];
  const sampleSales = [];
  for (let d = 11; d >= 0; d--) {
    const soldAt = new Date(Date.now() - d * 86400000 - (d % 3) * 3600000);
    const m1 = meds[d % 6];
    const m2 = meds[(d + 4) % 12];
    const qty1 = 10 + (d % 5) * 4;
    const qty2 = d % 3 === 0 ? 2 : 8;
    const line1Total = Math.round(qty1 * m1.sellingPrice * 100) / 100;
    const line2Total = Math.round(qty2 * m2.sellingPrice * 100) / 100;
    const cost1 = Math.round(qty1 * m1.purchasePrice * 100) / 100;
    const cost2 = Math.round(qty2 * m2.purchasePrice * 100) / 100;
    const subtotal = Math.round((line1Total + line2Total) * 100) / 100;
    const vatAmount = Math.round(subtotal * 0.024 * 100) / 100;
    const grandTotal = Math.round((subtotal + vatAmount) * 100) / 100;
    const totalCost = Math.round((cost1 + cost2) * 100) / 100;
    const method = methods[d % methods.length];
    const cust = d % 3 === 0 ? c1 : d % 3 === 1 ? c2 : c3;

    sampleSales.push({
      tenantId: t1._id,
      branchId: d % 4 === 0 ? b1Uttara._id : b1Main._id,
      invoiceNumber: `GLP-202612-${String(12 - d).padStart(5, '0')}`,
      customerId: cust._id,
      customerName: cust.name,
      customerPhone: cust.phone,
      items: [
        {
          medicineId: m1._id,
          medicineName: m1.name,
          genericName: m1.genericName,
          barcode: m1.barcode,
          quantity: qty1,
          returnedQuantity: 0,
          unitPrice: m1.sellingPrice,
          discountAmount: 0,
          lineTotal: line1Total,
          totalCost: cost1,
          batchAllocations: [
            {
              batchId: firstBatch._id,
              batchNumber: `B26-0${(d % 6) + 1}A`,
              expiryDate: daysFromNow(180),
              quantity: qty1,
              purchasePrice: m1.purchasePrice,
            },
          ],
        },
        {
          medicineId: m2._id,
          medicineName: m2.name,
          genericName: m2.genericName,
          barcode: m2.barcode,
          quantity: qty2,
          returnedQuantity: 0,
          unitPrice: m2.sellingPrice,
          discountAmount: 0,
          lineTotal: line2Total,
          totalCost: cost2,
          batchAllocations: [
            {
              batchId: firstBatch._id,
              batchNumber: `B26-0${((d + 4) % 9) + 1}A`,
              expiryDate: daysFromNow(220),
              quantity: qty2,
              purchasePrice: m2.purchasePrice,
            },
          ],
        },
      ],
      subtotal,
      itemDiscountTotal: 0,
      cartDiscountType: 'FIXED',
      cartDiscountValue: 0,
      cartDiscountAmount: 0,
      loyaltyPointsRedeemed: 0,
      loyaltyDiscountAmount: 0,
      loyaltyPointsEarned: Math.floor(grandTotal / 100),
      vatRate: 2.4,
      vatAmount,
      grandTotal,
      totalCost,
      grossProfit: Math.round((subtotal - totalCost) * 100) / 100,
      payments: [{ method, amount: grandTotal, reference: method === 'CASH' ? '' : `${method}-TX${1000 + d}` }],
      paidAmount: grandTotal,
      changeAmount: 0,
      dueAmount: 0,
      paymentStatus: 'PAID',
      status: 'COMPLETED',
      cashierId: d % 2 === 0 ? t1Cashier._id : t1Pharmacist._id,
      cashierName: d % 2 === 0 ? t1Cashier.name : t1Pharmacist.name,
      soldAt,
    });
  }
  await Sale.insertMany(sampleSales);

  // Expenses & Open Cash Register
  const expCats = await ExpenseCategory.find({ tenantId: t1._id }).lean();
  const rentCat = expCats.find((c) => c.name.includes('Rent')) || expCats[0];
  const utilCat = expCats.find((c) => c.name.includes('Utilities')) || expCats[0];
  const supCat = expCats.find((c) => c.name.includes('Supplies')) || expCats[0];

  await Expense.insertMany([
    {
      tenantId: t1._id,
      branchId: b1Main._id,
      categoryId: utilCat._id,
      categoryName: utilCat.name,
      title: 'DESCO Electricity & Cold-Chain AC Bill',
      amount: 6450,
      paymentMethod: 'BKASH',
      reference: 'DESCO-NOV26',
      expenseDate: daysFromNow(-6),
      recordedBy: t1Owner._id,
    },
    {
      tenantId: t1._id,
      branchId: b1Main._id,
      categoryId: supCat._id,
      categoryName: supCat.name,
      title: '80mm Thermal Paper Rolls & Rx Pouches',
      amount: 1850,
      paymentMethod: 'CASH',
      expenseDate: daysFromNow(-2),
      recordedBy: t1Cashier._id,
    },
    {
      tenantId: t1._id,
      branchId: b1Uttara._id,
      categoryId: rentCat._id,
      categoryName: rentCat.name,
      title: 'Uttara Branch Monthly Service Charge',
      amount: 4500,
      paymentMethod: 'BANK',
      expenseDate: daysFromNow(-4),
      recordedBy: t1Manager._id,
    },
  ]);

  await CashRegisterSession.create({
    tenantId: t1._id,
    branchId: b1Main._id,
    openedBy: t1Cashier._id,
    openedByName: t1Cashier.name,
    openedAt: new Date(new Date().setHours(9, 0, 0, 0)),
    openingBalance: 5000,
    cashSales: 1840,
    cashRefunds: 0,
    cashExpenses: 250,
    cashDueCollections: 500,
    cashInTotal: 0,
    cashOutTotal: 0,
    expectedClosingBalance: 7090,
    status: 'OPEN',
  });

  // ==========================================================
  // TENANT 2: Lazz Care Medical (Enterprise Yearly Plan)
  // ==========================================================
  const t2 = await Tenant.create({
    tenantCode: 'PHM-1002',
    name: 'Lazz Care Medical',
    slug: 'lazz-care-medical',
    customSubdomain: 'lazzcare',
    status: 'ACTIVE',
    onboardingCompleted: true,
    onboardingStep: 4,
    activePlanCode: 'ENTERPRISE',
    approvedAt: daysFromNow(-90),
    approvedBy: superAdmin._id,
    profile: {
      legalName: 'Lazz Care Medical Services Ltd.',
      email: 'owner@lazzcare.com',
      phone: '+880 1811-556677',
      address: 'Gulshan-2 Circle, Dhaka',
      city: 'Dhaka',
      drugLicense: 'DGDA-DHK-2025-9902',
    },
  });
  const t2Roles = await provisionTenantSystemRoles(t2._id as Types.ObjectId);
  await provisionDefaultExpenseCategories(t2._id as Types.ObjectId);
  const t2Branch = await Branch.create({
    tenantId: t2._id,
    name: 'Gulshan-2 Flagship',
    code: 'GLS-01',
    address: 'Plot 12, Gulshan-2, Dhaka',
    phone: '+880 1811-556677',
    isMain: true,
    isActive: true,
  });
  const t2OwnerRole = t2Roles.find((r) => r.key === SYSTEM_ROLE_KEYS.PHARMACY_OWNER)!;
  const t2Owner = await User.create({
    tenantId: t2._id,
    name: 'Tariqul Islam',
    email: 'owner@lazzcare.com',
    phone: '+880 1811-556677',
    passwordHash: staffHash,
    isSuperAdmin: false,
    roleKey: t2OwnerRole.key,
    roleId: t2OwnerRole._id,
    allowedBranchIds: [t2Branch._id],
    defaultBranchId: t2Branch._id,
    isActive: true,
  });
  t2.ownerId = t2Owner._id as Types.ObjectId;
  await t2.save();

  await changeTenantSubscription({
    tenantId: t2._id as Types.ObjectId,
    planCode: 'ENTERPRISE',
    billingCycle: 'YEARLY',
    gateway: 'SSLCOMMERZ',
    payerAccount: 'VISA-4242',
    idempotencyKey: 'SEED-T2-ENT-001',
    userId: t2Owner._id as Types.ObjectId,
  });

  // One isolated medicine for Tenant 2 to prove strict tenant isolation
  const t2Med = await Medicine.create({
    tenantId: t2._id,
    name: 'Lazz Exclusive Vitamin D3',
    genericName: 'Cholecalciferol',
    brand: 'D-Rise',
    manufacturer: 'Incepta Pharma',
    category: 'Vitamins',
    dosageForm: 'Capsule',
    strength: '20000 IU',
    barcode: '894999000001',
    purchasePrice: 22,
    sellingPrice: 30,
    reorderLevel: 15,
  });
  await InventoryBatch.create({
    tenantId: t2._id,
    branchId: t2Branch._id,
    medicineId: t2Med._id,
    batchNumber: 'LC-9001',
    expiryDate: daysFromNow(300),
    purchasePrice: 22,
    sellingPrice: 30,
    quantityReceived: 100,
    quantityRemaining: 100,
  });

  // ==========================================================
  // TENANT 3: HealthFirst Corner (Pending Approval / Trial)
  // ==========================================================
  const t3 = await Tenant.create({
    tenantCode: 'PHM-1003',
    name: 'HealthFirst Corner',
    slug: 'healthfirst-corner',
    status: 'PENDING_APPROVAL',
    onboardingCompleted: false,
    onboardingStep: 2,
    activePlanCode: 'BASIC',
    profile: {
      legalName: 'HealthFirst Pharmacy',
      email: 'owner@healthfirst.com',
      phone: '+880 1911-778899',
      address: 'Agrabad C/A, Chattogram',
      city: 'Chattogram',
    },
  });
  const t3Roles = await provisionTenantSystemRoles(t3._id as Types.ObjectId);
  await provisionDefaultExpenseCategories(t3._id as Types.ObjectId);
  const t3Branch = await Branch.create({
    tenantId: t3._id,
    name: 'Agrabad Main',
    code: 'CTG-01',
    address: 'Agrabad, Chattogram',
    phone: '+880 1911-778899',
    isMain: true,
    isActive: true,
  });
  const t3OwnerRole = t3Roles.find((r) => r.key === SYSTEM_ROLE_KEYS.PHARMACY_OWNER)!;
  const t3Owner = await User.create({
    tenantId: t3._id,
    name: 'Ariful Haque',
    email: 'owner@healthfirst.com',
    phone: '+880 1911-778899',
    passwordHash: staffHash,
    isSuperAdmin: false,
    roleKey: t3OwnerRole.key,
    roleId: t3OwnerRole._id,
    allowedBranchIds: [t3Branch._id],
    defaultBranchId: t3Branch._id,
    isActive: true,
  });
  t3.ownerId = t3Owner._id as Types.ObjectId;
  await t3.save();
  await changeTenantSubscription({
    tenantId: t3._id as Types.ObjectId,
    planCode: 'BASIC',
    billingCycle: 'MONTHLY',
    gateway: 'NAGAD',
    startTrial: true,
    idempotencyKey: 'SEED-T3-BAS-001',
    userId: t3Owner._id as Types.ObjectId,
  });
  await Tenant.findByIdAndUpdate(t3._id, { status: 'PENDING_APPROVAL' });

  // Audit seed entries
  await AuditLog.insertMany([
    {
      tenantId: null,
      actorId: superAdmin._id,
      actorEmail: superAdmin.email,
      actorName: superAdmin.name,
      actorRole: superAdmin.roleKey,
      module: 'SUPER_ADMIN',
      action: 'TENANT_APPROVED',
      entityType: 'Tenant',
      entityId: t1._id.toString(),
      summary: 'Approved pharmacy GreenLife Pharmacy Ltd. (PHM-1001)',
    },
    {
      tenantId: t1._id,
      branchId: b1Main._id,
      actorId: t1Owner._id,
      actorEmail: t1Owner.email,
      actorName: t1Owner.name,
      actorRole: t1Owner.roleKey,
      module: 'POS',
      action: 'SALE_CREATE',
      entityType: 'Sale',
      summary: 'Completed daily pharmacy POS transactions with automated FEFO deduction',
    },
  ]);

  // Sync sequence counters past seeded document numbers
  const nowSeed = new Date();
  const ymSeed = `${nowSeed.getFullYear()}${String(nowSeed.getMonth() + 1).padStart(2, '0')}`;
  await SequenceCounter.bulkWrite([
    { updateOne: { filter: { scopeKey: 'PLATFORM:PHM' }, update: { $set: { seq: 1003 } }, upsert: true } },
    { updateOne: { filter: { scopeKey: `${t1._id.toString()}:GLP:${ymSeed}` }, update: { $set: { seq: 20 } }, upsert: true } },
    { updateOne: { filter: { scopeKey: `${t1._id.toString()}:PINV:${ymSeed}` }, update: { $set: { seq: 10 } }, upsert: true } },
    { updateOne: { filter: { scopeKey: `${t1._id.toString()}:PO:${ymSeed}` }, update: { $set: { seq: 10 } }, upsert: true } },
    { updateOne: { filter: { scopeKey: `${t1._id.toString()}:RX:${ymSeed}` }, update: { $set: { seq: 10 } }, upsert: true } },
  ]);

  const planCount = await SubscriptionPlan.countDocuments();
  console.log(
    `[Seed] Provisioned ${planCount} plans, 1 Super Admin, and 3 multi-tenant pharmacies.`
  );
}
