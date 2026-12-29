/**
 * PERF-11: everything `invoiceDetail` reads, in ONE statement (was about 23: the invoice, its lines, payments, credit
 * notes, stock movements and product names, emails, the customer's erasure, the lines' tickets with devices and the
 * COLLECTED statuses, sessions and registers, refund lines, deposits applied, user names and the version counts).
 *
 * Same filters and orders as the Prisma reads it replaces; every subquery is limited to the invoice's shop, which is the
 * transaction's (`i."shopId" = app_current_shop_id()`), and RLS applies to all of them. Rows come back as
 * `row_to_json` (turned into Prisma rows by `fromJsonRow`) or as JSON objects with times formatted as `toISOString()`.
 */
import type { ScopedTx } from '@repairos/db';
import { notFound } from '../common/errors';

interface UserCols {
  userId: string;
  name: string | null;
  status: string | null;
}

export interface InvoiceBundleRow {
  invoice: Record<string, unknown>;
  lines: Record<string, unknown>[];
  payments: Record<string, unknown>[];
  refunds: Record<string, unknown>[];
  /** Payments of the invoice's tickets: DEPOSIT, made by the time it was issued (the deposits applied). */
  deposits: Record<string, unknown>[];
  movements: { productId: string; productName: string | null; quantity: number; kind: string; refundId: string | null }[];
  messages: { id: string; to: string | null; status: string; createdAt: string }[];
  customerErased: boolean;
  /** The invoice's tickets (any order; the detail orders them by line position). */
  tickets: { id: string; number: number; closedAt: string | null; collected: boolean; brand: string | null; model: string | null }[];
  sessions: { id: string; number: number; registerId: string; status: string; registerName: string | null }[];
  registerName: string | null;
  refundLines: { invoiceLineId: string; quantity: number; netMinor: number; taxMinor: number; totalMinor: number }[];
  /** User refs of every user the detail names (creator, voider, credit notes, payments, deposits). */
  users: UserCols[];
}

/** to_char format of `toISOString()` (bound as a parameter). */
const TS = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

