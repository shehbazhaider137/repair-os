/**
 * PERF-11: everything the ticket detail reads, in ONE statement (was 17: the ticket, its lines, its newest quote revision,
 * statuses, customer, phones, device, device ticket stats, the device's open ticket, user refs, signatures and their
 * terms, the per-ticket lists of PERF-01's `detailExtras`, deposits, invoice, credit notes, warranty lines, line
 * creators and on-hand). One snapshot, so the parts are also consistent with each other.
 *
 * Same filters and orders as the Prisma reads it replaces; every subquery is limited to the transaction's shop
 * (`t."shopId" = app_current_shop_id()` plus `x."shopId" = t."shopId"` on each table), and RLS applies to all of them.
 * No `pg_type` lookups: a Postgres enum column selected as a top-level column is cast with `::text` (customer kind and
 * channel, device type and lock type, membership status); inside JSON (`row_to_json`, `json_build_object`) enums are
 * text already. Columns that are plain text in the schema (Prisma `String`, e.g. `inv."status"`, a status's
 * `category`) need no cast and have none. Times inside JSON are formatted as `toISOString()` does (the columns are
 * TIMESTAMP(3) holding UTC); dates as YYYY-MM-DD.
 */
import type { UserRef } from '@repairos/contracts';
import type { ScopedTx } from '@repairos/db';
import { notFound } from '../common/errors';
import type { DepositRow, TicketRefundRow, WarrantyInvoiceLineRow, WarrantyItemRow } from '../sales/sales-read';

/** A user reference resolved in SQL: `status` null = no membership in this shop ("Former member", as `userRefs`). */
interface UserCols {
  name: string | null;
  status: string | null;
}

export interface DetailBundleRow {
  /** `row_to_json` of the ticket, its lines (ITEM_ORDER) and its newest quote revision: `fromJsonRow` turns them into Prisma rows. */
  ticket: Record<string, unknown>;
  items: Record<string, unknown>[];
  latestRevision: Record<string, unknown> | null;
  issues: { code: string | null; label: string }[];
  checklist: { itemKey: string; result: string }[];
  accessories: string[];
  warrantyTickets: { id: string; number: number }[];
  previousTicketCount: number;
  photoCount: number;
  muted: boolean | null;
  hasUnreadReply: boolean | null;
  lastMessageFailed: boolean | null;
  hasPublicLink: boolean;
  /** The ticket's status, its status before close and the warranty original's status. */
  statuses: { id: string; name: string; category: string; colour: string; systemRole: string | null }[];
  customerId: string | null;
  customerKind: string;
  customerName: string;
  customerEmail: string | null;
  customerChannel: string | null;
  customerNotes: string | null;
  customerArchived: boolean;
  customerErased: boolean;
  phones: { id: string; e164: string; label: string; isPrimary: boolean; position: number; isWhatsapp: boolean }[];
  deviceId: string | null;
  deviceCustomerId: string;
  deviceType: string;
  brand: string;
  model: string;
  colour: string | null;
  imei: string | null;
  serial: string | null;
  deviceNotes: string | null;
  lockType: string;
  passcodeKeyVersion: number | null;
  passcodeSetAt: Date | null;
  passcodeViewCount: number;
  passcodeLastViewedAt: Date | null;
  passcodeLastViewedByUserId: string | null;
  deviceArchivedAt: Date | null;
  deviceCreatedAt: Date;
  deviceUpdatedAt: Date;
  deviceTicketCount: number;
  deviceLastTicketAt: Date | null;
  openTicketId: string | null;
  openTicketNumber: number | null;
  viewerName: string | null;
  viewerStatus: string | null;
  assigneeName: string | null;
  assigneeStatus: string | null;
  creatorName: string | null;
  creatorStatus: string | null;
  signatures: { id: string; context: string | null; signerName: string | null; termsVersionId: string | null; termsNumber: number | null; createdAt: string }[];
  deposits: (Omit<DepositRow, 'createdAt' | 'businessDate'> & { createdAt: string; businessDate: string; byName: string | null; byStatus: string | null })[];
  invoiceId: string | null;
  invoiceNumberDisplay: string;
  invoiceStatus: string;
  invoiceTotalMinor: number;
  invoicePaidMinor: number;
  invoiceBalanceDueMinor: number;
  refunds: TicketRefundRow[];
  warrantyLines: (WarrantyInvoiceLineRow & { refunded: boolean })[];
  warrantyItems: (Omit<WarrantyItemRow, 'productWarrantyDays'> & { productFound: boolean; productWarrantyDays: number | null })[];
  defaultProductWarrantyDays: number | null;
  warrantyOfId: string | null;
  warrantyOfNumber: number | null;
  warrantyOfClosedAt: Date | null;
  warrantyOfStatusId: string | null;
  itemUsers: ({ userId: string } & UserCols)[];
  itemProducts: { id: string; trackStock: boolean; onHand: number | null }[];
}

