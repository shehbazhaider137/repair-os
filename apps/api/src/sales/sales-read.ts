/**
 * Sprint 5 read models (contracts sales.ts): payments, deposits, invoices, credit notes, the ticket payment summary and
 * warranty lines. Everything runs inside the caller's shop transaction (RLS applies). Bill-to is the invoice's own
 * snapshot (R4), never the live customer.
 */
import {
  type BillTo,
  computeTicketTotals,
  type CurrencyCode,
  type DepositSummary,
  deviceLabel,
  formatTicketNumber,
  hasPermission,
  type InvoiceDetail,
  type InvoiceLineDto,
  type InvoiceListItem,
  type InvoiceStatus,
  maskAddress,
  maxDepositMinor,
  type MessageStatus,
  type PaymentDto,
  type PaymentKind,
  type PaymentMethod,
  type PriceChangeReason,
  type RefundDetail,
  type RefundReason,
  type Role,
  type TaxClass,
  type TicketPaymentState,
  type TicketPaymentSummary,
  type UnpaidReason,
  voidAvailableUntil,
  voidCheck,
  type VoidReason,
  type WarrantyLine,
  warrantyEndsOn,
  warrantyStatus,
  businessDate,
  partWarrantyDays,
  type PartChargeMode,
} from '@repairos/contracts';
import { fromJsonRow, fromJsonRows, type Invoice, type InvoiceLine, type Payment, type Refund, type ScopedTx, type Ticket } from '@repairos/db';
import { notFound } from '../common/errors';
import { userRefOf } from '../repair/detail-bundle';
import { userRefs } from '../repair/read';
import { invoiceBundle } from './invoice-bundle';
import { firstName, localDateOf } from './money';

type Viewer = { userId: string; role: Role | null };

const iso = (d: Date) => d.toISOString();

export async function firstNames(tx: ScopedTx, ids: Iterable<string | null | undefined>): Promise<Map<string, string>> {
  const refs = await userRefs(tx, ids);
  return new Map([...refs].map(([id, u]) => [id, firstName(u.name)]));
}

export interface SessionInfo {
  id: string;
  number: number;
  registerId: string;
  registerName: string;
  status: 'OPEN' | 'CLOSED';
}

export async function sessionInfos(tx: ScopedTx, ids: Iterable<string>): Promise<Map<string, SessionInfo>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const sessions = await tx.registerSession.findMany({ where: { id: { in: unique } }, select: { id: true, number: true, registerId: true, status: true } });
  const registers = await tx.register.findMany({ where: { id: { in: [...new Set(sessions.map((s) => s.registerId))] } }, select: { id: true, name: true } });
  const regName = new Map(registers.map((r) => [r.id, r.name]));
  return new Map(
    sessions.map((s) => [s.id, { id: s.id, number: s.number, registerId: s.registerId, registerName: regName.get(s.registerId) ?? '', status: s.status as 'OPEN' | 'CLOSED' }]),
  );
}

/** Payment rows → DTOs (oldest first). `voidedInvoiceIds`: payments of those invoices are shown struck through. */
export async function paymentDtos(tx: ScopedTx, rows: readonly Payment[], voidedInvoiceIds: ReadonlySet<string> = new Set()): Promise<PaymentDto[]> {
  const [names, sessions] = await Promise.all([firstNames(tx, rows.map((r) => r.createdByUserId)), sessionInfos(tx, rows.map((r) => r.sessionId))]);
  return paymentDtosOf(rows, names, sessions, voidedInvoiceIds);
}