export async function invoiceBundle(tx: ScopedTx, invoiceId: string): Promise<InvoiceBundleRow> {
  const [r] = await tx.$queryRaw<InvoiceBundleRow[]>`
    WITH tk AS (
      SELECT DISTINCT l."ticketId" AS "id" FROM "invoice_lines" l
       WHERE l."shopId" = app_current_shop_id() AND l."invoiceId" = ${invoiceId} AND l."ticketId" IS NOT NULL
    )
    SELECT
      row_to_json(i) AS "invoice",
      (SELECT coalesce(json_agg(row_to_json(l) ORDER BY l."position"), '[]'::json)
         FROM "invoice_lines" l WHERE l."shopId" = i."shopId" AND l."invoiceId" = i."id") AS "lines",
      (SELECT coalesce(json_agg(row_to_json(p) ORDER BY p."createdAt", p."id"), '[]'::json)
         FROM "payments" p WHERE p."shopId" = i."shopId" AND p."invoiceId" = i."id") AS "payments",
      (SELECT coalesce(json_agg(row_to_json(rf) ORDER BY rf."createdAt", rf."id"), '[]'::json)
         FROM "refunds" rf WHERE rf."shopId" = i."shopId" AND rf."invoiceId" = i."id") AS "refunds",
      (SELECT coalesce(json_agg(row_to_json(dp) ORDER BY dp."createdAt", dp."id"), '[]'::json)
         FROM "payments" dp
        WHERE dp."shopId" = i."shopId" AND dp."ticketId" IN (SELECT "id" FROM tk) AND dp."kind" = 'DEPOSIT' AND dp."createdAt" <= i."issuedAt") AS "deposits",
      (SELECT coalesce(json_agg(json_build_object('productId', sm."productId", 'productName', pr."name", 'quantity', sm."quantity",
                                                  'kind', sm."kind", 'refundId', sm."refundId") ORDER BY sm."seq"), '[]'::json)
         FROM "stock_movements" sm
         LEFT JOIN "products" pr ON pr."shopId" = sm."shopId" AND pr."id" = sm."productId"
        WHERE sm."shopId" = i."shopId" AND sm."invoiceId" = i."id") AS "movements",
      (SELECT coalesce(json_agg(json_build_object('id', m."id", 'to', m."to", 'status', m."status",
                                                  'createdAt', to_char(m."createdAt", ${TS}::text)) ORDER BY m."createdAt", m."id"), '[]'::json)
         FROM "messages" m WHERE m."shopId" = i."shopId" AND m."invoiceId" = i."id") AS "messages",
      COALESCE((SELECT c."erasedAt" IS NOT NULL FROM "customers" c WHERE c."shopId" = i."shopId" AND c."id" = i."customerId"), false) AS "customerErased",
      (SELECT coalesce(json_agg(json_build_object('id', t."id", 'number', t."number",
                                                  'closedAt', to_char(t."closedAt", ${TS}::text),
                                                  'collected', COALESCE(s."systemRole" = 'COLLECTED', false), 'brand', d."brand", 'model', d."model")), '[]'::json)
         FROM "tickets" t
         LEFT JOIN "ticket_statuses" s ON s."shopId" = t."shopId" AND s."id" = t."statusId"
         LEFT JOIN "devices" d ON d."shopId" = t."shopId" AND d."id" = t."deviceId"
        WHERE t."shopId" = i."shopId" AND t."id" IN (SELECT "id" FROM tk)) AS "tickets",
      (SELECT coalesce(json_agg(json_build_object('id', rs."id", 'number', rs."number", 'registerId', rs."registerId", 'status', rs."status",
                                                  'registerName', rg."name")), '[]'::json)
         FROM "register_sessions" rs
         LEFT JOIN "registers" rg ON rg."shopId" = rs."shopId" AND rg."id" = rs."registerId"
        WHERE rs."shopId" = i."shopId"
          AND rs."id" IN (SELECT i."sessionId" UNION SELECT p."sessionId" FROM "payments" p WHERE p."shopId" = i."shopId" AND p."invoiceId" = i."id")) AS "sessions",
      (SELECT rg."name" FROM "registers" rg WHERE rg."shopId" = i."shopId" AND rg."id" = i."registerId") AS "registerName",
      (SELECT coalesce(json_agg(json_build_object('invoiceLineId', rl."invoiceLineId", 'quantity', rl."quantity", 'netMinor', rl."netMinor",
                                                  'taxMinor', rl."taxMinor", 'totalMinor', rl."totalMinor") ORDER BY rl."createdAt", rl."id"), '[]'::json)
         FROM "refund_lines" rl
        WHERE rl."shopId" = i."shopId"
          AND rl."invoiceLineId" IN (SELECT l."id" FROM "invoice_lines" l WHERE l."shopId" = i."shopId" AND l."invoiceId" = i."id")) AS "refundLines",
      (SELECT coalesce(json_agg(json_build_object('userId', x."uid", 'name', u."name", 'status', mb."status")), '[]'::json)
         FROM (SELECT i."createdByUserId" AS "uid"
               UNION SELECT i."voidedByUserId"
               UNION SELECT rf."createdByUserId" FROM "refunds" rf WHERE rf."shopId" = i."shopId" AND rf."invoiceId" = i."id"
               UNION SELECT p."createdByUserId" FROM "payments" p WHERE p."shopId" = i."shopId" AND p."invoiceId" = i."id"
               UNION SELECT dp."createdByUserId" FROM "payments" dp
                      WHERE dp."shopId" = i."shopId" AND dp."ticketId" IN (SELECT "id" FROM tk) AND dp."kind" = 'DEPOSIT'
                        AND dp."createdAt" <= i."issuedAt") x
         LEFT JOIN "memberships" mb ON mb."shopId" = i."shopId" AND mb."userId" = x."uid"
         LEFT JOIN "users" u ON u."id" = mb."userId"
        WHERE x."uid" IS NOT NULL) AS "users"
      FROM "invoices" i
     WHERE i."shopId" = app_current_shop_id() AND i."id" = ${invoiceId}`;
  if (!r) throw notFound("This invoice doesn't exist.");
  return r;
}
