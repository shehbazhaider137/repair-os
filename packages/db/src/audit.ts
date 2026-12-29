/**
 * Audit rows (moved from apps/api/src/common/audit.ts in Sprint 8, PERF-10, so the worker's import runner writes the
 * same rows; the API re-exports them). Entity types come from contracts `AUDIT_ACTION_META`.
 */
import { Prisma } from '@prisma/client';
import { AUDIT_ACTION_META, type AuditAction } from '@repairos/contracts';
import type { ScopedTx } from './tenant';

export type AuditValues = Record<string, unknown>;

export interface AuditEvent {
  shopId: string;
  /** null = "System" */
  actorUserId: string | null;
  action: AuditAction;
  entityId: string;
  before?: AuditValues | null;
  after?: AuditValues | null;
}

/** JSON-safe copy: Dates become ISO strings, undefined keys are dropped. */
function toJson(values: AuditValues | null | undefined): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (!values) return Prisma.JsonNull;
  return JSON.parse(JSON.stringify(values)) as Prisma.InputJsonValue;
}

/**
 * Writes one audit event. Always call it with the transaction client of the change it records, so the event
 * commits or rolls back with it. Never pass tokens, token hashes, passwords or session ids.
 */
export async function writeAudit(tx: ScopedTx, e: AuditEvent): Promise<void> {
  await tx.auditLog.create({
    data: {
      shopId: e.shopId,
      actorUserId: e.actorUserId,
      action: e.action,
      entityType: AUDIT_ACTION_META[e.action].entityType,
      entityId: e.entityId,
      before: toJson(e.before),
      after: toJson(e.after),
    },
  });
}

/** Several audit events in one INSERT (bulk writes such as the product CSV import). Same rules as `writeAudit`. */
export async function writeAudits(tx: ScopedTx, events: readonly AuditEvent[]): Promise<void> {
  if (events.length === 0) return;
  await tx.auditLog.createMany({
    data: events.map((e) => ({
      shopId: e.shopId,
      actorUserId: e.actorUserId,
      action: e.action,
      entityType: AUDIT_ACTION_META[e.action].entityType,
      entityId: e.entityId,
      before: toJson(e.before),
      after: toJson(e.after),
    })),
  });
}
