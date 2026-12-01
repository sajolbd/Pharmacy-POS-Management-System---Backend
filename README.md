# PharmaCookies Cloud — Pharmacy POS & Management SaaS (Backend API)

Production-ready Node.js, Express.js, TypeScript, and MongoDB/Mongoose REST API powering the multi-tenant **Pharmacy POS & Management SaaS Platform**.

- **Production API:** https://pharmacookies-backend.vercel.app/
- **API Health:** https://pharmacookies-backend.vercel.app/api/health
- **OpenAPI Docs:** https://pharmacookies-backend.vercel.app/api/docs
- **Frontend App:** https://pharmacookies.vercel.app/

## Features

- **Strict Multi-Tenant Isolation**: Server-enforced `tenantId` scoping across middleware and queries with rotating JWT refresh tokens and custom RBAC permissions.
- **SaaS Super Admin & Subscriptions**: Configurable plans (Free, Basic, Professional, Enterprise), quotas, feature flags, MRR/ARR analytics, promo codes, and bKash/Nagad/SSLCommerz payment tracking.
- **Pharmacy POS & FEFO Inventory**: Automatic First-Expired-First-Out batch deduction, expired-batch protection, split payments, idempotent invoice creation, sales returns, and inter-branch stock transfers.
- **Company-Bound Purchasing (GRN)**: Pharmaceutical Company ↔ Medicine enforcement, Pack/Piece conversion, bonus quantity + effective COGS calculation, per-line trade discounts, Purchase Orders, Debit Notes, last purchase rate memory, and supplier ledgers.
- **OpenAPI Docs & Integration Tests**: Interactive Swagger docs at `/api/docs` and Vitest + Supertest integration suite.

## Getting Started

1. Copy `.env.example` to `.env` and fill in your MongoDB URI, JWT secrets, and `CORS_ORIGIN`:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies and start in development mode:
   ```bash
   npm install
   npm run dev
   ```
3. Build & run in production:
   ```bash
   npm run build
   npm start
   ```
4. Run integration tests:
   ```bash
   npm test
   ```
