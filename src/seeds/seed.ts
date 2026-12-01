import { connectDatabase, disconnectDatabase } from '../config/database';
import { seedPlatformData } from './seedData';

async function run() {
  try {
    await connectDatabase();
    await seedPlatformData({ reset: true });
    console.log('[Seed] Done! Demo credentials:');
    console.log('  Super Admin : superadmin@pharmacookies.com / Admin@123');
    console.log('  Owner (Pro) : owner@greenlife.com / Password@123');
    console.log('  Manager     : manager@greenlife.com / Password@123');
    console.log('  Pharmacist  : pharmacist@greenlife.com / Password@123');
    console.log('  Cashier     : cashier@greenlife.com / Password@123');
    console.log('  Tenant 2    : owner@lazzcare.com / Password@123');
  } finally {
    await disconnectDatabase();
  }
}

run().catch((err) => {
  console.error('[Seed Error]', err);
  process.exit(1);
});
