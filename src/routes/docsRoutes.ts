import { Router } from 'express';

const router = Router();

export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'PharmaCookies Multi-Tenant SaaS Pharmacy POS API',
    version: '1.0.0',
    description:
      'Production-ready Multi-Tenant SaaS Pharmacy POS & Management Platform REST API with strict JWT + tenantId isolation, FEFO inventory engine, SaaS billing (bKash/Nagad/SSLCommerz), and RBAC.',
  },
  servers: [
    { url: 'https://pharmacookies-backend.vercel.app/api/v1', description: 'Production API v1 (Vercel)' },
    { url: '/api/v1', description: 'Current Host API v1' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/auth/register': { post: { tags: ['Auth'], summary: 'Register new pharmacy owner & tenant' } },
    '/auth/login': { post: { tags: ['Auth'], summary: 'Sign in with email & password (JWT + Refresh)' } },
    '/auth/refresh': { post: { tags: ['Auth'], summary: 'Rotate refresh token & issue new access token' } },
    '/auth/me': { get: { tags: ['Auth'], summary: 'Get authenticated user, tenant, plan, and branches' } },
    '/admin/overview': { get: { tags: ['Super Admin'], summary: 'SaaS MRR, ARR, churn, revenue & tenant analytics' } },
    '/admin/tenants': { get: { tags: ['Super Admin'], summary: 'List & manage all pharmacy tenants' } },
    '/admin/plans': { get: { tags: ['Super Admin'], summary: 'Configure Free, Basic, Pro & Enterprise plans' } },
    '/admin/payments': { get: { tags: ['Super Admin'], summary: 'Manage subscription payments & refunds' } },
    '/admin/announcements': { get: { tags: ['Super Admin'], summary: 'Manage platform-wide announcements' } },
    '/admin/settings': { get: { tags: ['Super Admin'], summary: 'Platform branding, gateways, security & monitoring' } },
    '/tenant/onboarding': { post: { tags: ['Tenant'], summary: 'Complete pharmacy onboarding wizard' } },
    '/tenant/subscription/checkout': { post: { tags: ['Subscription'], summary: 'Idempotent upgrade/renew via bKash, Nagad, SSLCommerz' } },
    '/tenant/branches': { get: { tags: ['Tenant'], summary: 'Multi-branch CRUD with plan quota enforcement' } },
    '/tenant/roles': { get: { tags: ['Tenant'], summary: 'System & custom RBAC roles management' } },
    '/tenant/users': { get: { tags: ['Tenant'], summary: 'Pharmacy staff management with branch scoping' } },
    '/medicines': { get: { tags: ['Medicines'], summary: 'Medicine catalog CRUD with real-time branch stock' } },
    '/medicines/barcode/{code}': { get: { tags: ['Medicines'], summary: 'Fast barcode lookup with FEFO preview' } },
    '/inventory/batches': { get: { tags: ['Inventory'], summary: 'Batch & expiry tracking' } },
    '/inventory/adjust': { post: { tags: ['Inventory'], summary: 'Stock adjustments & expired write-offs' } },
    '/inventory/transfers': { post: { tags: ['Inventory'], summary: 'Atomic inter-branch stock transfers' } },
    '/purchases/suppliers': { get: { tags: ['Purchases'], summary: 'Supplier CRUD & outstanding balances' } },
    '/purchases/orders': { get: { tags: ['Purchases'], summary: 'Purchase orders workflow' } },
    '/purchases/invoices': { post: { tags: ['Purchases'], summary: 'Batch-wise goods receiving & supplier payable update' } },
    '/purchases/returns': { post: { tags: ['Purchases'], summary: 'Purchase return with batch stock deduction' } },
    '/sales': { post: { tags: ['POS & Sales'], summary: 'Idempotent FEFO POS checkout with split payments & VAT' } },
    '/sales/{id}/return': { post: { tags: ['POS & Sales'], summary: 'Sales return, FEFO restock & refund' } },
    '/customers': { get: { tags: ['Customers & Rx'], summary: 'Customers, due payments & loyalty points' } },
    '/customers/prescriptions': { post: { tags: ['Customers & Rx'], summary: 'Prescription records & uploads' } },
    '/finance/expenses': { get: { tags: ['Finance'], summary: 'Daily expenses & categories' } },
    '/finance/register/open': { post: { tags: ['Finance'], summary: 'Cash register shift open/in-out/close' } },
    '/reports/dashboard': { get: { tags: ['Reports'], summary: 'Pharmacy overview KPIs & analytics' } },
    '/reports/profit-loss': { get: { tags: ['Reports'], summary: 'Profit & Loss statement' } },
    '/reports/branches': { get: { tags: ['Reports'], summary: 'Branch performance analytics' } },
  },
};

router.get('/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});

router.get('/', (_req, res) => {
  res.json({
    success: true,
    message: 'PharmaCookies Multi-Tenant SaaS Pharmacy POS API Documentation',
    openApiJsonUrl: '/api/docs/openapi.json',
    endpointsCount: Object.keys(openApiSpec.paths).length,
    spec: openApiSpec,
  });
});

export default router;
