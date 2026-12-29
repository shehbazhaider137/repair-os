/**
 * PERF-11 reference: the ticket detail, invoice detail and cart (`buildSale`) exactly as they were before PERF-11 (Sprint 7,
 * 8599fc7), built from the per-table reads. `perf11-equivalence.test.ts` checks the one-statement versions return the same
 * DTOs. Every helper these call that changed on the Sprint 8 branch is the main-branch copy in ./perf11-main (verbatim);
 * the rest (repair/read's statusMap, deviceDtos, userRefs, ...) did not change.
 */
import {
  type AccessoryCode,
  type CancelReason,
  type ChecklistItemKey,
  type ChecklistResult,
  completeChecklist,
  type DeviceType,
  formatTicketNumber,
  type IssueCode,
  isOverdue,
  type SignatureContext,
  type StatusCategory,
  type TicketDetail,
} from '@repairos/contracts';
import type { ScopedTx } from '@repairos/db';
import { notFound } from '../src/common/errors';
import { type LineViewer, quoteSummary, ticketItems } from './perf11-main/quote-read';
import {
  DEVICE_SELECT,
  deviceDtos,
  nameRef,
  PHONE_ORDER,
  REOPEN_WINDOW_MS,
  type ShopInfo,
  statusMap,
  statusRefOf,
  ticketLink,
  toPhoneDto,
  userRefs,
} from '../src/repair/read';
import { ticketPaymentSummary, ticketWarrantyLines } from './perf11-main/sales-read';

