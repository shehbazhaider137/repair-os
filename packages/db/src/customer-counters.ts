import { lockCustomers } from './locks';
import type { ScopedTx } from './tenant';

/**
 * Keeps `customers.openTicketCount` and `lastVisitAt` equal to the tickets (non-closed count, latest createdAt).
 * Called in the same transaction as every ticket write that can change them. Does not bump `version`
 * (that is for edits of the customer record itself).
 *
 * M1: the customer rows are locked first (callers normally hold them already: lock order in ./locks.ts), in a separate statement, so the recount (a new statement, i.e. a new
 * READ COMMITTED snapshot) sees the ticket changes of any transaction that held the lock before: two tickets of one
 * customer closing at the same time can no longer both count the other as still open.
 */
export async function refreshCustomerCounters(tx: ScopedTx, customerIds: Iterable<string>, opts: { locked?: boolean } = {}): Promise<void> {
  const unique = [...new Set(customerIds)].sort();
  if (!unique.length) return;
  // PERF-11: `locked` = this transaction already holds every one of these rows FOR UPDATE (taken in an earlier
  // statement, or inserted by it), so the recount below is already a statement after the lock.
  if (!opts.locked) await lockCustomers(tx, unique);
  // Sprint 8 (PERF-10): one statement for all of them (was one per customer; an import chunk touches up to 100).
  await tx.$executeRaw`
    UPDATE "customers" c SET
      "openTicketCount" = (SELECT count(*)::int FROM "tickets" t WHERE t."shopId" = c."shopId" AND t."customerId" = c."id" AND t."statusCategory" <> 'CLOSED'),
      "lastVisitAt" = (SELECT max(t."createdAt") FROM "tickets" t WHERE t."shopId" = c."shopId" AND t."customerId" = c."id")
    WHERE c."id" = ANY(${unique}::text[]) AND c."shopId" = app_current_shop_id()`;
}
