import { Medicine } from '../models/Medicine';
import { ISupplier, Supplier } from '../models/Purchase';

function coreName(raw: string): string {
  return raw
    .replace(
      /\b(pharmaceuticals?|pharma|ltd\.?|limited|plc|laboratories|labs|enterprise|inc\.?)\b/gi,
      ''
    )
    .trim()
    .toLowerCase();
}

/**
 * Safely links medicines lacking `supplierId` to their matching Pharmaceutical Company
 * (`Supplier`) within the same tenant. Never overwrites existing links or deletes user data.
 */
export async function syncMedicineCompanyLinks(): Promise<{ linked: number; createdSuppliers: number }> {
  const meds = await Medicine.find({
    $or: [{ supplierId: { $exists: false } }, { supplierId: null }],
    isActive: true,
  });

  let linked = 0;
  let createdSuppliers = 0;
  const tenantSuppliersCache = new Map<string, ISupplier[]>();

  for (const med of meds) {
    const mfg = (med.manufacturer || '').trim();
    if (!mfg) continue;
    const core = coreName(mfg);
    const tenantKey = med.tenantId.toString();
    let suppliers = tenantSuppliersCache.get(tenantKey);
    if (!suppliers) {
      suppliers = await Supplier.find({ tenantId: med.tenantId });
      tenantSuppliersCache.set(tenantKey, suppliers);
    }

    let match = suppliers.find((s) => {
      const sCore = coreName(s.name);
      return sCore && core && (sCore.startsWith(core) || core.startsWith(sCore));
    });

    if (!match) {
      match = await Supplier.create({
        tenantId: med.tenantId,
        name: mfg,
        contactPerson: 'Company Sales Desk',
        phone: '+880 1700-000000',
        address: 'Dhaka, Bangladesh',
        paymentTermsDays: 30,
        outstandingBalance: 0,
        totalPurchased: 0,
      });
      suppliers.push(match);
      createdSuppliers += 1;
    }

    med.supplierId = match._id as typeof med.supplierId;
    med.manufacturer = match.name;
    await med.save();
    linked += 1;
  }

  if (linked > 0) {
    console.log(
      `[LinkCompanies] Linked ${linked} medicines to their companies (${createdSuppliers} company records auto-created).`
    );
  }
  return { linked, createdSuppliers };
}