const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function referenceTicketDetail(tx: ScopedTx, id: string, shop: ShopInfo, now = new Date(), viewer?: LineViewer): Promise<TicketDetail> {
  const t = await tx.ticket.findFirst({ where: { id } });
  if (!t) throw notFound();
  // PERF-01: every read below depends only on the ticket row, so they are issued together (the transaction's
  // connection runs them back to back) and the small per-ticket lists come from one statement (`detailExtras`).
  const [statuses, customer, phones, deviceRow, extras, warrantyOf, items, signatureRows, users, payment, warranty] = await Promise.all([
    statusMap(tx),
    tx.customer.findFirst({ where: { id: t.customerId } }),
    tx.customerPhone.findMany({ where: { customerId: t.customerId }, orderBy: PHONE_ORDER }),
    tx.device.findFirst({ where: { id: t.deviceId }, select: DEVICE_SELECT }),
    detailExtras(tx, t),
    t.warrantyOfTicketId ? tx.ticket.findFirst({ where: { id: t.warrantyOfTicketId }, select: { id: true, number: true, closedAt: true, statusId: true } }) : null,
    // Sprint 3 A: quote panel, signatures card.
    ticketItems(tx, id),
    tx.attachment.findMany({ where: { ticketId: id, kind: 'SIGNATURE', deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    userRefs(tx, [t.assigneeUserId, t.createdByUserId]),
    // Sprint 5: the Payment card (tender details need pos.sell) and the Warranty card.
    ticketPaymentSummary(tx, t, viewer?.canSell ?? false),
    ticketWarrantyLines(tx, t, shop, now),
  ]);
  if (!customer || !deviceRow) throw notFound();
  const { issues, checklist, accessories, warrantyTickets, previousTicketCount, photoCount, messaging } = extras;
  const termsIds = signatureRows.map((s) => s.termsVersionId).filter((x): x is string => !!x);
  const [quote, terms, [device], coveredLines] = await Promise.all([
    quoteSummary(tx, t, items, now, viewer),
    termsIds.length ? tx.termsVersion.findMany({ where: { id: { in: termsIds } }, select: { id: true, number: true } }) : [],
    deviceDtos(tx, [deviceRow], shop.prefix),
    warrantyOf ? ticketWarrantyLines(tx, warrantyOf, shop, now) : null,
  ]);
  const sigTerms = new Map(terms.map((v) => [v.id, v.number]));
  const erased = customer.erasedAt !== null;
  const results = Object.fromEntries(checklist.map((c) => [c.itemKey, c.result])) as Partial<Record<ChecklistItemKey, ChecklistResult>>;
  const accessoryOrder = (code: string) => ['SIM_CARD', 'SIM_TRAY', 'MEMORY_CARD', 'CASE', 'CHARGER', 'CABLE', 'STYLUS', 'BOX', 'OTHER'].indexOf(code);
  const closed = t.statusCategory === 'CLOSED';
  return {
    id: t.id,
    number: t.number,
    numberLabel: formatTicketNumber(shop.prefix, t.number),
    status: statusRefOf(statuses, t.statusId),
    statusChangedAt: iso(t.statusChangedAt),
    statusBeforeClose: closed && t.statusIdBeforeClose ? statusRefOf(statuses, t.statusIdBeforeClose) : null,
    priority: t.priority,
    customer: {
      id: customer.id,
      kind: customer.kind,
      displayName: customer.displayName,
      phones: erased ? [] : phones.map(toPhoneDto),
      whatsappPhoneId: erased ? null : (phones.find((p) => p.isWhatsapp)?.id ?? null),
      email: erased ? null : customer.email,
      preferredChannel: erased ? null : customer.preferredChannel,
      notes: erased ? null : customer.notes,
      archived: customer.archivedAt !== null,
      erased,
    },
    device: { ...device!, previousTicketCount },
    assignee: t.assigneeUserId ? (users.get(t.assigneeUserId) ?? null) : null,
    issues: issues.map((i) => ({ code: (i.code as IssueCode | null) ?? null, label: i.label })),
    description: t.description,
    checklist: completeChecklist(deviceRow.type as DeviceType, results) as Record<ChecklistItemKey, ChecklistResult>,
    conditionNotes: t.conditionNotes,
    accessories: accessories.map((a) => a as AccessoryCode).sort((a, b) => accessoryOrder(a) - accessoryOrder(b)),
    accessoriesOther: t.accessoriesOther,
    estimate: t.estimateMinor === null ? null : { amountMinor: t.estimateMinor, currency: t.currency },
    estimateIncludesTax: shop.pricesIncludeTax,
    dueAt: iso(t.dueAt),
    dueHasTime: t.dueHasTime,
    isOverdue: isOverdue({ statusCategory: t.statusCategory as StatusCategory, dueAt: t.dueAt }, now),
    warrantyOf: warrantyOf ? { ...ticketLink(shop.prefix, warrantyOf), coveredLines: coveredLines ?? [] } : null,
    warrantyTickets: warrantyTickets.map((w) => ticketLink(shop.prefix, w)),
    closedAt: isoOrNull(t.closedAt),
    cancelReason: closed ? ((t.cancelReason as CancelReason | null) ?? null) : null,
    cancelNote: closed ? t.cancelNote : null,
    reopenCount: t.reopenCount,
    reopenableUntil: closed && t.closedAt ? new Date(t.closedAt.getTime() + REOPEN_WINDOW_MS).toISOString() : null,
    version: t.version,
    createdBy: nameRef(users.get(t.createdByUserId ?? '')),
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
    pricesIncludeTax: t.pricesIncludeTax,
    quote,
    photoCount,
    signatures: signatureRows.map((s) => ({
      attachmentId: s.id,
      context: s.signatureContext as SignatureContext,
      signerName: s.signerName,
      termsVersionNumber: s.termsVersionId ? (sigTerms.get(s.termsVersionId) ?? null) : null,
      createdAt: iso(s.createdAt),
    })),
    signatureModes: shop.signatureModes,
    // Sprint 3 B: messaging flags and the public link
    ...messaging,
    // Sprint 5: the Payment card (tender details need pos.sell) and the Warranty card.
    payment,
    warranty,
    // Sprint 7 (contract ask 14): imported open repairs.
    externalRef: t.externalRef,
    importBatchId: t.importBatchId,
    originalCheckedInAt: isoOrNull(t.originalCheckedInAt),
    importedDeposit: t.importedDepositMinor !== null ? { amountMinor: t.importedDepositMinor, currency: t.currency } : null,
    intakeRecorded: t.importBatchId === null,
  };
}

interface DetailExtrasRow {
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
}

/**
 * PERF-01: the ticket's issues, checklist, accessories, warranty tickets, earlier tickets of the device, photo count and
 * messaging flags ("Customer updates" switch, "New reply" / "Message failed" badges, Copy/Reset status link) in one statement (was eight). Same filters and orders as the Prisma reads.
 */
async function detailExtras(tx: ScopedTx, t: { id: string; deviceId: string; createdAt: Date }) {
  const [r] = await tx.$queryRaw<DetailExtrasRow[]>`
    SELECT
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
               WHERE l."shopId" = t."shopId" AND l."ticketId" = t."id" AND l."purpose" = 'STATUS' AND l."revokedAt" IS NULL) AS "hasPublicLink"
      FROM "tickets" t
      LEFT JOIN "ticket_notification_states" ns ON ns."shopId" = t."shopId" AND ns."ticketId" = t."id"
     WHERE t."shopId" = app_current_shop_id() AND t."id" = ${t.id}`;
  if (!r) throw notFound();
  return {
    issues: r.issues,
    checklist: r.checklist,
    accessories: r.accessories,
    warrantyTickets: r.warrantyTickets,
    previousTicketCount: r.previousTicketCount,
    photoCount: r.photoCount,
    messaging: {
      notificationsMuted: r.muted ?? false,
      hasUnreadReply: r.hasUnreadReply ?? false,
      lastMessageFailed: r.lastMessageFailed ?? false,
      hasPublicLink: r.hasPublicLink,
    },
  };
}

/** The invoice detail as on main (8599fc7): the old `invoiceDetail`, with the old helpers it calls. */
export { invoiceDetail as referenceInvoiceDetail } from './perf11-main/sales-read';

/** The cart / checkout preview as on main (8599fc7): the old `buildSale`, with the old helpers it calls. */
export { buildSale as referenceBuildSale } from './perf11-main/cart';
