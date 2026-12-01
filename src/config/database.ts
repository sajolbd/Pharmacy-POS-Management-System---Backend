import mongoose, { ClientSession } from 'mongoose';
import { env } from './env';

let memoryServer: { stop: () => Promise<boolean>; getUri: () => string } | null = null;
let supportsTransactionsCache: boolean | null = null;
let usingMemoryDb = false;
let connectPromise: Promise<void> | null = null;

export function isUsingMemoryDb(): boolean {
  return usingMemoryDb;
}

async function startEmbeddedMongo(): Promise<string> {
  const pkgName = 'mongodb-memory-server';
  const mod = (await import(pkgName)) as {
    MongoMemoryServer: { create: () => Promise<{ stop: () => Promise<boolean>; getUri: () => string }> };
  };
  const mongod = await mod.MongoMemoryServer.create();
  memoryServer = mongod;
  usingMemoryDb = true;
  const uri = mongod.getUri();
  console.log(`[DB] Connected to embedded MongoDB at ${uri}`);
  return uri;
}

async function connectInternal(): Promise<void> {
  if (mongoose.connection.readyState === 1) return;

  if (env.USE_MEMORY_DB) {
    const uri = await startEmbeddedMongo();
    await mongoose.connect(uri, { maxPoolSize: 10, serverSelectionTimeoutMS: 10000 });
    supportsTransactionsCache = null;
    return;
  }

  const isLocalUri =
    env.MONGODB_URI.includes('127.0.0.1') || env.MONGODB_URI.includes('localhost');
  const timeoutMs = process.env.VERCEL
    ? 7000
    : isLocalUri && env.NODE_ENV === 'development'
      ? 3000
      : 15000;

  try {
    await mongoose.connect(env.MONGODB_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: timeoutMs,
      connectTimeoutMS: timeoutMs,
    });
    usingMemoryDb = false;
    supportsTransactionsCache = null;
    console.log(
      `[DB] Connected to MongoDB (${mongoose.connection.host} / db: ${mongoose.connection.name})`
    );
  } catch (err) {
    if (env.NODE_ENV === 'development' && !process.env.VERCEL) {
      console.warn(
        '[DB] Could not reach configured MongoDB instance. Falling back automatically to embedded MongoDB...'
      );
      const uri = await startEmbeddedMongo();
      await mongoose.connect(uri, { maxPoolSize: 10, serverSelectionTimeoutMS: 10000 });
      supportsTransactionsCache = null;
      return;
    }
    throw err;
  }
}

export async function connectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) return;
  if (!connectPromise) {
    connectPromise = connectInternal().finally(() => {
      connectPromise = null;
    });
  }
  return connectPromise;
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
  usingMemoryDb = false;
  supportsTransactionsCache = null;
}

export async function supportsTransactions(): Promise<boolean> {
  if (supportsTransactionsCache !== null) return supportsTransactionsCache;
  try {
    const admin = mongoose.connection.db?.admin();
    if (!admin) return false;
    const hello = await admin.command({ hello: 1 });
    supportsTransactionsCache = Boolean(hello.setName || hello.msg === 'isdbgrid');
    return supportsTransactionsCache;
  } catch {
    supportsTransactionsCache = false;
    return false;
  }
}

export async function runInTransaction<T>(
  operation: (session: ClientSession | null) => Promise<T>
): Promise<T> {
  const canTransact = await supportsTransactions();
  if (!canTransact) {
    return operation(null);
  }

  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await operation(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
