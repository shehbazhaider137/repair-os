/**
 * PERF-11 reference: the ticket detail and invoice detail exactly as they were before PERF-11 (Sprint 7, 8599fc7), built
 * from the per-table reads. `perf11-equivalence.test.ts` checks the one-statement versions return the same DTOs.
 */
import {
  type AccessoryCode,
  type CancelReason,
  type ChecklistItemKey,
  type ChecklistResult,
  completeChecklist,
  computeTicketTotals,
  type CurrencyCode,
  deviceLabel,
  type DeviceType,
  formatTicketNumber,
  hasPermission,
  type InvoiceDetail,
  type IssueCode,
  isOverdue,
  maskAddress,
  type MessageStatus,
  type PriceChangeReason,
  type RefundReason,
  type Role,
  type SignatureContext,
  type StatusCategory,
  type TaxClass,
  type TicketDetail,
  type UnpaidReason,
  voidAvailableUntil,
  voidCheck,
  type VoidReason,
  businessDate,
} from '@repairos/contracts';
import type { ScopedTx } from '@repairos/db';
import { notFound } from '../src/common/errors';
import { type LineViewer, quoteSummary, ticketItems } from '../src/quotes/quote-read';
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
import {
  billToOf,
  depositSummaries,
  firstNames,
  invoiceLineDtos,
  invoiceListItems,
  invoiceVersion,
  loadInvoice,
  paymentDtos,
  refundedByLine,
  sessionInfos,
  ticketPaymentSummary,
  ticketWarrantyLines,
} from '../src/sales/sales-read';

type Viewer = { userId: string; role: Role | null };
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