/** `paymentDtos` without the reads: first names and sessions by id. */
export function paymentDtosOf(
  rows: readonly Payment[],
  names: ReadonlyMap<string, string>,
  sessions: ReadonlyMap<string, SessionInfo>,
  voidedInvoiceIds: ReadonlySet<string> = new Set(),
): PaymentDto[] {
  return [...rows]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
    .map((p) => {
      const s = sessions.get(p.sessionId);
      return {
        id: p.id,
        kind: p.kind as PaymentKind,
        method: p.method as PaymentMethod,
        otherMethodId: p.otherMethodId,
        methodLabel: p.methodLabel,
        amountMinor: p.amountMinor,
        tenderedMinor: p.tenderedMinor,
        changeMinor: p.changeMinor,
        roundingMinor: p.roundingMinor,
        cardLast4: p.cardLast4,
        reference: p.reference,
        invoiceId: p.invoiceId,
        ticketId: p.ticketId,
        refundId: p.refundId,
        session: { id: p.sessionId, number: s?.number ?? 0, registerName: s?.registerName ?? '' },
        businessDate: localDateOf(p.businessDate),
        createdByName: names.get(p.createdByUserId) ?? 'Staff',
        createdAt: iso(p.createdAt),
        voided: !!p.invoiceId && voidedInvoiceIds.has(p.invoiceId),
      };
    });
}

/** DEPOSIT payments → summaries (tender fields null without `pos.sell`, story §0). */
export async function depositSummaries(tx: ScopedTx, rows: readonly Payment[], canSell: boolean): Promise<DepositSummary[]> {
  const names = await firstNames(tx, rows.filter((p) => p.kind === 'DEPOSIT').map((d) => d.createdByUserId));
  return depositSummaryDtos(rows, names, canSell);
}

/** The payment fields a deposit summary needs. */
export type DepositRow = Pick<Payment, 'id' | 'kind' | 'createdAt' | 'businessDate' | 'amountMinor' | 'method' | 'methodLabel' | 'cardLast4' | 'createdByUserId'>;

/** `depositSummaries` without the reads: `names` = first name by user id (`firstNames`). */
export function depositSummaryDtos(rows: readonly DepositRow[], names: ReadonlyMap<string, string>, canSell: boolean): DepositSummary[] {
  const deposits = rows.filter((p) => p.kind === 'DEPOSIT').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return deposits.map((d) => ({
    paymentId: d.id,
    at: iso(d.createdAt),
    businessDate: localDateOf(d.businessDate),
    amountMinor: d.amountMinor,
    method: canSell ? (d.method as PaymentMethod) : null,
    label: canSell ? d.methodLabel : null,
    last4: canSell ? d.cardLast4 : null,
    byName: canSell ? (names.get(d.createdByUserId) ?? null) : null,
  }));
}

// ---------- Invoices ----------

async function invoiceTickets(tx: ScopedTx, invoiceIds: string[]) {
  if (invoiceIds.length === 0) return new Map<string, string[]>();
  const rows = await tx.invoiceLine.findMany({ where: { invoiceId: { in: invoiceIds }, ticketId: { not: null } }, select: { invoiceId: true, ticketId: true, position: true }, orderBy: { position: 'asc' } });
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const list = out.get(r.invoiceId) ?? [];
    if (!list.includes(r.ticketId!)) list.push(r.ticketId!);
    out.set(r.invoiceId, list);
  }
  return out;
}

export async function invoiceListItems(tx: ScopedTx, invoices: readonly Invoice[], ticketPrefix: string): Promise<InvoiceListItem[]> {
  const ids = invoices.map((i) => i.id);
  const [ticketIdsBy, names, registers] = await Promise.all([
    invoiceTickets(tx, ids),
    firstNames(tx, invoices.map((i) => i.createdByUserId)),
    tx.register.findMany({ where: { id: { in: [...new Set(invoices.map((i) => i.registerId))] } }, select: { id: true, name: true } }),
  ]);
  const allTicketIds = [...new Set([...ticketIdsBy.values()].flat())];
  const tickets = allTicketIds.length ? await tx.ticket.findMany({ where: { id: { in: allTicketIds } }, select: { id: true, number: true } }) : [];
  const ticketNo = new Map(tickets.map((t) => [t.id, t.number]));
  const regName = new Map(registers.map((r) => [r.id, r.name]));
  return invoices.map((i) => ({
    id: i.id,
    number: i.number,
    numberDisplay: i.numberDisplay,
    issuedAt: iso(i.issuedAt),
    businessDate: localDateOf(i.businessDate),
    billToName: i.billToName,
    customerId: i.customerId,
    tickets: (ticketIdsBy.get(i.id) ?? []).map((id) => ({ id, numberLabel: formatTicketNumber(ticketPrefix, ticketNo.get(id) ?? 0) })),
    currency: i.currency as CurrencyCode,
    totalMinor: i.totalMinor,
    paidMinor: i.paidMinor,
    balanceDueMinor: i.balanceDueMinor,
    status: i.status as InvoiceStatus,
    register: { id: i.registerId, name: regName.get(i.registerId) ?? '' },
    createdByName: names.get(i.createdByUserId) ?? 'Staff',
  }));
}

