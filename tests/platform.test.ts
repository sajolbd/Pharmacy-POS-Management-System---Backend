import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { EmailLog } from '../src/models/Platform';
import { Subscription } from '../src/models/Subscription';
import { seedPlatformData } from '../src/seeds/seedData';

let mongod: MongoMemoryServer;
let app: ReturnType<typeof createApp>;

describe('PharmaCookies Multi-Tenant SaaS Platform API', () => {
  let superAdminToken = '';
  let greenLifeToken = '';
  let greenLifeRefresh = '';
  let greenLifeMainBranch = '';
  let greenLifeUttaraBranch = '';
  let lazzCareToken = '';
  let lazzCareMedId = '';

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await seedPlatformData({ reset: true });
    app = createApp();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  it('returns healthy status and OpenAPI documentation', async () => {
    const root = await request(app).get('/');
    expect(root.status).toBe(200);
    expect(root.body.status).toBe('ok');
    expect(root.body.database).toBe('connected');

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const docs = await request(app).get('/api/docs/openapi.json');
    expect(docs.status).toBe(200);
    expect(docs.body.openapi).toBe('3.0.3');
  });

  it('authenticates Super Admin, rotates refresh tokens, and rejects invalid credentials', async () => {
    const bad = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'superadmin@pharmacookies.com', password: 'WrongPassword' });
    expect(bad.status).toBe(401);

    const adminRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'superadmin@pharmacookies.com', password: 'Admin@123' });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.user.isSuperAdmin).toBe(true);
    superAdminToken = adminRes.body.data.accessToken;

    const ownerRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@greenlife.com', password: 'Password@123' });
    expect(ownerRes.status).toBe(200);
    greenLifeToken = ownerRes.body.data.accessToken;
    greenLifeRefresh = ownerRes.body.data.refreshToken;
    greenLifeMainBranch = ownerRes.body.data.branches[0]._id;
    greenLifeUttaraBranch = ownerRes.body.data.branches[1]._id;

    // Refresh token rotation
    const rotated = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: greenLifeRefresh });
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.accessToken).toBeTruthy();

    // Old refresh token must be revoked and fail
    const reused = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: greenLifeRefresh });
    expect(reused.status).toBe(401);

    greenLifeToken = rotated.body.data.accessToken;
  });

  it('enforces strict multi-tenant data isolation and ignores client-supplied tenantId', async () => {
    const t2Login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@lazzcare.com', password: 'Password@123' });
    expect(t2Login.status).toBe(200);
    lazzCareToken = t2Login.body.data.accessToken;
    const t2TenantId = t2Login.body.data.user.tenantId;

    const t2Meds = await request(app)
      .get('/api/v1/medicines')
      .set('Authorization', `Bearer ${lazzCareToken}`);
    expect(t2Meds.status).toBe(200);
    expect(t2Meds.body.data).toHaveLength(1);
    expect(t2Meds.body.data[0].name).toBe('Lazz Exclusive Vitamin D3');
    lazzCareMedId = t2Meds.body.data[0]._id;

    // Tenant 1 tries to spoof Tenant 2's tenantId via query param -> MUST still only see Tenant 1 meds
    const t1SpoofQuery = await request(app)
      .get(`/api/v1/medicines?tenantId=${t2TenantId}`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(t1SpoofQuery.status).toBe(200);
    const names = t1SpoofQuery.body.data.map((m: { name: string }) => m.name);
    expect(names).not.toContain('Lazz Exclusive Vitamin D3');

    // Tenant 1 tries to fetch Tenant 2's medicine by direct ObjectId -> MUST return 404
    const crossRead = await request(app)
      .get(`/api/v1/medicines/${lazzCareMedId}`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(crossRead.status).toBe(404);

    // Tenant 1 tries to call Super Admin route -> MUST return 403
    const forbiddenAdmin = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(forbiddenAdmin.status).toBe(403);
  });

  it('provides Super Admin MRR/ARR analytics and approves pending pharmacies', async () => {
    const overview = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(overview.status).toBe(200);
    expect(overview.body.data.kpis.totalTenants).toBe(3);
    expect(overview.body.data.kpis.mrr).toBeGreaterThan(0);
    expect(overview.body.data.kpis.arr).toBeCloseTo(overview.body.data.kpis.mrr * 12, 1);

    const tenants = await request(app)
      .get('/api/v1/admin/tenants?status=PENDING_APPROVAL')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(tenants.status).toBe(200);
    expect(tenants.body.data.length).toBe(1);
    const pendingId = tenants.body.data[0]._id;

    const approved = await request(app)
      .patch(`/api/v1/admin/tenants/${pendingId}/status`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ status: 'ACTIVE' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe('ACTIVE');
  });

  it('registers a new Free pharmacy, enforces plan branch quota, and upgrades idempotently via bKash', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      pharmacyName: 'Nova Meds Pharmacy',
      ownerName: 'Sajib Chowdhury',
      email: 'owner@novameds.com',
      password: 'Password@123',
      phone: '01722-998877',
      planCode: 'FREE',
    });
    expect(reg.status).toBe(201);
    const novaToken = reg.body.data.accessToken;

    // Free plan only allows 1 branch -> creating 2nd branch must fail with 402
    const blockedBranch = await request(app)
      .post('/api/v1/tenant/branches')
      .set('Authorization', `Bearer ${novaToken}`)
      .send({ name: 'Second Branch', code: 'BR-02' });
    expect(blockedBranch.status).toBe(402);

    // Upgrade via bKash with promo code & idempotencyKey
    const idemp = 'BKASH-UPGRADE-NOVA-001';
    const firstPay = await request(app)
      .post('/api/v1/tenant/subscription/checkout')
      .set('Authorization', `Bearer ${novaToken}`)
      .send({
        planCode: 'PROFESSIONAL',
        billingCycle: 'MONTHLY',
        gateway: 'BKASH',
        payerAccount: '01722-998877',
        promoCode: 'LAUNCH20',
        idempotencyKey: idemp,
      });
    expect(firstPay.status).toBe(201);
    expect(firstPay.body.data.payment.discountAmount).toBeGreaterThan(0);

    // Replay same payment key -> must deduplicate (no double charge!)
    const replayPay = await request(app)
      .post('/api/v1/tenant/subscription/checkout')
      .set('Authorization', `Bearer ${novaToken}`)
      .send({
        planCode: 'PROFESSIONAL',
        billingCycle: 'MONTHLY',
        gateway: 'BKASH',
        idempotencyKey: idemp,
      });
    expect(replayPay.status).toBe(200);
    expect(replayPay.body.data.deduplicated).toBe(true);

    // Now creating 2nd branch succeeds!
    const secondBranch = await request(app)
      .post('/api/v1/tenant/branches')
      .set('Authorization', `Bearer ${novaToken}`)
      .send({ name: 'Mirpur Branch', code: 'BR-02', address: 'Mirpur 10' });
    expect(secondBranch.status).toBe(201);
  });

  it('executes strict FEFO batch deduction, skips expired batches, prevents duplicate invoices, and processes sale return', async () => {
    // 1. Create a fresh medicine for deterministic FEFO verification
    const medRes = await request(app)
      .post('/api/v1/medicines')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        name: 'FEFO Test Amoxicillin',
        genericName: 'Amoxicillin',
        brand: 'Moxacil',
        manufacturer: 'Square Pharma',
        category: 'Antibiotic',
        dosageForm: 'Capsule',
        strength: '500mg',
        barcode: '894119999001',
        purchasePrice: 5,
        sellingPrice: 8,
        reorderLevel: 10,
      });
    expect(medRes.status).toBe(201);
    const medId = medRes.body.data._id;

    const addBatch = (batchNumber: string, daysOffset: number, qty: number, purchasePrice: number) =>
      request(app)
        .post('/api/v1/inventory/batches')
        .set('Authorization', `Bearer ${greenLifeToken}`)
        .send({
          branchId: greenLifeMainBranch,
          medicineId: medId,
          batchNumber,
          expiryDate: new Date(Date.now() + daysOffset * 86400000).toISOString(),
          purchasePrice,
          sellingPrice: 8,
          quantity: qty,
        });

    // Batch A: EXPIRED (-10 days), qty 50 -> MUST BE SKIPPED!
    expect((await addBatch('B-EXPIRED', -10, 50, 3)).status).toBe(201);
    // Batch B: Earliest valid (+20 days), qty 5, cost 4
    const bEarly = await addBatch('B-EARLY', 20, 5, 4);
    expect(bEarly.status).toBe(201);
    // Batch C: Later valid (+200 days), qty 10, cost 6
    const bLate = await addBatch('B-LATE', 200, 10, 6);
    expect(bLate.status).toBe(201);

    // Sell 8 units with split payment (Cash + bKash) & idempotency key
    const saleKey = 'POS-IDEMP-FEFO-001';
    const saleRes = await request(app)
      .post('/api/v1/sales')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        idempotencyKey: saleKey,
        items: [{ medicineId: medId, quantity: 8 }],
        vatRate: 0,
        payments: [
          { method: 'CASH', amount: 40 },
          { method: 'BKASH', amount: 24, reference: 'BKX-8821' },
        ],
      });
    expect(saleRes.status).toBe(201);
    const sale = saleRes.body.data;
    const allocs = sale.items[0].batchAllocations;

    // Must allocate 5 from B-EARLY (cost 5*4=20) and 3 from B-LATE (cost 3*6=18) -> totalCost = 38, skipping B-EXPIRED!
    expect(allocs).toHaveLength(2);
    expect(allocs[0].batchNumber).toBe('B-EARLY');
    expect(allocs[0].quantity).toBe(5);
    expect(allocs[1].batchNumber).toBe('B-LATE');
    expect(allocs[1].quantity).toBe(3);
    expect(sale.totalCost).toBe(38);
    expect(sale.grossProfit).toBe(26); // 64 revenue - 38 cost

    // Replay same POS request -> deduplicated without deducting more stock
    const replay = await request(app)
      .post('/api/v1/sales')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        idempotencyKey: saleKey,
        items: [{ medicineId: medId, quantity: 8 }],
        vatRate: 0,
        payments: [{ method: 'CASH', amount: 64 }],
      });
    expect(replay.status).toBe(200);
    expect(replay.body.data._id).toBe(sale._id);

    // Remaining valid stock should be 7 (only from B-LATE). Trying to buy 10 must fail (cannot touch B-EXPIRED!)
    const oversell = await request(app)
      .post('/api/v1/sales')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        items: [{ medicineId: medId, quantity: 10 }],
        vatRate: 0,
        payments: [{ method: 'CASH', amount: 80 }],
      });
    expect(oversell.status).toBe(400);
    expect(oversell.body.code).toBe('INSUFFICIENT_STOCK');

    // Return 2 units and verify restock
    const ret = await request(app)
      .post(`/api/v1/sales/${sale._id}/return`)
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        reason: 'Customer changed dosage',
        refundMethod: 'CASH',
        restock: true,
        items: [{ medicineId: medId, quantity: 2 }],
      });
    expect(ret.status).toBe(201);
    expect(ret.body.data.refundAmount).toBe(16);

    // Inter-branch stock transfer from Main to Uttara (move 4 units of B-LATE)
    const transfer = await request(app)
      .post('/api/v1/inventory/transfers')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        fromBranchId: greenLifeMainBranch,
        toBranchId: greenLifeUttaraBranch,
        notes: 'Balancing branch stock',
        items: [{ sourceBatchId: bLate.body.data._id, quantity: 4 }],
      });
    expect(transfer.status).toBe(201);
    expect(transfer.body.data.status).toBe('COMPLETED');
  });

  it('closes cash register shift with variance calculation and returns P&L + branch reports', async () => {
    const closeRes = await request(app)
      .post('/api/v1/finance/register/close')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        actualClosingBalance: 7100,
        closingNotes: 'End of day verified',
      });
    expect(closeRes.status).toBe(200);
    expect(closeRes.body.data.status).toBe('CLOSED');
    expect(typeof closeRes.body.data.variance).toBe('number');

    const pnl = await request(app)
      .get('/api/v1/reports/profit-loss')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(pnl.status).toBe(200);
    expect(pnl.body.data.revenueExclVat).toBeGreaterThan(0);

    const branchReport = await request(app)
      .get('/api/v1/reports/branches')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(branchReport.status).toBe(200);
    expect(branchReport.body.data.length).toBe(2);
  });

  it('enforces company-bound medicine filtering, rejects cross-company GRN/PO, and calculates bonus + trade discount accurately', async () => {
    const supRes = await request(app)
      .get('/api/v1/purchases/suppliers?limit=50')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(supRes.status).toBe(200);
    const suppliers = supRes.body.data as Array<{ _id: string; name: string; medicineCount: number }>;
    const square = suppliers.find((s) => s.name.toLowerCase().includes('square'));
    const beximco = suppliers.find((s) => s.name.toLowerCase().includes('beximco'));
    expect(square).toBeDefined();
    expect(beximco).toBeDefined();
    expect(square!.medicineCount).toBeGreaterThan(0);
    expect(beximco!.medicineCount).toBeGreaterThan(0);

    // Filter medicines strictly under Square Pharmaceuticals
    const squareMedsRes = await request(app)
      .get(`/api/v1/medicines?supplierId=${square!._id}&limit=100`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(squareMedsRes.status).toBe(200);
    const squareMeds = squareMedsRes.body.data as Array<{ _id: string; name: string; manufacturer: string }>;
    expect(squareMeds.length).toBeGreaterThan(0);
    expect(squareMeds.every((m) => m.manufacturer.toLowerCase().includes('square'))).toBe(true);

    // Fetch a Beximco medicine (e.g., Napa Extend)
    const beximcoMedsRes = await request(app)
      .get(`/api/v1/medicines?supplierId=${beximco!._id}&limit=100`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(beximcoMedsRes.status).toBe(200);
    const beximcoMed = beximcoMedsRes.body.data[0];
    expect(beximcoMed).toBeDefined();
    expect(squareMeds.some((m) => m._id === beximcoMed._id)).toBe(false);

    // Trying to receive Beximco medicine under Square invoice MUST be rejected (400)
    const crossInv = await request(app)
      .post('/api/v1/purchases/invoices')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        supplierId: square!._id,
        items: [
          {
            medicineId: beximcoMed._id,
            batchNumber: 'CROSS-01',
            expiryDate: '2028-06-30',
            quantity: 10,
            purchasePrice: 1.5,
            sellingPrice: 2.0,
          },
        ],
      });
    expect(crossInv.status).toBe(400);

    // Trying to create a PO for Beximco medicine under Square MUST also be rejected (400)
    const crossPo = await request(app)
      .post('/api/v1/purchases/orders')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        supplierId: square!._id,
        items: [{ medicineId: beximcoMed._id, orderedQuantity: 20, expectedUnitCost: 1.5 }],
      });
    expect(crossPo.status).toBe(400);

    // Valid company-bound GRN with 100 paid + 25 bonus, TP ৳10, 10% trade disc -> lineSub ৳900, 125 stock units, effective cost ৳7.20
    const sqMed = squareMeds[0];
    const validGrn = await request(app)
      .post('/api/v1/purchases/invoices')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        supplierId: square!._id,
        supplierInvoiceRef: 'SQ-INV-9901',
        paidAmount: 400,
        paymentMethod: 'BANK',
        items: [
          {
            medicineId: sqMed._id,
            batchNumber: 'SQ-BONUS-01',
            expiryDate: '2028-12-31',
            quantity: 100,
            bonusQuantity: 25,
            purchasePrice: 10,
            discountPercent: 10,
            sellingPrice: 14,
          },
        ],
      });
    expect(validGrn.status).toBe(201);
    expect(validGrn.body.data.totalAmount).toBe(900);
    expect(validGrn.body.data.paidAmount).toBe(400);
    expect(validGrn.body.data.dueAmount).toBe(500);
    expect(validGrn.body.data.paymentStatus).toBe('PARTIAL');
    expect(validGrn.body.data.items[0].bonusQuantity).toBe(25);
    expect(validGrn.body.data.items[0].discountPercent).toBe(10);

    // Verify batch received 125 units (100 + 25 bonus) at effective cost ৳7.20
    const medDetail = await request(app)
      .get(`/api/v1/medicines/${sqMed._id}`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(medDetail.status).toBe(200);
    const createdBatch = medDetail.body.data.batches.find(
      (b: { batchNumber: string }) => b.batchNumber === 'SQ-BONUS-01'
    );
    expect(createdBatch).toBeDefined();
    expect(createdBatch.quantityReceived).toBe(125);
    expect(createdBatch.quantityRemaining).toBe(125);
    expect(createdBatch.purchasePrice).toBe(7.2);

    // Distributor cross-company mode explicitly allows receiving any brand
    const wholesalerGrn = await request(app)
      .post('/api/v1/purchases/invoices')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        supplierId: square!._id,
        allowCrossCompany: true,
        paidAmount: 15,
        items: [
          {
            medicineId: beximcoMed._id,
            batchNumber: 'WHOL-01',
            expiryDate: '2028-06-30',
            quantity: 10,
            purchasePrice: 1.5,
            sellingPrice: 2.0,
          },
        ],
      });
    expect(wholesalerGrn.status).toBe(201);
    expect(wholesalerGrn.body.data.paymentStatus).toBe('PAID');

    // Expired batch receiving MUST be rejected by default
    const expiredGrn = await request(app)
      .post('/api/v1/purchases/invoices')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        supplierId: square!._id,
        items: [
          {
            medicineId: sqMed._id,
            batchNumber: 'SQ-OLD-01',
            expiryDate: '2020-01-31',
            quantity: 10,
            purchasePrice: 5,
            sellingPrice: 8,
          },
        ],
      });
    expect(expiredGrn.status).toBe(400);

    // Real-POS Pack conversion metadata + roundOff + dueDate + last-rates lookup + company ledger
    const todayStr = new Date().toISOString().slice(0, 10);
    const packGrn = await request(app)
      .post('/api/v1/purchases/invoices')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        branchId: greenLifeMainBranch,
        supplierId: square!._id,
        supplierInvoiceRef: 'SQ-CHALLAN-77',
        receivedDate: todayStr,
        dueDate: '2026-12-31',
        purchaseType: 'CREDIT',
        roundOff: -0.4,
        paidAmount: 0,
        items: [
          {
            medicineId: sqMed._id,
            batchNumber: 'SQ-PACK-01',
            expiryDate: '2029-03-31',
            unitMode: 'PACK',
            packSize: 10,
            packQuantity: 5,
            packBonus: 1,
            quantity: 50,
            bonusQuantity: 10,
            purchasePrice: 4.81,
            discountPercent: 0,
            sellingPrice: 6.0,
            rackLocation: 'R-09',
          },
        ],
      });
    expect(packGrn.status).toBe(201);
    expect(packGrn.body.data.totalAmount).toBe(240.1); // 50 * 4.81 = 240.50 - 0.40 roundOff
    expect(packGrn.body.data.items[0].unitMode).toBe('PACK');
    expect(packGrn.body.data.items[0].packQuantity).toBe(5);

    const lastRates = await request(app)
      .get(`/api/v1/purchases/last-rates?supplierId=${square!._id}`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(lastRates.status).toBe(200);
    expect(lastRates.body.data[sqMed._id].purchasePrice).toBe(4.81);
    expect(lastRates.body.data[sqMed._id].batchNumber).toBe('SQ-PACK-01');

    const ledger = await request(app)
      .get(`/api/v1/purchases/suppliers/${square!._id}`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(ledger.status).toBe(200);
    expect(Array.isArray(ledger.body.data.invoices)).toBe(true);
    expect(Array.isArray(ledger.body.data.payments)).toBe(true);
    expect(Array.isArray(ledger.body.data.returns)).toBe(true);
  });

  it('syncs Bangladesh 22-company pharma catalog idempotently, serves company-wise stats, and preserves owner edits', async () => {
    const sync1 = await request(app)
      .post('/api/v1/medicines/sync-bd-catalog')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(sync1.status).toBe(200);
    expect(sync1.body.data.totalCompanies).toBeGreaterThanOrEqual(22);
    expect(sync1.body.data.totalMedicines).toBeGreaterThanOrEqual(170);

    // Calling sync a second time must be idempotent (0 duplicates added)
    const sync2 = await request(app)
      .post('/api/v1/medicines/sync-bd-catalog')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(sync2.status).toBe(200);
    expect(sync2.body.data.companiesCreated).toBe(0);
    expect(sync2.body.data.medicinesAdded).toBe(0);

    // Company-wise endpoint lists companies with medicineCount
    const compRes = await request(app)
      .get('/api/v1/medicines/companies')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(compRes.status).toBe(200);
    const companies = compRes.body.data as Array<{ _id: string; name: string; medicineCount: number }>;
    const navana = companies.find((c) => c.name.toLowerCase().includes('navana'));
    const aristopharma = companies.find((c) => c.name.toLowerCase().includes('aristopharma'));
    expect(navana).toBeDefined();
    expect(navana!.medicineCount).toBeGreaterThanOrEqual(10);
    expect(aristopharma).toBeDefined();
    expect(aristopharma!.medicineCount).toBeGreaterThanOrEqual(8);

    // Edit a Navana medicine and verify sync does NOT overwrite owner edits
    const navMeds = await request(app)
      .get(`/api/v1/medicines?supplierId=${navana!._id}&limit=50`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(navMeds.status).toBe(200);
    const targetMed = navMeds.body.data[0];

    const edited = await request(app)
      .patch(`/api/v1/medicines/${targetMed._id}`)
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({ sellingPrice: 99.5, rackLocation: 'OWNER-R1' });
    expect(edited.status).toBe(200);
    expect(edited.body.data.sellingPrice).toBe(99.5);
    expect(edited.body.data.rackLocation).toBe('OWNER-R1');

    // Re-sync must preserve owner's custom price & rack
    await request(app)
      .post('/api/v1/medicines/sync-bd-catalog')
      .set('Authorization', `Bearer ${greenLifeToken}`);
    const afterSync = await request(app)
      .get(`/api/v1/medicines/${targetMed._id}`)
      .set('Authorization', `Bearer ${greenLifeToken}`);
    expect(afterSync.body.data.sellingPrice).toBe(99.5);
    expect(afterSync.body.data.rackLocation).toBe('OWNER-R1');
  });

  it('enforces registration payment approval lockout, Super Admin verification/rejection, and 7-day automatic renewal reminder emails', async () => {
    // 1. Enable requireAdminApproval in platform settings
    const cfgRes = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ 'subscriptionConfig.requireAdminApproval': true });
    expect(cfgRes.status).toBe(200);

    // Public payment-config returns bKash/Nagad numbers & requireAdminApproval=true
    const payCfg = await request(app).get('/api/v1/auth/payment-config');
    expect(payCfg.status).toBe(200);
    expect(payCfg.body.data.requireAdminApproval).toBe(true);
    expect(payCfg.body.data.bkashNumber).toBeTruthy();

    // 2. New pharmacy registers on BASIC Monthly with a bKash TrxID
    const reg = await request(app).post('/api/v1/auth/register').send({
      pharmacyName: 'Dhaka Care Meds',
      ownerName: 'Tanvir Hasan',
      email: 'owner@dhakacare.com',
      password: 'Password@123',
      phone: '01755-334455',
      planCode: 'BASIC',
      billingCycle: 'MONTHLY',
      payment: {
        gateway: 'BKASH',
        payerAccount: '01755-334455',
        transactionId: 'BKX-WRONG-001',
      },
    });
    expect(reg.status).toBe(201);
    expect(reg.body.data.tenant.status).toBe('PENDING_APPROVAL');
    expect(reg.body.data.latestPayment.status).toBe('PENDING');
    expect(reg.body.data.latestPayment.amount).toBe(1490);
    expect(reg.body.data.latestPayment.gatewayTransactionId).toBe('BKX-WRONG-001');

    const dhakaToken = reg.body.data.accessToken;
    const dhakaTenantId = reg.body.data.tenant._id;

    // 3. Locked pharmacy CANNOT access operational APIs (403 TENANT_PENDING_APPROVAL)
    const blockedMeds = await request(app)
      .get('/api/v1/medicines')
      .set('Authorization', `Bearer ${dhakaToken}`);
    expect(blockedMeds.status).toBe(403);
    expect(blockedMeds.body.code).toBe('TENANT_PENDING_APPROVAL');

    // Locked pharmacy CANNOT bypass Super Admin via /subscription/checkout
    const bypassAttempt = await request(app)
      .post('/api/v1/tenant/subscription/checkout')
      .set('Authorization', `Bearer ${dhakaToken}`)
      .send({
        planCode: 'BASIC',
        billingCycle: 'MONTHLY',
        gateway: 'BKASH',
      });
    expect(bypassAttempt.status).toBe(403);

    // 4. Super Admin sees pending pharmacy + payment proof in overview & tenants list
    const adminOverview = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(adminOverview.status).toBe(200);
    const pendingRow = adminOverview.body.data.pendingApprovals.find(
      (t: { _id: string }) => t._id === dhakaTenantId
    );
    expect(pendingRow).toBeDefined();
    expect(pendingRow.latestPayment.gatewayTransactionId).toBe('BKX-WRONG-001');
    expect(pendingRow.latestPayment.amount).toBe(1490);

    // 5. Super Admin rejects incorrect TrxID -> payment FAILED, tenant stays PENDING_APPROVAL
    const rejectRes = await request(app)
      .post(`/api/v1/admin/tenants/${dhakaTenantId}/reject-payment`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ reason: 'TrxID not matched in bKash merchant log' });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.data.payment.status).toBe('FAILED');

    // Still locked after rejection
    const stillBlocked = await request(app)
      .get('/api/v1/medicines')
      .set('Authorization', `Bearer ${dhakaToken}`);
    expect(stillBlocked.status).toBe(403);

    // 6. Pharmacy owner resubmits valid TrxID via /tenant/subscription/submit-payment
    const resubmit = await request(app)
      .post('/api/v1/tenant/subscription/submit-payment')
      .set('Authorization', `Bearer ${dhakaToken}`)
      .send({
        planCode: 'BASIC',
        billingCycle: 'MONTHLY',
        gateway: 'BKASH',
        payerAccount: '01755-334455',
        gatewayTransactionId: 'BKX-VERIFIED-999',
      });
    expect(resubmit.status).toBe(201);
    expect(resubmit.body.data.payment.status).toBe('PENDING');
    expect(resubmit.body.data.payment.gatewayTransactionId).toBe('BKX-VERIFIED-999');

    // 7. Super Admin verifies payment & approves -> tenant becomes ACTIVE!
    const approveRes = await request(app)
      .post(`/api/v1/admin/tenants/${dhakaTenantId}/approve-payment`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ notes: 'Verified in bKash app' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.tenant.status).toBe('ACTIVE');
    expect(approveRes.body.data.payment.status).toBe('COMPLETED');

    // Operational API now unlocks with preloaded Bangladesh catalog!
    const unlockedMeds = await request(app)
      .get('/api/v1/medicines?limit=5')
      .set('Authorization', `Bearer ${dhakaToken}`);
    expect(unlockedMeds.status).toBe(200);
    expect(unlockedMeds.body.data.length).toBeGreaterThan(0);

    // 8. Simulate 5 days left before monthly renewal -> automatic 7-day email reminder triggers with exact amount
    const fiveDaysFromNow = new Date(Date.now() + 5 * 86400000);
    await Subscription.updateOne(
      { tenantId: dhakaTenantId, status: 'ACTIVE' },
      { $set: { currentPeriodEnd: fiveDaysFromNow, lastReminderSentAt: null } }
    );

    // Session payload reflects 7-day renewal banner info
    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${dhakaToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.renewalInfo.needsRenewalSoon).toBe(true);
    expect(meRes.body.data.renewalInfo.renewalAmount).toBe(1490);
    expect(meRes.body.data.renewalInfo.daysUntilExpiry).toBeLessThanOrEqual(6);

    // Super Admin overview exposes subscription start/expiry dates AND 7-day expiry notification
    const adminDash = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(adminDash.status).toBe(200);
    const expiryAlert = adminDash.body.data.upcomingRenewals.find(
      (r: { tenantId: string }) => r.tenantId === dhakaTenantId
    );
    expect(expiryAlert).toBeDefined();
    expect(expiryAlert.startDate).toBeTruthy();
    expect(expiryAlert.dueDate).toBeTruthy();
    expect(expiryAlert.daysLeft).toBeLessThanOrEqual(6);
    const activeRow = adminDash.body.data.activeSubscriptionsList.find(
      (s: { tenantId: string }) => s.tenantId === dhakaTenantId
    );
    expect(activeRow).toBeDefined();
    expect(activeRow.startDate).toBeTruthy();
    expect(activeRow.validUntil).toBeTruthy();

    // Cron / Super Admin reminder runner sends the 7-day email with amount 1490
    const sweep1 = await request(app)
      .post('/api/v1/admin/billing/run-reminders')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ reminderWindowDays: 7 });
    expect(sweep1.status).toBe(200);
    const dhakaEmail = sweep1.body.data.details.find(
      (d: { tenantId: string }) => d.tenantId === dhakaTenantId
    );
    expect(dhakaEmail).toBeDefined();
    expect(dhakaEmail.amount).toBe(1490);
    expect(dhakaEmail.action).toBe('RENEWAL_REMINDER');

    // Second sweep AND manual resend for same billing cycle MUST deduplicate (strictly once per cycle!)
    const sweep2 = await request(app)
      .post('/api/v1/admin/billing/run-reminders')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ reminderWindowDays: 7 });
    expect(sweep2.status).toBe(200);
    const duplicate = sweep2.body.data.details.find(
      (d: { tenantId: string }) => d.tenantId === dhakaTenantId
    );
    expect(duplicate).toBeUndefined();

    const manualResend = await request(app)
      .post('/api/v1/admin/billing/run-reminders')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ tenantId: dhakaTenantId });
    expect(manualResend.status).toBe(200);
    expect(manualResend.body.data.remindersSent).toBe(0);
    expect(manualResend.body.data.alreadySentCount).toBe(1);

    // Super Admin reminders endpoint lists upcoming renewal & EmailLog history
    const remQueue = await request(app)
      .get('/api/v1/admin/billing/reminders')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(remQueue.status).toBe(200);
    expect(
      remQueue.body.data.emailLogs.some(
        (log: { to: string; type: string; amount: number }) =>
          log.to === 'owner@dhakacare.com' && log.type === 'RENEWAL_REMINDER_7D' && log.amount === 1490
      )
    ).toBe(true);
  });

  it('keeps a paid pharmacy usable during the grace period, anchors early renewal, then locks after grace', async () => {
    const DAY = 86400000;
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@dhakacare.com', password: 'Password@123' });
    expect(login.status).toBe(200);
    const token = login.body.data.accessToken;
    const tenantId = login.body.data.tenant._id;

    // Super Admin grace period = 5 days
    const cfg = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ 'subscriptionConfig.gracePeriodDays': 5 });
    expect(cfg.status).toBe(200);

    // 1. Period ended 2 days ago -> GRACE: operations still allowed
    const twoDaysAgo = new Date(Date.now() - 2 * DAY);
    await Subscription.updateOne(
      { tenantId, status: 'ACTIVE' },
      { $set: { currentPeriodEnd: twoDaysAgo, lastReminderSentAt: null } }
    );
    const graceMeds = await request(app)
      .get('/api/v1/medicines?limit=1')
      .set('Authorization', `Bearer ${token}`);
    expect(graceMeds.status).toBe(200);

    const graceSub = await Subscription.findOne({ tenantId }).sort({ createdAt: -1 }).lean();
    expect(graceSub?.status).toBe('PAST_DUE');

    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.data.tenant.status).toBe('ACTIVE');
    expect(me.body.data.renewalInfo.inGracePeriod).toBe(true);
    expect(me.body.data.renewalInfo.graceDaysLeft).toBe(3);
    expect(me.body.data.renewalInfo.isExpired).toBe(false);

    // Reminder sweep sends a grace overdue notice (not a lock)
    const sweep = await request(app)
      .post('/api/v1/admin/billing/run-reminders')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ reminderWindowDays: 7 });
    expect(sweep.status).toBe(200);
    const notice = sweep.body.data.details.find((d: { tenantId: string }) => d.tenantId === tenantId);
    expect(notice?.action).toBe('GRACE_OVERDUE_NOTICE');

    // 2. Paying during grace keeps the original billing date (old end + 30 days)
    const renew = await request(app)
      .post(`/api/v1/admin/tenants/${tenantId}/approve-payment`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ notes: 'Paid during grace' });
    expect(renew.status).toBe(200);
    const renewedEnd = new Date(renew.body.data.subscription.currentPeriodEnd).getTime();
    expect(Math.abs(renewedEnd - (twoDaysAgo.getTime() + 30 * DAY))).toBeLessThan(5000);

    // 3. Period ended 6 days ago (grace 5) -> LOCKED with 402
    await Subscription.updateOne(
      { tenantId, status: 'ACTIVE' },
      { $set: { currentPeriodEnd: new Date(Date.now() - 6 * DAY) } }
    );
    const lockedMeds = await request(app)
      .get('/api/v1/medicines?limit=1')
      .set('Authorization', `Bearer ${token}`);
    expect(lockedMeds.status).toBe(402);
    const lockedSub = await Subscription.findOne({ tenantId }).sort({ createdAt: -1 }).lean();
    expect(lockedSub?.status).toBe('EXPIRED');

    // 4. Renewing after lock restarts from today
    const reactivate = await request(app)
      .post(`/api/v1/admin/tenants/${tenantId}/approve-payment`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ notes: 'Paid after lock' });
    expect(reactivate.status).toBe(200);
    const restartedEnd = new Date(reactivate.body.data.subscription.currentPeriodEnd).getTime();
    expect(Math.abs(restartedEnd - (Date.now() + 30 * DAY))).toBeLessThan(10000);
    const unlocked = await request(app)
      .get('/api/v1/medicines?limit=1')
      .set('Authorization', `Bearer ${token}`);
    expect(unlocked.status).toBe(200);
  });

  it('blocks unpaid instant checkout bypass, allows Super Admin live pricing updates, and supports forgot/reset password', async () => {
    // 1. With requireAdminApproval=true, an active tenant CANNOT bypass payment via /subscription/checkout
    const unpaidUpgrade = await request(app)
      .post('/api/v1/tenant/subscription/checkout')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .send({
        planCode: 'ENTERPRISE',
        billingCycle: 'MONTHLY',
        gateway: 'BKASH',
      });
    expect(unpaidUpgrade.status).toBe(403);
    expect(unpaidUpgrade.body.code).toBe('PAYMENT_APPROVAL_REQUIRED');

    // 2. Super Admin modifies BASIC plan pricing -> immediately reflected in public /auth/plans
    const plansRes = await request(app)
      .get('/api/v1/admin/plans')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(plansRes.status).toBe(200);
    const basicPlan = plansRes.body.data.find((p: { code: string }) => p.code === 'BASIC');
    expect(basicPlan).toBeDefined();

    const updatedPlan = await request(app)
      .patch(`/api/v1/admin/plans/${basicPlan._id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        monthlyPrice: 1990,
        yearlyPrice: 19900,
        tagline: 'Updated production pricing tier',
      });
    expect(updatedPlan.status).toBe(200);
    expect(updatedPlan.body.data.monthlyPrice).toBe(1990);

    const publicPlans = await request(app).get('/api/v1/auth/plans');
    expect(publicPlans.status).toBe(200);
    const publicBasic = publicPlans.body.data.find((p: { code: string }) => p.code === 'BASIC');
    expect(publicBasic.monthlyPrice).toBe(1990);
    expect(publicBasic.yearlyPrice).toBe(19900);

    // 3. Forgot password -> extract 6-digit code from EmailLog -> reset password -> login works with new password
    const forgotRes = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'owner@dhakacare.com' });
    expect(forgotRes.status).toBe(200);

    const resetLog = await EmailLog.findOne({
      to: 'owner@dhakacare.com',
      type: 'PASSWORD_RESET',
    })
      .sort({ sentAt: -1 })
      .lean();
    expect(resetLog).toBeDefined();
    const codeMatch = resetLog!.subject.match(/(\d{6})/);
    expect(codeMatch).toBeTruthy();
    const resetCode = codeMatch![1];

    // Wrong code must fail
    const badReset = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'owner@dhakacare.com',
      code: '000000',
      newPassword: 'NewStrongPassword@99',
    });
    expect(badReset.status).toBe(400);

    // Valid code resets password
    const okReset = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'owner@dhakacare.com',
      code: resetCode,
      newPassword: 'NewStrongPassword@99',
    });
    expect(okReset.status).toBe(200);

    // Old password rejected, new password succeeds
    const oldLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'owner@dhakacare.com',
      password: 'Password@123',
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'owner@dhakacare.com',
      password: 'NewStrongPassword@99',
    });
    expect(newLogin.status).toBe(200);
    expect(newLogin.body.data.accessToken).toBeTruthy();
  });

  it('holds POS sales as drafts without deducting stock, isolates per tenant, updates, and auto-clears on checkout', async () => {
    // Pick an in-stock medicine from GreenLife Main Branch
    const medsRes = await request(app)
      .get('/api/v1/medicines?limit=300&stockStatus=IN_STOCK')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .set('x-branch-id', greenLifeMainBranch);
    expect(medsRes.status).toBe(200);
    const stockedMed = medsRes.body.data.find(
      (m: { availableStock?: number }) => (m.availableStock || 0) >= 4
    );
    expect(stockedMed).toBeDefined();
    const stockBefore = stockedMed.availableStock;

    // 1. Save Draft (Hold Sale)
    const createDraft = await request(app)
      .post('/api/v1/sales/drafts')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .set('x-branch-id', greenLifeMainBranch)
      .send({
        branchId: greenLifeMainBranch,
        label: 'Counter 2 - Karim Uncle',
        cartDiscountPercent: 10,
        items: [{ medicineId: stockedMed._id, quantity: 2, unitPrice: 100, discountAmount: 0 }],
      });
    expect(createDraft.status).toBe(201);
    expect(createDraft.body.data.draftNumber).toMatch(/^DRF-/);
    expect(createDraft.body.data.subtotal).toBe(200);
    expect(createDraft.body.data.grandTotal).toBe(180);
    const draftId = createDraft.body.data._id;

    // Stock MUST NOT be deducted when holding a draft
    const medsAfterDraft = await request(app)
      .get('/api/v1/medicines?limit=300&stockStatus=IN_STOCK')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .set('x-branch-id', greenLifeMainBranch);
    const sameMed = medsAfterDraft.body.data.find((m: { _id: string }) => m._id === stockedMed._id);
    expect(sameMed.availableStock).toBe(stockBefore);

    // 2. Multi-tenant isolation: Lazz Care cannot see or delete GreenLife's draft
    const crossList = await request(app)
      .get('/api/v1/sales/drafts')
      .set('Authorization', `Bearer ${lazzCareToken}`);
    expect(crossList.status).toBe(200);
    expect(crossList.body.data.some((d: { _id: string }) => d._id === draftId)).toBe(false);

    const crossDelete = await request(app)
      .delete(`/api/v1/sales/drafts/${draftId}`)
      .set('Authorization', `Bearer ${lazzCareToken}`);
    expect(crossDelete.status).toBe(404);

    // 3. Update Draft quantity -> totals recompute server-side
    const updatedDraft = await request(app)
      .patch(`/api/v1/sales/drafts/${draftId}`)
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .set('x-branch-id', greenLifeMainBranch)
      .send({
        branchId: greenLifeMainBranch,
        label: 'Counter 2 - Updated',
        cartDiscountPercent: 0,
        items: [{ medicineId: stockedMed._id, quantity: 3, unitPrice: 100, discountAmount: 0 }],
      });
    expect(updatedDraft.status).toBe(200);
    expect(updatedDraft.body.data.grandTotal).toBe(300);

    // 4. Checkout with draftId -> completes sale & automatically removes draft
    const checkout = await request(app)
      .post('/api/v1/sales')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .set('x-branch-id', greenLifeMainBranch)
      .send({
        branchId: greenLifeMainBranch,
        draftId,
        items: [{ medicineId: stockedMed._id, quantity: 3, unitPrice: 100, discountAmount: 0 }],
        cartDiscountType: 'PERCENT',
        cartDiscountValue: 0,
        vatRate: 0,
        payments: [{ method: 'CASH', amount: 300, reference: '' }],
      });
    expect(checkout.status).toBe(201);

    const listAfterSale = await request(app)
      .get('/api/v1/sales/drafts')
      .set('Authorization', `Bearer ${greenLifeToken}`)
      .set('x-branch-id', greenLifeMainBranch);
    expect(listAfterSale.status).toBe(200);
    expect(listAfterSale.body.data.some((d: { _id: string }) => d._id === draftId)).toBe(false);
  });
});