export async function referenceInvoiceDetail(
  tx: ScopedTx,
  viewer: Viewer,
  id: string,
  shop: { prefix: string; timezone: string },
  now = new Date(),
): Promise<InvoiceDetail> {
  const inv = await loadInvoice(tx, id);
  const [lines, payments, refunds, movements, messages, customer] = await Promise.all([
    tx.invoiceLine.findMany({ where: { invoiceId: id }, orderBy: { position: 'asc' } }),
    tx.payment.findMany({ where: { invoiceId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    tx.refund.findMany({ where: { invoiceId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    tx.stockMovement.findMany({ where: { invoiceId: id }, orderBy: { seq: 'asc' } }),
    tx.message.findMany({ where: { invoiceId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, to: true, status: true, createdAt: true } }),
    inv.customerId ? tx.customer.findFirst({ where: { id: inv.customerId }, select: { erasedAt: true } }) : null,
  ]);
  const [list] = await invoiceListItems(tx, [inv], shop.prefix);
  const ticketIds = list!.tickets.map((t) => t.id);
  const [tickets, sessions, names, refunded, products] = await Promise.all([
    ticketIds.length
      ? tx.ticket.findMany({ where: { id: { in: ticketIds } }, select: { id: true, number: true, closedAt: true, statusId: true, device: { select: { brand: true, model: true } } } })
      : [],
    sessionInfos(tx, [inv.sessionId]),
    firstNames(tx, [inv.voidedByUserId, ...refunds.map((r) => r.createdByUserId)]),
    refundedByLine(tx, lines.map((l) => l.id)),
    movements.length ? tx.product.findMany({ where: { id: { in: [...new Set(movements.map((m) => m.productId))] } }, select: { id: true, name: true } }) : [],
  ]);
  const collected = new Set(
    (await tx.ticketStatus.findMany({ where: { systemRole: 'COLLECTED' }, select: { id: true } })).map((s) => s.id),
  );
  const ticketBy = new Map(tickets.map((t) => [t.id, t]));
  const productName = new Map(products.map((p) => [p.id, p.name]));
  const refundNo = new Map(refunds.map((r) => [r.id, r.numberDisplay]));
  const voided = inv.voidedAt !== null;
  const today = businessDate(now, shop.timezone);
  const canRefund = hasPermission(viewer.role, 'pos.refund');
  const isCreator = inv.createdByUserId === viewer.userId;
  const session = sessions.get(inv.sessionId);
  const laterPayments = payments.some((p) => p.kind === 'SALE' && p.createdAt.getTime() > inv.issuedAt.getTime());
  const check = voidCheck({ voided, sessionOpen: session?.status === 'OPEN', hasRefunds: refunds.length > 0, hasLaterPayments: laterPayments, canRefund, isCreator, issuedAt: inv.issuedAt, now });
  const until = voided ? null : voidAvailableUntil(inv.issuedAt, { canRefund, isCreator });
  const lineDtos = invoiceLineDtos(lines, refunded, { today, voided, canViewCost: hasPermission(viewer.role, 'inventory.view_cost') });
  const totals = computeTicketTotals(lines.map((l) => ({ ...l, taxClass: l.taxClass as TaxClass })));
  const depositRows = ticketIds.length ? await tx.payment.findMany({ where: { ticketId: { in: ticketIds }, kind: 'DEPOSIT', createdAt: { lte: inv.issuedAt } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) : [];
  const creditable = lineDtos.reduce((s, l) => s + Math.max(0, l.totalMinor - l.refundedMinor), 0);
  const restockable = lineDtos.some((l) => l.productId && l.refundedQuantity < l.quantity);
  return {
    ...list!,
    billTo: billToOf(inv, customer?.erasedAt != null),
    note: inv.note,
    pricesIncludeTax: inv.pricesIncludeTax,
    tickets: ticketIds.map((tid) => {
      const t = ticketBy.get(tid);
      return {
        id: tid,
        numberLabel: formatTicketNumber(shop.prefix, t?.number ?? 0),
        deviceLabel: t ? deviceLabel(t.device) : '',
        collectedAt: t?.closedAt && collected.has(t.statusId) ? iso(t.closedAt) : null,
      };
    }),
    lines: lineDtos,
    totals: {
      currency: inv.currency as CurrencyCode,
      pricesIncludeTax: inv.pricesIncludeTax,
      grossSubtotalMinor: inv.grossSubtotalMinor,
      lineDiscountMinor: inv.lineDiscountMinor,
      orderDiscountMinor: inv.orderDiscountMinor,
      orderDiscountPercentBp: inv.orderDiscountPercentBp,
      discountTotalMinor: inv.lineDiscountMinor + inv.orderDiscountMinor,
      subtotalMinor: inv.subtotalMinor,
      taxLines: totals.taxLines,
      taxTotalMinor: inv.taxTotalMinor,
      exemptNetMinor: inv.exemptNetMinor,
      totalMinor: inv.totalMinor,
      depositsAppliedMinor: inv.depositsAppliedMinor,
    },
    depositsAppliedMinor: inv.depositsAppliedMinor,
    creditedMinor: inv.creditedMinor,
    refundedMinor: inv.refundedMinor,
    orderDiscountReason: (inv.orderDiscountReason as PriceChangeReason | null) ?? null,
    unpaidReason: (inv.unpaidReason as UnpaidReason | null) ?? null,
    session: { id: inv.sessionId, number: session?.number ?? 0, status: session?.status ?? 'CLOSED' },
    payments: await paymentDtos(tx, payments, voided ? new Set([inv.id]) : new Set()),
    depositsApplied: inv.depositsAppliedMinor > 0 ? await depositSummaries(tx, depositRows, true) : [],
    refunds: refunds.map((r) => ({
      id: r.id,
      numberDisplay: r.numberDisplay,
      totalMinor: r.totalMinor,
      reason: r.reason as RefundReason,
      createdAt: iso(r.createdAt),
      createdByName: names.get(r.createdByUserId) ?? 'Staff',
    })),
    stockEffects: movements.map((m) => ({
      productId: m.productId,
      name: productName.get(m.productId) ?? '',
      quantity: m.quantity,
      kind: m.kind as 'SALE' | 'SALE_RETURN',
      creditNote: m.refundId ? (refundNo.get(m.refundId) ?? null) : null,
    })),
    emails: messages.map((m) => ({ messageId: m.id, toMasked: m.to ? maskAddress(m.to) : '', status: m.status as MessageStatus, at: iso(m.createdAt) })),
    void: voided ? { at: iso(inv.voidedAt!), byName: names.get(inv.voidedByUserId ?? '') ?? 'Staff', reason: inv.voidReason as VoidReason, note: inv.voidNote } : null,
    actions: {
      void: { allowed: check.ok, reason: check.ok ? null : check.reason, until: until ? iso(until) : null, creatorName: list!.createdByName },
      refund: canRefund && !voided && (creditable > 0 || restockable),
      takePayment: hasPermission(viewer.role, 'pos.sell') && !voided && inv.balanceDueMinor > 0,
    },
    version: await invoiceVersion(tx, inv),
  };
}

