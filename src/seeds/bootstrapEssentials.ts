import bcrypt from 'bcryptjs';
import { SYSTEM_ROLE_KEYS } from '../config/permissions';
import { User } from '../models/Identity';
import { PlatformSetting } from '../models/Platform';
import { ensureDefaultPlans } from '../services/subscriptionService';

export async function ensurePlatformEssentials(): Promise<void> {
  await ensureDefaultPlans();

  await PlatformSetting.findOneAndUpdate(
    { key: 'default' },
    { $setOnInsert: { key: 'default' } },
    { upsert: true, new: true }
  );

  const existingSuperAdmin = await User.findOne({ isSuperAdmin: true }).lean();
  if (!existingSuperAdmin) {
    const adminHash = await bcrypt.hash('Admin@123', 10);
    await User.create({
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
  }
}
