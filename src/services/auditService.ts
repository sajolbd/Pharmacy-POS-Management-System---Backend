import { Request } from 'express';
import { Types } from 'mongoose';
import { AuditLog } from '../models/Platform';

export interface AuditInput {
  tenantId?: Types.ObjectId | null;
  branchId?: Types.ObjectId | null;
  req?: Request;
  actor?: {
    id?: Types.ObjectId;
    email: string;
    name: string;
    role: string;
  };
  module: string;
  action: string;
  entityType: string;
  entityId?: string | Types.ObjectId;
  summary: string;
  metadata?: Record<string, unknown>;
}

export async function recordAuditLog(input: AuditInput): Promise<void> {
  try {
    const actor = input.actor || {
      id: input.req?.auth?.userId,
      email: input.req?.auth?.email || 'system@pharmacookies.com',
      name: input.req?.auth?.name || 'System',
      role: input.req?.auth?.roleKey || 'SYSTEM',
    };

    const tenantId =
      input.tenantId !== undefined ? input.tenantId : (input.req?.tenantId ?? null);

    await AuditLog.create({
      tenantId,
      branchId: input.branchId ?? null,
      actorId: actor.id,
      actorEmail: actor.email,
      actorName: actor.name,
      actorRole: actor.role,
      module: input.module,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ? input.entityId.toString() : undefined,
      summary: input.summary,
      metadata: input.metadata || {},
      ipAddress: input.req?.ip || input.req?.socket?.remoteAddress || '',
    });
  } catch (error) {
    console.error('[AuditLog] Failed to persist audit log:', error);
  }
}