/**
 * `InvoiceDetail.version` / `RefundableResponse.version` (the refund's STALE_RECORD check): grows with every money row
 * or void on the invoice. `payments` / `refunds` = the invoice's payment and refund row counts. The one definition:
 * the invoice detail (rows in hand) and `invoiceVersion` (counts) both use it, so the two can never disagree.
 */
export function invoiceVersionOf(payments: number, refunds: number, voided: boolean): number {
  return payments + refunds + (voided ? 1 : 0);
}

/** `invoiceVersionOf` from the database (GET /invoices/:id/refundable, POST /invoices/:id/refunds). */
export async function invoiceVersion(tx: ScopedTx, invoice: Pick<Invoice, 'id' | 'voidedAt'>): Promise<number> {
  const [payments, refunds] = await Promise.all([tx.payment.count({ where: { invoiceId: invoice.id } }), tx.refund.count({ where: { invoiceId: invoice.id } })]);
  return invoiceVersionOf(payments, refunds, invoice.voidedAt !== null);
}

export function billToOf(r: Pick<Invoice, 'billToName' | 'billToAddress' | 'billToEmail' | 'buyerTaxId' | 'customerId'>, erased: boolean): BillTo {
  return {
    name: r.billToName,
    address: r.billToAddress,
    email: r.billToEmail,
    buyerTaxId: r.buyerTaxId,
    customerId: r.customerId,
    walkIn: r.customerId === null && r.billToName === null,
    customerErased: erased,
  };
}

