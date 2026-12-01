import { ClientSession, Types } from 'mongoose';
import { SequenceCounter } from '../models/Platform';

export async function nextSequenceNumber(
  tenantScope: Types.ObjectId | 'PLATFORM',
  prefix: string,
  padLength = 5,
  session?: ClientSession | null
): Promise<string> {
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  const scopeKey =
    tenantScope === 'PLATFORM'
      ? `PLATFORM:${prefix}`
      : `${tenantScope.toString()}:${prefix}:${ym}`;

  const doc = await SequenceCounter.findOneAndUpdate(
    { scopeKey },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: session || undefined }
  ).lean();

  const seqNum = String(doc?.seq ?? 1).padStart(padLength, '0');
  if (tenantScope === 'PLATFORM') {
    return `${prefix}-${seqNum}`;
  }
  return `${prefix}-${ym}-${seqNum}`;
}
