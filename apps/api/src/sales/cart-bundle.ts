/**
 * PERF-11: the reads of `buildSale` (preview and checkout) after the tax rates, in ONE statement (was 9 to 13: the
 * tickets, their lines, statuses, invoices, deposits, approved quote revisions, accessories, devices, technicians,
 * depositors, products, services, stock sums, the inventory setting and the sale's customer).
 *
 * Same filters as the Prisma reads it replaces; everything is limited to the transaction's shop
 * (`app_current_shop_id()`) and RLS applies. Rows come back as `row_to_json` and are turned into Prisma rows by
 * `fromJsonRow`; orders that matter are the same as before (lines by position, createdAt, id; revisions by number
 * descending; accessories by createdAt).
 */
import type { ScopedTx } from '@repairos/db';

interface UserCols {
  userId: string;
  name: string | null;
  status: string | null;
}

export interface CartBundleRow {
  tickets: Record<string, unknown>[];
  items: Record<string, unknown>[];
  statuses: { id: string; name: string }[];
  invoices: { id: string; numberDisplay: string }[];
  deposits: Record<string, unknown>[];
  approved: Record<string, unknown>[];
  accessories: { ticketId: string; code: string }[];
  devices: { id: string; brand: string; model: string }[];
  /** User refs of the tickets' assignees and of every DEPOSIT payment's creator. */
  users: UserCols[];
  products: Record<string, unknown>[];
  services: Record<string, unknown>[];
  levels: { productId: string; onHand: number }[];
  preventNegativeStock: boolean | null;
  /** The sale's customer: the first found ticket's (input order), else `customerId`; null when none or not found. */
  customer: Record<string, unknown> | null;
  customerId: string | null;
}

export async function cartBundle(
  tx: ScopedTx,
  input: { ticketIds: string[]; productIds: string[]; serviceIds: string[]; customerId: string | null },
): Promise<CartBundleRow> {
  const [r] = await tx.$queryRaw<CartBundleRow[]>`
    WITH tk AS (
      SELECT t.*, u."ord" FROM unnest(${input.ticketIds}::text[]) WITH ORDINALITY u("id", "ord")
        JOIN "tickets" t ON t."shopId" = app_current_shop_id() AND t."id" = u."id"
    ), cust AS (
      SELECT COALESCE((SELECT tk."customerId" FROM tk ORDER BY tk."ord" LIMIT 1), ${input.customerId}::text) AS "id"
    )
    SELECT
      (SELECT coalesce(json_agg(row_to_json(t)), '[]'::json)
         FROM "tickets" t WHERE t."shopId" = app_current_shop_id() AND t."id" IN (SELECT "id" FROM tk)) AS "tickets",
      (SELECT coalesce(json_agg(row_to_json(i) ORDER BY i."position", i."createdAt", i."id"), '[]'::json)
         FROM "ticket_items" i WHERE i."shopId" = app_current_shop_id() AND i."ticketId" IN (SELECT "id" FROM tk)) AS "items",
      (SELECT coalesce(json_agg(json_build_object('id', s."id", 'name', s."name")), '[]'::json)
         FROM "ticket_statuses" s WHERE s."shopId" = app_current_shop_id() AND s."id" IN (SELECT "statusId" FROM tk)) AS "statuses",
      (SELECT coalesce(json_agg(json_build_object('id', v."id", 'numberDisplay', v."numberDisplay")), '[]'::json)
         FROM "invoices" v WHERE v."shopId" = app_current_shop_id() AND v."id" IN (SELECT "invoiceId" FROM tk)) AS "invoices",
      (SELECT coalesce(json_agg(row_to_json(p)), '[]'::json)
         FROM "payments" p
        WHERE p."shopId" = app_current_shop_id() AND p."ticketId" IN (SELECT "id" FROM tk) AND p."kind" IN ('DEPOSIT', 'DEPOSIT_RETURN')) AS "deposits",
      (SELECT coalesce(json_agg(row_to_json(q) ORDER BY q."number" DESC), '[]'::json)
         FROM "quote_revisions" q WHERE q."shopId" = app_current_shop_id() AND q."ticketId" IN (SELECT "id" FROM tk) AND q."state" = 'APPROVED') AS "approved",
      (SELECT coalesce(json_agg(json_build_object('ticketId', a."ticketId", 'code', a."code") ORDER BY a."createdAt"), '[]'::json)
         FROM "ticket_accessories" a WHERE a."shopId" = app_current_shop_id() AND a."ticketId" IN (SELECT "id" FROM tk)) AS "accessories",
      (SELECT coalesce(json_agg(json_build_object('id', d."id", 'brand', d."brand", 'model', d."model")), '[]'::json)
         FROM "devices" d WHERE d."shopId" = app_current_shop_id() AND d."id" IN (SELECT "deviceId" FROM tk)) AS "devices",
      (SELECT coalesce(json_agg(json_build_object('userId', x."uid", 'name', u."name", 'status', m."status")), '[]'::json)
         FROM (SELECT tk."assigneeUserId" AS "uid" FROM tk
               UNION SELECT p."createdByUserId" FROM "payments" p
                      WHERE p."shopId" = app_current_shop_id() AND p."ticketId" IN (SELECT "id" FROM tk) AND p."kind" = 'DEPOSIT') x
         LEFT JOIN "memberships" m ON m."shopId" = app_current_shop_id() AND m."userId" = x."uid"
         LEFT JOIN "users" u ON u."id" = m."userId"
        WHERE x."uid" IS NOT NULL) AS "users",
      (SELECT coalesce(json_agg(row_to_json(pr)), '[]'::json)
         FROM "products" pr
        WHERE pr."shopId" = app_current_shop_id()
          -- A UNION of the ids, not an OR of two conditions: the OR scanned every product of the shop per cart read.
          AND pr."id" IN (SELECT unnest(${input.productIds}::text[])
                          UNION SELECT i."productId" FROM "ticket_items" i
                                 WHERE i."shopId" = app_current_shop_id() AND i."ticketId" IN (SELECT "id" FROM tk))) AS "products",
      (SELECT coalesce(json_agg(row_to_json(sv)), '[]'::json)
         FROM "services" sv WHERE sv."shopId" = app_current_shop_id() AND sv."id" = ANY(${input.serviceIds}::text[])) AS "services",
      (SELECT coalesce(json_agg(json_build_object('productId', g."productId", 'onHand', g."onHand")), '[]'::json)
         FROM (SELECT sl."productId", sum(sl."onHand")::int AS "onHand" FROM "stock_levels" sl
                WHERE sl."shopId" = app_current_shop_id()
                  AND sl."productId" IN (SELECT unnest(${input.productIds}::text[])
                                         UNION SELECT i."productId" FROM "ticket_items" i
                                                WHERE i."shopId" = app_current_shop_id() AND i."ticketId" IN (SELECT "id" FROM tk))
                GROUP BY sl."productId") g) AS "levels",
      (SELECT st."preventNegativeStock" FROM "shop_inventory_settings" st WHERE st."shopId" = app_current_shop_id()) AS "preventNegativeStock",
      (SELECT row_to_json(c) FROM "customers" c WHERE c."shopId" = app_current_shop_id() AND c."id" = (SELECT "id" FROM cust)) AS "customer",
      (SELECT "id" FROM cust) AS "customerId"`;
  return r!;
}