/** Lines refunded so far (refund lines by invoice line). */
export async function refundedByLine(tx: ScopedTx, lineIds: string[]) {
  const rows = lineIds.length ? await tx.refundLine.findMany({ where: { invoiceLineId: { in: lineIds } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) : [];
  const out = new Map<string, { quantity: number; netMinor: number; taxMinor: number; totalMinor: number }[]>();
  for (const r of rows) out.set(r.invoiceLineId, [...(out.get(r.invoiceLineId) ?? []), { quantity: r.quantity, netMinor: r.netMinor, taxMinor: r.taxMinor, totalMinor: r.totalMinor }]);
  return out;
}

export function invoiceLineDtos(
  lines: readonly InvoiceLine[],
  refunded: Map<string, { quantity: number; totalMinor: number }[]>,
  opts: { today: string; voided: boolean; canViewCost: boolean },
): InvoiceLineDto[] {
  return [...lines]
    .sort((a, b) => a.position - b.position)
    .map((l) => {
      const earlier = refunded.get(l.id) ?? [];
      const refundedQuantity = earlier.reduce((s, r) => s + r.quantity, 0);
      const refundedMinor = earlier.reduce((s, r) => s + r.totalMinor, 0);
      const endsOn = l.warrantyEndsOn ? localDateOf(l.warrantyEndsOn) : null;
      const w = opts.voided ? { status: 'NONE' as const, daysLeft: null } : warrantyStatus(endsOn, opts.today, { refunded: earlier.length > 0 });
      const dto: InvoiceLineDto = {
        id: l.id,
        position: l.position,
        parentLineId: l.parentLineId,
        kind: l.kind as InvoiceLineDto['kind'],
        ticketId: l.ticketId,
        ticketItemId: l.ticketItemId,
        productId: l.productId,
        serviceId: l.serviceId,
        chargeMode: (l.chargeMode as PartChargeMode | null) ?? null,
        description: l.description,
        sku: l.sku,
        quantity: l.quantity,
        listUnitPriceMinor: l.listUnitPriceMinor,
        unitPriceMinor: l.unitPriceMinor,
        priceOverrideReason: (l.priceOverrideReason as PriceChangeReason | null) ?? null,
        lineDiscountMinor: l.lineDiscountMinor,
        lineDiscountPercentBp: l.lineDiscountPercentBp,
        lineDiscountReason: (l.lineDiscountReason as PriceChangeReason | null) ?? null,
        orderDiscountShareMinor: l.orderDiscountShareMinor,
        discountMinor: l.discountMinor,
        taxClass: l.taxClass as TaxClass,
        taxRateId: l.taxRateId,
        taxRateName: l.taxRateName,
        rateMilliPct: l.rateMilliPct,
        grossMinor: l.grossMinor,
        netMinor: l.netMinor,
        taxMinor: l.taxMinor,
        totalMinor: l.totalMinor,
        warrantyDays: l.warrantyDays,
        isCustom: l.kind === 'CUSTOM',
        warrantyEndsOn: endsOn,
        warranty: w,
        warrantyClaim: l.warrantyClaim,
        technicianUserId: l.technicianUserId,
        refundedQuantity,
        refundedMinor,
      };
      if (opts.canViewCost) {
        dto.unitCostMinor = l.unitCostMinor;
        dto.marginMinor = l.unitCostMinor === null ? null : l.netMinor - l.unitCostMinor * l.quantity;
      }
      return dto;
    });
}

export async function loadInvoice(tx: ScopedTx, id: string): Promise<Invoice> {
  const i = await tx.invoice.findFirst({ where: { id } });
  if (!i) throw notFound("This invoice doesn't exist.");
  return i;
}

/** PERF-11: one statement (`invoiceBundle`); was about 23. */
export async function invoiceDetail(
  tx: ScopedTx,
  viewer: Viewer,
  id: string,
  shop: { prefix: string; timezone: string },
  now = new Date(),
): Promise<InvoiceDetail> {
  const b = await invoiceBundle(tx, id);
  const inv = fromJsonRow<Invoice>('Invoice', b.invoice);
  const lines = fromJsonRows<InvoiceLine>('InvoiceLine', b.lines);
  const payments = fromJsonRows<Payment>('Payment', b.payments);
  const refunds = fromJsonRows<Refund>('Refund', b.refunds);
  const names = new Map(b.users.map((u) => [u.userId, firstName(userRefOf(u.userId, u).name)]));
  const sessions = new Map<string, SessionInfo>(
    b.sessions.map((s) => [s.id, { id: s.id, number: s.number, registerId: s.registerId, registerName: s.registerName ?? '', status: s.status as 'OPEN' | 'CLOSED' }]),
  );
  const refunded = new Map<string, { quantity: number; netMinor: number; taxMinor: number; totalMinor: number }[]>();
  for (const r of b.refundLines) refunded.set(r.invoiceLineId, [...(refunded.get(r.invoiceLineId) ?? []), { quantity: r.quantity, netMinor: r.netMinor, taxMinor: r.taxMinor, totalMinor: r.totalMinor }]);
  // invoiceTickets: the lines' tickets in line order, each once.
  const ticketIds: string[] = [];
  for (const l of lines) if (l.ticketId && !ticketIds.includes(l.ticketId)) ticketIds.push(l.ticketId);
  const ticketBy = new Map(b.tickets.map((t) => [t.id, t]));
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
  const depositRows = ticketIds.length ? fromJsonRows<Payment>('Payment', b.deposits) : [];
  const creditable = lineDtos.reduce((s, l) => s + Math.max(0, l.totalMinor - l.refundedMinor), 0);
  const restockable = lineDtos.some((l) => l.productId && l.refundedQuantity < l.quantity);
  const createdByName = names.get(inv.createdByUserId) ?? 'Staff';
  return {
    id: inv.id,
    number: inv.number,
    numberDisplay: inv.numberDisplay,
    issuedAt: iso(inv.issuedAt),
    businessDate: localDateOf(inv.businessDate),
    billToName: inv.billToName,
    customerId: inv.customerId,
    tickets: ticketIds.map((tid) => {
      const t = ticketBy.get(tid);
      return {
        id: tid,
        numberLabel: formatTicketNumber(shop.prefix, t?.number ?? 0),
        deviceLabel: t ? deviceLabel({ brand: t.brand ?? '', model: t.model ?? '' }) : '',
        collectedAt: t?.closedAt && t.collected ? t.closedAt : null,
      };
    }),
    currency: inv.currency as CurrencyCode,
    totalMinor: inv.totalMinor,
    paidMinor: inv.paidMinor,
    balanceDueMinor: inv.balanceDueMinor,
    status: inv.status as InvoiceStatus,
    register: { id: inv.registerId, name: b.registerName ?? '' },
    createdByName,
    billTo: billToOf(inv, b.customerErased),
    note: inv.note,
    pricesIncludeTax: inv.pricesIncludeTax,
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
    payments: paymentDtosOf(payments, names, sessions, voided ? new Set([inv.id]) : new Set()),
    depositsApplied: inv.depositsAppliedMinor > 0 ? depositSummaryDtos(depositRows, names, true) : [],
    refunds: refunds.map((r) => ({
      id: r.id,
      numberDisplay: r.numberDisplay,
      totalMinor: r.totalMinor,
      reason: r.reason as RefundReason,
      createdAt: iso(r.createdAt),
      createdByName: names.get(r.createdByUserId) ?? 'Staff',
    })),
    stockEffects: b.movements.map((m) => ({
      productId: m.productId,
      name: m.productName ?? '',
      quantity: m.quantity,
      kind: m.kind as 'SALE' | 'SALE_RETURN',
      creditNote: m.refundId ? (refundNo.get(m.refundId) ?? null) : null,
    })),
    emails: b.messages.map((m) => ({ messageId: m.id, toMasked: m.to ? maskAddress(m.to) : '', status: m.status as MessageStatus, at: m.createdAt })),
    void: voided ? { at: iso(inv.voidedAt!), byName: names.get(inv.voidedByUserId ?? '') ?? 'Staff', reason: inv.voidReason as VoidReason, note: inv.voidNote } : null,
    actions: {
      void: { allowed: check.ok, reason: check.ok ? null : check.reason, until: until ? iso(until) : null, creatorName: createdByName },
      refund: canRefund && !voided && (creditable > 0 || restockable),
      takePayment: hasPermission(viewer.role, 'pos.sell') && !voided && inv.balanceDueMinor > 0,
    },
    version: invoiceVersionOf(payments.length, refunds.length, voided),
  };
}

// ---------- Credit notes ----------

export async function refundDetail(tx: ScopedTx, id: string, shop: { prefix: string }): Promise<RefundDetail> {
  const r = await tx.refund.findFirst({ where: { id } });
  if (!r) throw notFound();
  const [lines, payments, invoice, ticket, customer, sessions, names] = await Promise.all([
    tx.refundLine.findMany({ where: { refundId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    tx.payment.findMany({ where: { refundId: id, kind: { in: ['REFUND', 'DEPOSIT_RETURN'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    r.invoiceId ? tx.invoice.findFirst({ where: { id: r.invoiceId }, select: { id: true, numberDisplay: true, issuedAt: true, currency: true } }) : null,
    r.ticketId ? tx.ticket.findFirst({ where: { id: r.ticketId }, select: { id: true, number: true, currency: true } }) : null,
    r.customerId ? tx.customer.findFirst({ where: { id: r.customerId }, select: { erasedAt: true } }) : null,
    sessionInfos(tx, [r.sessionId]),
    firstNames(tx, [r.createdByUserId]),
  ]);
  const invLines = lines.length ? await tx.invoiceLine.findMany({ where: { id: { in: lines.map((l) => l.invoiceLineId) } }, select: { id: true, description: true, taxClass: true } }) : [];
  const lineBy = new Map(invLines.map((l) => [l.id, l]));
  const s = sessions.get(r.sessionId);
  const totals = computeTicketTotals(
    lines.map((l) => ({
      grossMinor: l.totalMinor,
      netMinor: l.netMinor,
      taxMinor: l.taxMinor,
      totalMinor: l.totalMinor,
      discountMinor: 0,
      taxClass: (lineBy.get(l.invoiceLineId)?.taxClass ?? 'GOODS') as TaxClass,
      taxRateName: l.taxRateName,
      rateMilliPct: l.rateMilliPct,
    })),
  );
  return {
    id: r.id,
    kind: r.kind as 'INVOICE' | 'DEPOSIT',
    number: r.number,
    numberDisplay: r.numberDisplay,
    invoice: invoice ? { id: invoice.id, numberDisplay: invoice.numberDisplay, issuedAt: iso(invoice.issuedAt) } : null,
    ticket: ticket ? { id: ticket.id, numberLabel: formatTicketNumber(shop.prefix, ticket.number) } : null,
    billTo: billToOf(r, customer?.erasedAt != null),
    reason: r.reason as RefundReason,
    note: r.note,
    currency: (invoice?.currency ?? ticket?.currency ?? 'USD') as CurrencyCode,
    netMinor: r.netMinor,
    taxMinor: r.taxMinor,
    totalMinor: r.totalMinor,
    taxLines: totals.taxLines,
    paidOutMinor: r.paidOutMinor,
    balanceReducedMinor: r.balanceReducedMinor,
    lines: lines.map((l) => ({
      id: l.id,
      invoiceLineId: l.invoiceLineId,
      description: lineBy.get(l.invoiceLineId)?.description ?? '',
      quantity: l.quantity,
      netMinor: l.netMinor,
      taxMinor: l.taxMinor,
      totalMinor: l.totalMinor,
      taxRateName: l.taxRateName,
      rateMilliPct: l.rateMilliPct,
      restockedQuantity: l.restockedQuantity,
    })),
    payments: await paymentDtos(tx, payments),
    session: { id: r.sessionId, number: s?.number ?? 0, registerName: s?.registerName ?? '' },
    businessDate: localDateOf(r.businessDate),
    createdByName: names.get(r.createdByUserId) ?? 'Staff',
    createdAt: iso(r.createdAt),
  };
}

// ---------- Ticket payment summary (contract ask 3) ----------

export async function ticketPaymentSummary(tx: ScopedTx, t: Ticket, canSell: boolean): Promise<TicketPaymentSummary> {
  const [payments, invoice, refunds] = await Promise.all([
    tx.payment.findMany({ where: { ticketId: t.id, kind: { in: ['DEPOSIT', 'DEPOSIT_RETURN'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    t.invoiceId ? tx.invoice.findFirst({ where: { id: t.invoiceId } }) : null,
    tx.$queryRaw<TicketRefundRow[]>`
      SELECT r."id", r."numberDisplay", r."totalMinor", r."paidOutMinor", r."kind" FROM "refunds" r
       WHERE r."shopId" = app_current_shop_id()
         AND (r."ticketId" = ${t.id}
              OR r."invoiceId" IN (SELECT l."invoiceId" FROM "invoice_lines" l WHERE l."shopId" = r."shopId" AND l."ticketId" = ${t.id}))
       ORDER BY r."createdAt", r."id"`,
  ]);
  const names = await firstNames(tx, payments.filter((p) => p.kind === 'DEPOSIT').map((d) => d.createdByUserId));
  return ticketPaymentSummaryOf(t, { payments, invoice, refunds, names }, canSell);
}

export interface TicketRefundRow {
  id: string;
  numberDisplay: string | null;
  totalMinor: number;
  paidOutMinor: number;
  kind: string;
}

/**
 * `ticketPaymentSummary` without the reads (PERF-11: the ticket detail loads them in one statement). `payments` = the
 * ticket's DEPOSIT and DEPOSIT_RETURN rows, `refunds` = its credit notes (oldest first), `names` = depositors' first names.
 */
export function ticketPaymentSummaryOf(
  t: Pick<Ticket, 'paymentState' | 'quoteTotalMinor' | 'statusCategory' | 'invoiceId' | 'currency'>,
  data: {
    payments: readonly DepositRow[];
    invoice: Pick<Invoice, 'id' | 'numberDisplay' | 'status' | 'totalMinor' | 'paidMinor' | 'balanceDueMinor'> | null;
    refunds: readonly TicketRefundRow[];
    names: ReadonlyMap<string, string>;
  },
  canSell: boolean,
): TicketPaymentSummary {
  const { payments, invoice, refunds } = data;
  const net = payments.reduce((s, p) => s + p.amountMinor, 0);
  return {
    state: t.paymentState as TicketPaymentState,
    quoteTotalMinor: t.quoteTotalMinor,
    deposits: depositSummaryDtos(payments, data.names, canSell),
    depositNetMinor: Math.max(0, net),
    invoice: invoice
      ? {
          id: invoice.id,
          numberDisplay: invoice.numberDisplay,
          status: invoice.status as InvoiceStatus,
          totalMinor: invoice.totalMinor,
          paidMinor: invoice.paidMinor,
          balanceDueMinor: invoice.balanceDueMinor,
        }
      : null,
    refunds: refunds.map((r) => ({ id: r.id, numberDisplay: r.numberDisplay, totalMinor: r.kind === 'DEPOSIT' ? r.paidOutMinor : r.totalMinor, kind: r.kind as 'INVOICE' | 'DEPOSIT' })),
    maxDepositMinor: t.statusCategory === 'CLOSED' || t.invoiceId ? 0 : maxDepositMinor(t.quoteTotalMinor, Math.max(0, net), t.currency as CurrencyCode),
  };
}

// ---------- Warranty (§9, E34, E36) ----------

/** An invoice line of a ticket's warranty card (non-void invoices, newest first). */
export interface WarrantyInvoiceLineRow {
  id: string;
  invoiceId: string;
  parentLineId: string | null;
  ticketItemId: string | null;
  description: string;
  totalMinor: number;
  /** YYYY-MM-DD */
  warrantyEndsOn: string | null;
  numberDisplay: string;
}

/** A top-level ticket line for the collection-date warranty (E36), in position order. */
export interface WarrantyItemRow {
  id: string;
  description: string;
  totalMinor: number;
  warrantyDays: number | null;
  kind: string;
  productId: string | null;
  /** The product's warranty days; undefined when the line has no product or the product is not found. */
  productWarrantyDays: number | null | undefined;
}

/**
 * A ticket's covered lines: the lines of its newest non-void invoice; for a ticket collected without an invoice
 * (pre-Sprint-5 or zero-total), its own lines from the collection date (E36). Otherwise none.
 * PERF-11: explicit columns (no enum columns, so no `pg_type` lookups with `pgbouncer=true`).
 */
export async function ticketWarrantyLines(
  tx: ScopedTx,
  t: Pick<Ticket, 'id' | 'number' | 'closedAt' | 'statusId'>,
  shop: { prefix: string; timezone: string },
  now = new Date(),
): Promise<WarrantyLine[]> {
  const lines = await tx.$queryRaw<(Omit<WarrantyInvoiceLineRow, 'warrantyEndsOn'> & { warrantyEndsOn: Date | null })[]>`
    SELECT l."id", l."invoiceId", l."parentLineId", l."ticketItemId", l."description", l."totalMinor", l."warrantyEndsOn", i."numberDisplay"
      FROM "invoice_lines" l JOIN "invoices" i ON i."shopId" = l."shopId" AND i."id" = l."invoiceId"
     WHERE l."shopId" = app_current_shop_id() AND l."ticketId" = ${t.id} AND i."voidedAt" IS NULL
     ORDER BY i."issuedAt" DESC, l."position"`;
  if (lines.length) {
    const rows = lines.map((l) => ({ ...l, warrantyEndsOn: l.warrantyEndsOn ? localDateOf(l.warrantyEndsOn) : null }));
    const mine = newestInvoiceLines(rows);
    const refunded = await refundedByLine(tx, mine.map((l) => l.id));
    return invoiceWarrantyLines(mine, new Set([...refunded].filter(([, r]) => r.length > 0).map(([id]) => id)), t, shop, now);
  }
  const collectedStatus = await tx.ticketStatus.findFirst({ where: { id: t.statusId, systemRole: 'COLLECTED' }, select: { id: true } });
  if (!collectedStatus || !t.closedAt) return [];
  const [items, settings] = await Promise.all([
    tx.ticketItem.findMany({ where: { ticketId: t.id, parentItemId: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
    tx.shopSalesSettings.findFirst({ select: { defaultProductWarrantyDays: true } }),
  ]);
  const products = await tx.product.findMany({ where: { id: { in: items.map((i) => i.productId).filter((x): x is string => !!x) } }, select: { id: true, warrantyDays: true } });
  const productDays = new Map(products.map((p) => [p.id, p.warrantyDays]));
  return collectionWarrantyLines(
    items.map((i) => ({ ...i, productWarrantyDays: i.productId ? productDays.get(i.productId) : undefined })),
    settings?.defaultProductWarrantyDays ?? 90,
    { ...t, closedAt: t.closedAt },
    shop,
    now,
  );
}

/** The lines of the newest invoice (the first row's), top-level only. */
export function newestInvoiceLines<L extends Pick<WarrantyInvoiceLineRow, 'invoiceId' | 'parentLineId'>>(lines: readonly L[]): L[] {
  if (lines.length === 0) return [];
  const newest = lines[0]!.invoiceId;
  return lines.filter((l) => l.invoiceId === newest && !l.parentLineId);
}

/** Warranty lines from invoice lines (`refunded` = ids of lines with any refund line). */
export function invoiceWarrantyLines(
  mine: readonly WarrantyInvoiceLineRow[],
  refunded: ReadonlySet<string>,
  t: Pick<Ticket, 'number'>,
  shop: { prefix: string; timezone: string },
  now: Date,
): WarrantyLine[] {
  const today = businessDate(now, shop.timezone);
  const numberLabel = formatTicketNumber(shop.prefix, t.number);
  return mine.map((l) => {
    const endsOn = l.warrantyEndsOn;
    const w = warrantyStatus(endsOn, today, { refunded: refunded.has(l.id) });
    return {
      invoiceLineId: l.id,
      ticketItemId: l.ticketItemId,
      invoiceNumberDisplay: l.numberDisplay,
      ticketNumberLabel: numberLabel,
      description: l.description,
      priceMinor: l.totalMinor,
      status: w.status,
      endsOn,
      daysLeft: w.daysLeft,
      basedOnCollection: false,
    };
  });
}

/** Warranty lines from the collection date (E36): a COLLECTED ticket without invoice lines. */
export function collectionWarrantyLines(
  items: readonly WarrantyItemRow[],
  defaultProductWarrantyDays: number,
  t: Pick<Ticket, 'number'> & { closedAt: Date },
  shop: { prefix: string; timezone: string },
  now: Date,
): WarrantyLine[] {
  const today = businessDate(now, shop.timezone);
  const numberLabel = formatTicketNumber(shop.prefix, t.number);
  const collectedOn = businessDate(t.closedAt, shop.timezone);
  return items.map((i) => {
    const days = i.warrantyDays ?? (i.kind === 'PART' && i.productId ? partWarrantyDays(i.productWarrantyDays, defaultProductWarrantyDays) : null);
    const endsOn = warrantyEndsOn(collectedOn, days);
    const w = warrantyStatus(endsOn, today);
    return {
      invoiceLineId: null,
      ticketItemId: i.id,
      invoiceNumberDisplay: null,
      ticketNumberLabel: numberLabel,
      description: i.description,
      priceMinor: i.totalMinor,
      status: w.status,
      endsOn,
      daysLeft: w.daysLeft,
      basedOnCollection: true,
    };
  });
}