/** `userRefs` semantics for one resolved user: no membership in this shop → "Former member", inactive. */
export function userRefOf(userId: string, u: UserCols): UserRef {
  return u.status === null ? { userId, name: 'Former member', active: false } : { userId, name: u.name ?? '', active: u.status === 'ACTIVE' };
}

/** JSON time → Date (the strings are `toISOString()` format). */
export const jsonTime = (s: string): Date => new Date(s);
/** JSON date (YYYY-MM-DD) → the Date Prisma returns for a DATE column (UTC midnight). */
export const jsonDate = (s: string): Date => new Date(`${s}T00:00:00.000Z`);

export async function detailBundle(tx: ScopedTx, ticketId: string): Promise<DetailBundleRow> {
  const [r] = await tx.$queryRaw<DetailBundleRow[]>`
    SELECT
      row_to_json(t) AS "ticket",
      (SELECT coalesce(json_agg(row_to_json(it) ORDER BY it."position", it."createdAt", it."id"), '[]'::json)
         FROM "ticket_items" it WHERE it."shopId" = t."shopId" AND it."ticketId" = t."id") AS "items",
      (SELECT row_to_json(q) FROM "quote_revisions" q
        WHERE q."shopId" = t."shopId" AND q."ticketId" = t."id" ORDER BY q."number" DESC LIMIT 1) AS "latestRevision",
      (SELECT coalesce(json_agg(json_build_object('code', i."code", 'label', i."label") ORDER BY i."position", i."id"), '[]'::json)
         FROM "ticket_issues" i WHERE i."shopId" = t."shopId" AND i."ticketId" = t."id") AS "issues",
      (SELECT coalesce(json_agg(json_build_object('itemKey', c."itemKey", 'result', c."result")), '[]'::json)
         FROM "ticket_checklist_items" c WHERE c."shopId" = t."shopId" AND c."ticketId" = t."id") AS "checklist",
      ARRAY(SELECT a."code" FROM "ticket_accessories" a
             WHERE a."shopId" = t."shopId" AND a."ticketId" = t."id" ORDER BY a."createdAt") AS "accessories",
      (SELECT coalesce(json_agg(json_build_object('id', w."id", 'number', w."number") ORDER BY w."createdAt" DESC, w."id" DESC), '[]'::json)
         FROM "tickets" w WHERE w."shopId" = t."shopId" AND w."warrantyOfTicketId" = t."id") AS "warrantyTickets",
      (SELECT count(*)::int FROM "tickets" p
        WHERE p."shopId" = t."shopId" AND p."deviceId" = t."deviceId" AND p."id" <> t."id" AND p."createdAt" < t."createdAt") AS "previousTicketCount",
      (SELECT count(*)::int FROM "attachments" ph
        WHERE ph."shopId" = t."shopId" AND ph."ticketId" = t."id" AND ph."kind" = 'PHOTO' AND ph."deletedAt" IS NULL) AS "photoCount",
      ns."muted", ns."hasUnreadReply", ns."lastMessageFailed",
      EXISTS (SELECT 1 FROM "public_ticket_links" l
               WHERE l."shopId" = t."shopId" AND l."ticketId" = t."id" AND l."purpose" = 'STATUS' AND l."revokedAt" IS NULL) AS "hasPublicLink",
      (SELECT coalesce(json_agg(json_build_object('id', s."id", 'name', s."name", 'category', s."category", 'colour', s."colour",
                                                  'systemRole', s."systemRole")), '[]'::json)
         FROM "ticket_statuses" s
        WHERE s."shopId" = t."shopId" AND s."id" IN (t."statusId", t."statusIdBeforeClose", wo."statusId")) AS "statuses",
      c."id" AS "customerId", c."kind"::text AS "customerKind", c."displayName" AS "customerName", c."email" AS "customerEmail",
      c."preferredChannel"::text AS "customerChannel", c."notes" AS "customerNotes",
      (c."archivedAt" IS NOT NULL) AS "customerArchived", (c."erasedAt" IS NOT NULL) AS "customerErased",
      (SELECT coalesce(json_agg(json_build_object('id', ph."id", 'e164', ph."e164", 'label', ph."label", 'isPrimary', ph."isPrimary",
                                                  'position', ph."position", 'isWhatsapp', ph."isWhatsapp") ORDER BY ph."position", ph."id"), '[]'::json)
         FROM "customer_phones" ph WHERE ph."shopId" = t."shopId" AND ph."customerId" = t."customerId") AS "phones",
      d."id" AS "deviceId", d."customerId" AS "deviceCustomerId", d."type"::text AS "deviceType", d."brand", d."model", d."colour",
      d."imei", d."serial", d."notes" AS "deviceNotes", d."lockType"::text AS "lockType", d."passcodeKeyVersion", d."passcodeSetAt",
      d."passcodeViewCount", d."passcodeLastViewedAt", d."passcodeLastViewedByUserId", d."archivedAt" AS "deviceArchivedAt",
      d."createdAt" AS "deviceCreatedAt", d."updatedAt" AS "deviceUpdatedAt",
      (SELECT count(*)::int FROM "tickets" x WHERE x."shopId" = t."shopId" AND x."deviceId" = t."deviceId") AS "deviceTicketCount",
      (SELECT max(x."createdAt") FROM "tickets" x WHERE x."shopId" = t."shopId" AND x."deviceId" = t."deviceId") AS "deviceLastTicketAt",
      ot."id" AS "openTicketId", ot."number" AS "openTicketNumber",
      uv."name" AS "viewerName", mv."status"::text AS "viewerStatus",
      ua."name" AS "assigneeName", ma."status"::text AS "assigneeStatus",
      uc."name" AS "creatorName", mc."status"::text AS "creatorStatus",
      (SELECT coalesce(json_agg(json_build_object('id', a."id", 'context', a."signatureContext", 'signerName', a."signerName",
                                                  'termsVersionId', a."termsVersionId", 'termsNumber', tv."number",
                                                  'createdAt', to_char(a."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                        ORDER BY a."createdAt", a."id"), '[]'::json)
         FROM "attachments" a
         LEFT JOIN "terms_versions" tv ON tv."shopId" = a."shopId" AND tv."id" = a."termsVersionId"
        WHERE a."shopId" = t."shopId" AND a."ticketId" = t."id" AND a."kind" = 'SIGNATURE' AND a."deletedAt" IS NULL) AS "signatures",
      (SELECT coalesce(json_agg(json_build_object('id', p."id", 'kind', p."kind", 'amountMinor', p."amountMinor", 'method', p."method",
                                                  'methodLabel', p."methodLabel", 'cardLast4', p."cardLast4",
                                                  'createdByUserId', p."createdByUserId", 'byName', pu."name", 'byStatus', pm."status",
                                                  'createdAt', to_char(p."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                                                  'businessDate', to_char(p."businessDate", 'YYYY-MM-DD'))
                        ORDER BY p."createdAt", p."id"), '[]'::json)
         FROM "payments" p
         LEFT JOIN "memberships" pm ON pm."shopId" = p."shopId" AND pm."userId" = p."createdByUserId"
         LEFT JOIN "users" pu ON pu."id" = pm."userId"
        WHERE p."shopId" = t."shopId" AND p."ticketId" = t."id" AND p."kind" IN ('DEPOSIT', 'DEPOSIT_RETURN')) AS "deposits",
      inv."id" AS "invoiceId", inv."numberDisplay" AS "invoiceNumberDisplay", inv."status" AS "invoiceStatus",
      inv."totalMinor" AS "invoiceTotalMinor", inv."paidMinor" AS "invoicePaidMinor", inv."balanceDueMinor" AS "invoiceBalanceDueMinor",
      (SELECT coalesce(json_agg(json_build_object('id', r."id", 'numberDisplay', r."numberDisplay", 'totalMinor', r."totalMinor",
                                                  'paidOutMinor', r."paidOutMinor", 'kind', r."kind") ORDER BY r."createdAt", r."id"), '[]'::json)
         FROM "refunds" r
        WHERE r."shopId" = t."shopId"
          -- The ticket's own refunds, or refunds of an invoice with a line of this ticket. A UNION of two index lookups
          -- (shopId+ticketId, shopId+invoiceId), not an OR: the OR made this a sequential scan of every refund with a
          -- subquery per row (estimated cost ~720,000, which also pushed the statement over jit_above_cost).
          AND r."id" IN (SELECT r1."id" FROM "refunds" r1 WHERE r1."shopId" = t."shopId" AND r1."ticketId" = t."id"
                         UNION
                         SELECT r2."id" FROM "invoice_lines" l
                           JOIN "refunds" r2 ON r2."shopId" = l."shopId" AND r2."invoiceId" = l."invoiceId"
                          WHERE l."shopId" = t."shopId" AND l."ticketId" = t."id")) AS "refunds",
      (SELECT coalesce(json_agg(json_build_object('id', l."id", 'invoiceId', l."invoiceId", 'parentLineId', l."parentLineId",
                                                  'ticketItemId', l."ticketItemId", 'description', l."description", 'totalMinor', l."totalMinor",
                                                  'warrantyEndsOn', to_char(l."warrantyEndsOn", 'YYYY-MM-DD'), 'numberDisplay', i."numberDisplay",
                                                  'refunded', EXISTS (SELECT 1 FROM "refund_lines" rl WHERE rl."shopId" = l."shopId" AND rl."invoiceLineId" = l."id"))
                        ORDER BY i."issuedAt" DESC, l."position"), '[]'::json)
         FROM "invoice_lines" l JOIN "invoices" i ON i."shopId" = l."shopId" AND i."id" = l."invoiceId"
        WHERE l."shopId" = t."shopId" AND l."ticketId" = t."id" AND i."voidedAt" IS NULL) AS "warrantyLines",
      (SELECT coalesce(json_agg(json_build_object('id', it."id", 'description', it."description", 'totalMinor', it."totalMinor",
                                                  'warrantyDays', it."warrantyDays", 'kind', it."kind", 'productId', it."productId",
                                                  'productFound', pr."id" IS NOT NULL, 'productWarrantyDays', pr."warrantyDays")
                        ORDER BY it."position", it."id"), '[]'::json)
         FROM "ticket_items" it
         LEFT JOIN "products" pr ON pr."shopId" = it."shopId" AND pr."id" = it."productId"
        WHERE it."shopId" = t."shopId" AND it."ticketId" = t."id" AND it."parentItemId" IS NULL) AS "warrantyItems",
      (SELECT ss."defaultProductWarrantyDays" FROM "shop_sales_settings" ss WHERE ss."shopId" = t."shopId") AS "defaultProductWarrantyDays",
      wo."id" AS "warrantyOfId", wo."number" AS "warrantyOfNumber", wo."closedAt" AS "warrantyOfClosedAt", wo."statusId" AS "warrantyOfStatusId",
      (SELECT coalesce(json_agg(json_build_object('userId', x."uid", 'name', u."name", 'status', m."status")), '[]'::json)
         FROM (SELECT DISTINCT it."createdByUserId" AS "uid" FROM "ticket_items" it
                WHERE it."shopId" = t."shopId" AND it."ticketId" = t."id" AND it."createdByUserId" IS NOT NULL) x
         LEFT JOIN "memberships" m ON m."shopId" = t."shopId" AND m."userId" = x."uid"
         LEFT JOIN "users" u ON u."id" = m."userId") AS "itemUsers",
      (SELECT coalesce(json_agg(json_build_object('id', p."id", 'trackStock', p."trackStock", 'onHand', sl."onHand")), '[]'::json)
         FROM "products" p
         LEFT JOIN "locations" loc ON loc."shopId" = p."shopId" AND loc."isPrimary"
         LEFT JOIN "stock_levels" sl ON sl."shopId" = p."shopId" AND sl."productId" = p."id" AND sl."locationId" = loc."id"
        WHERE p."shopId" = t."shopId"
          AND p."id" IN (SELECT it."productId" FROM "ticket_items" it WHERE it."shopId" = t."shopId" AND it."ticketId" = t."id")) AS "itemProducts"
      FROM "tickets" t
      LEFT JOIN "ticket_notification_states" ns ON ns."shopId" = t."shopId" AND ns."ticketId" = t."id"
      LEFT JOIN "customers" c ON c."shopId" = t."shopId" AND c."id" = t."customerId"
      LEFT JOIN "devices" d ON d."shopId" = t."shopId" AND d."id" = t."deviceId"
      LEFT JOIN LATERAL (
        SELECT o."id", o."number" FROM "tickets" o
         WHERE o."shopId" = t."shopId" AND o."deviceId" = t."deviceId" AND o."statusCategory" <> 'CLOSED'
         ORDER BY o."createdAt" DESC, o."id" DESC LIMIT 1) ot ON true
      LEFT JOIN "memberships" mv ON mv."shopId" = t."shopId" AND mv."userId" = d."passcodeLastViewedByUserId"
      LEFT JOIN "users" uv ON uv."id" = mv."userId"
      LEFT JOIN "memberships" ma ON ma."shopId" = t."shopId" AND ma."userId" = t."assigneeUserId"
      LEFT JOIN "users" ua ON ua."id" = ma."userId"
      LEFT JOIN "memberships" mc ON mc."shopId" = t."shopId" AND mc."userId" = t."createdByUserId"
      LEFT JOIN "users" uc ON uc."id" = mc."userId"
      LEFT JOIN "invoices" inv ON inv."shopId" = t."shopId" AND inv."id" = t."invoiceId"
      LEFT JOIN "tickets" wo ON wo."shopId" = t."shopId" AND wo."id" = t."warrantyOfTicketId"
     WHERE t."shopId" = app_current_shop_id() AND t."id" = ${ticketId}`;
  if (!r) throw notFound();
  return r;
}
