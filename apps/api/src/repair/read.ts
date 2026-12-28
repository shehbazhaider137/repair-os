/**
 * Read-side helpers shared by the Sprint 2 services: shop context, user/status references, and the contract DTOs
 * for customers, devices and tickets. Everything runs inside the caller's `tenantDb(...).tx` (RLS applies).
 * Passcode columns are never selected here (only `passcodeKeyVersion`, to know one is on file).
 */
import {
  type BusinessHoursWeek,
  type SignatureMode,
  type ChecklistItemKey,
  type ChecklistResult,
  completeChecklist,
  type CountryCode,
  type CurrencyCode,
  type CustomerDetail,
  currentConsent,
  type Device as DeviceDto,
  type StatusRef,
  type TicketDetail,
  type TicketLink,
  type TicketListItem,
  type TicketStatus as TicketStatusDto,
  formatTicketNumber,
  isOverdue,
  REOPEN_WINDOW_DAYS,
  type StatusCategory,
  type StatusColour,
  type UserRef,
  type AccessoryCode,
  type IssueCode,
  type CancelReason,
  type DeviceType,
} from '@repairos/contracts';
import { fromJsonRow, fromJsonRows, type Prisma, type QuoteRevision, type ScopedTx, type Ticket, type TicketItem, type TicketStatus as StatusRow } from '@repairos/db';
import { notFound } from '../common/errors';
import { type LineViewer, quoteSummary, revisionDtosOf } from '../quotes/quote-read';
import type { SignatureContext, TicketPaymentState } from '@repairos/contracts';
import { firstName } from '../sales/money';
import { collectionWarrantyLines, invoiceWarrantyLines, newestInvoiceLines, ticketPaymentSummaryOf, ticketWarrantyLines } from '../sales/sales-read';
import { detailBundle, jsonDate, jsonTime, userRefOf } from './detail-bundle';
import { toWeek } from '../shop-settings/shop-settings.service';
import { lockCustomers } from './locks';

export { lockCustomers };

export interface ShopInfo {
  id: string;
  name: string;
  country: CountryCode;
  currency: CurrencyCode;
  locale: string;
  timezone: string;
  pricesIncludeTax: boolean;
  hours: BusinessHoursWeek;
  prefix: string;
  turnaroundDays: number;
  deletePasscodeOnClose: boolean;
  /** Sprint 4 BK5: ShopTicketSettings signature modes (defaults when the row is missing). */
  signatureModes: { intake: SignatureMode; pickup: SignatureMode };
}

interface ShopInfoRow {
  id: string;
  name: string;
  country: CountryCode;
  currency: CurrencyCode;
  locale: string;
  timezone: string;
  pricesIncludeTax: boolean;
  numberPrefix: string | null;
  defaultTurnaroundDays: number | null;
  deletePasscodeOnClose: boolean | null;
  intakeSignature: string | null;
  pickupSignature: string | null;
  hours: { weekday: number; isOpen: boolean; opensAt: string | null; closesAt: string | null }[];
}

/** The transaction's shop with its hours and ticket settings, in one round trip (every Sprint 2 request needs it). */
export async function loadShopInfo(tx: ScopedTx): Promise<ShopInfo> {
  const [shop] = await tx.$queryRaw<ShopInfoRow[]>`
    SELECT s."id", s."name", s."country"::text AS "country", s."currency"::text AS "currency", s."locale", s."timezone",
           s."pricesIncludeTax", st."numberPrefix", st."defaultTurnaroundDays", st."deletePasscodeOnClose",
           st."intakeSignature", st."pickupSignature",
           (SELECT coalesce(json_agg(json_build_object('weekday', h."weekday", 'isOpen', h."isOpen", 'opensAt', h."opensAt",
                                                       'closesAt', h."closesAt") ORDER BY h."weekday"), '[]'::json)
              FROM "business_hours" h WHERE h."shopId" = s."id") AS "hours"
    FROM "shops" s LEFT JOIN "shop_ticket_settings" st ON st."shopId" = s."id"
    WHERE s."id" = app_current_shop_id()`;
  if (!shop) throw notFound();
  return {
    id: shop.id,
    name: shop.name,
    country: shop.country,
    currency: shop.currency,
    locale: shop.locale,
    timezone: shop.timezone,
    pricesIncludeTax: shop.pricesIncludeTax,
    hours: toWeek(shop.hours as Parameters<typeof toWeek>[0]),
    prefix: shop.numberPrefix ?? 'T-',
    turnaroundDays: shop.defaultTurnaroundDays ?? 2,
    deletePasscodeOnClose: shop.deletePasscodeOnClose ?? true,
    signatureModes: {
      intake: (shop.intakeSignature ?? 'OPTIONAL') as SignatureMode,
      pickup: (shop.pickupSignature ?? 'OFF') as SignatureMode,
    },
  };
}

const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

// ---------- Users ----------

/**
 * userId → UserRef (name + whether still an ACTIVE member of this shop). Unknown ids → "Former member".
 * PERF-01: one statement (the Prisma `include` of the user was a second one). The memberships are limited to the
 * transaction's shop explicitly: under RLS `memberships_self_read` would also show the viewer's rows in other shops.
 */
export async function userRefs(tx: ScopedTx, ids: Iterable<string | null | undefined>): Promise<Map<string, UserRef>> {
  const unique = [...new Set([...ids].filter((x): x is string => !!x))];
  const out = new Map<string, UserRef>();
  if (unique.length === 0) return out;
  const members = await tx.$queryRaw<{ userId: string; status: string; name: string }[]>`
    SELECT m."userId", m."status"::text AS "status", u."name"
      FROM "memberships" m JOIN "users" u ON u."id" = m."userId"
     WHERE m."shopId" = app_current_shop_id() AND m."userId" = ANY(${unique}::text[])`;
  for (const m of members) out.set(m.userId, { userId: m.userId, name: m.name, active: m.status === 'ACTIVE' });
  for (const id of unique) if (!out.has(id)) out.set(id, { userId: id, name: 'Former member', active: false });
  return out;
}

export const nameRef = (u: UserRef | undefined | null) => (u ? { userId: u.userId, name: u.name } : null);

// ---------- Statuses ----------

export type StatusMap = Map<string, StatusRow>;

export async function statusMap(tx: ScopedTx): Promise<StatusMap> {
  const rows = await tx.ticketStatus.findMany({ orderBy: [{ position: 'asc' }, { id: 'asc' }] });
  return new Map(rows.map((r) => [r.id, r]));
}

export function toStatusRef(s: StatusRow): StatusRef {
  return {
    id: s.id,
    name: s.name,
    category: s.category as StatusCategory,
    colour: s.colour as StatusColour,
    systemRole: s.systemRole,
  };
}

export function statusRefOf(statuses: StatusMap, id: string): StatusRef {
  const s = statuses.get(id);
  if (!s) throw new Error(`Unknown status ${id}`);
  return toStatusRef(s);
}

export function toTicketStatusDto(s: StatusRow, ticketCount: number): TicketStatusDto {
  return {
    ...toStatusRef(s),
    position: s.position,
    isHidden: s.isHidden,
    notifyCustomer: s.notifyCustomer,
    requiresNote: s.requiresNote,
    ticketCount,
    createdAt: iso(s.createdAt),
    updatedAt: iso(s.updatedAt),
  };
}

export function ticketLink(prefix: string, t: { id: string; number: number }): TicketLink {
  return { id: t.id, number: t.number, numberLabel: formatTicketNumber(prefix, t.number) };
}

// ---------- Devices ----------

/** Device columns every read uses (never the ciphertext/IV/tag). */
export const DEVICE_SELECT = {
  id: true,
  customerId: true,
  type: true,
  brand: true,
  model: true,
  colour: true,
  imei: true,
  serial: true,
  notes: true,
  lockType: true,
  passcodeKeyVersion: true,
  passcodeSetAt: true,
  passcodeViewCount: true,
  passcodeLastViewedAt: true,
  passcodeLastViewedByUserId: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DeviceSelect;
export type DeviceRow = Prisma.DeviceGetPayload<{ select: typeof DEVICE_SELECT }>;

/** Device rows → contract `Device` (ticket counts, open ticket, last ticket, last viewer resolved in batch). */
export async function deviceDtos(tx: ScopedTx, rows: DeviceRow[], prefix: string): Promise<DeviceDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [stats, open, viewers] = await Promise.all([
    tx.ticket.groupBy({ by: ['deviceId'], where: { deviceId: { in: ids } }, _count: { _all: true }, _max: { createdAt: true } }),
    tx.ticket.findMany({
      where: { deviceId: { in: ids }, statusCategory: { not: 'CLOSED' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, number: true, deviceId: true },
    }),
    userRefs(tx, rows.map((r) => r.passcodeLastViewedByUserId)),
  ]);
  const statBy = new Map(stats.map((s) => [s.deviceId, s]));
  const openBy = new Map<string, { id: string; number: number }>();
  for (const t of open) if (!openBy.has(t.deviceId)) openBy.set(t.deviceId, t);
  return rows.map((r) => {
    const st = statBy.get(r.id);
    const openTicket = openBy.get(r.id);
    return {
      id: r.id,
      customerId: r.customerId,
      type: r.type,
      brand: r.brand,
      model: r.model,
      colour: r.colour,
      imei: r.imei,
      serial: r.serial,
      notes: r.notes,
      lockType: r.lockType,
      passcodeOnFile: r.passcodeKeyVersion !== null,
      passcodeSetAt: r.passcodeKeyVersion !== null ? isoOrNull(r.passcodeSetAt) : null,
      passcodeViewCount: r.passcodeViewCount,
      passcodeLastViewedAt: isoOrNull(r.passcodeLastViewedAt),
      passcodeLastViewedBy: nameRef(viewers.get(r.passcodeLastViewedByUserId ?? '')),
      ticketCount: st?._count._all ?? 0,
      openTicket: openTicket ? ticketLink(prefix, openTicket) : null,
      lastTicketAt: isoOrNull(st?._max.createdAt),
      archivedAt: isoOrNull(r.archivedAt),
      createdAt: iso(r.createdAt),
      updatedAt: iso(r.updatedAt),
    };
  });
}

export async function deviceDto(tx: ScopedTx, id: string, prefix: string): Promise<DeviceDto> {
  const row = await tx.device.findFirst({ where: { id }, select: DEVICE_SELECT });
  if (!row) throw notFound();
  return (await deviceDtos(tx, [row], prefix))[0]!;
}

// ---------- Customers ----------

export const PHONE_ORDER = [{ position: 'asc' }, { id: 'asc' }] satisfies Prisma.CustomerPhoneOrderByWithRelationInput[];

export function toPhoneDto(p: { id: string; e164: string; label: string; isPrimary: boolean; position: number }) {
  return { id: p.id, e164: p.e164, label: p.label as 'MOBILE', isPrimary: p.isPrimary, position: p.position };
}

/** primary phone (E.164) per customer id. */
export async function primaryPhones(tx: ScopedTx, customerIds: string[]): Promise<Map<string, string>> {
  if (customerIds.length === 0) return new Map();
  const rows = await tx.customerPhone.findMany({ where: { customerId: { in: customerIds }, isPrimary: true }, select: { customerId: true, e164: true } });
  return new Map(rows.map((r) => [r.customerId, r.e164]));
}

/** GET /api/customers/:id shape. Erased (or missing) → 404. */
export async function customerDetail(tx: ScopedTx, id: string): Promise<CustomerDetail> {
  const c = await tx.customer.findFirst({ where: { id, erasedAt: null } });
  if (!c) throw notFound();
  const [phones, events, ticketCount, deviceCount, owed] = await Promise.all([
    tx.customerPhone.findMany({ where: { customerId: id }, orderBy: PHONE_ORDER }),
    tx.customerConsentEvent.findMany({ where: { customerId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    tx.ticket.count({ where: { customerId: id } }),
    tx.device.count({ where: { customerId: id, archivedAt: null } }),
    // Sprint 5 (G19): money the customer still owes on non-void invoices.
    tx.invoice.aggregate({ where: { customerId: id, voidedAt: null }, _sum: { balanceDueMinor: true } }),
  ]);
  const users = await userRefs(tx, [c.createdByUserId, ...events.map((e) => e.recordedByUserId)]);
  const consent = currentConsent(
    events.map((e) => ({
      channel: e.channel,
      purpose: e.purpose,
      state: e.state,
      source: e.source,
      createdAt: iso(e.createdAt),
      recordedBy: nameRef(users.get(e.recordedByUserId ?? '')),
    })),
  );
  const primary = phones.find((p) => p.isPrimary);
  return {
    id: c.id,
    kind: c.kind,
    displayName: c.displayName,
    businessContactName: c.businessContactName,
    primaryPhone: primary?.e164 ?? null,
    email: c.email,
    tags: c.tags,
    openTicketCount: c.openTicketCount,
    lastVisitAt: isoOrNull(c.lastVisitAt),
    createdAt: iso(c.createdAt),
    archivedAt: isoOrNull(c.archivedAt),
    firstName: c.firstName,
    lastName: c.lastName,
    businessName: c.businessName,
    phones: phones.map(toPhoneDto),
    whatsappPhoneId: phones.find((p) => p.isWhatsapp)?.id ?? null,
    addressLine1: c.addressLine1,
    addressLine2: c.addressLine2,
    city: c.city,
    region: c.region,
    postcode: c.postcode,
    notes: c.notes,
    preferredChannel: c.preferredChannel ?? 'SMS',
    serviceOptOutSms: c.serviceOptOutSms,
    serviceOptOutEmail: c.serviceOptOutEmail,
    serviceOptOutWhatsapp: c.serviceOptOutWhatsapp,
    consent,
    ticketCount,
    deviceCount,
    balanceDueMinor: owed._sum.balanceDueMinor ?? 0,
    version: c.version,
    createdBy: nameRef(users.get(c.createdByUserId ?? '')),
    updatedAt: iso(c.updatedAt),
    externalId: c.externalId,
    importBatchId: c.importBatchId,
  };
}

/** Customer counters (openTicketCount, lastVisitAt): in @repairos/db since Sprint 8 (PERF-10; the worker's import runner). */
export { refreshCustomerCounters } from '@repairos/db';

// ---------- Tickets ----------

export const REOPEN_WINDOW_MS = REOPEN_WINDOW_DAYS * 86_400_000;

/** Full ticket detail (also the response of every ticket mutation). Missing → 404. */
/** `viewer`: Sprint 4 line cost fields (`unitCostMinor`, `quote.margin`) only for `inventory.view_cost`. */
/**
 * PERF-07: check-in reads its response BEFORE it takes the ticket number (the number is the last statement), so the
 * detail carries the provisional number in the two places a brand-new ticket's own number appears: the ticket itself
 * and its device's open ticket (the newest open ticket of the device is this one). Nothing else can reference a ticket
 * created in the same transaction.
 */
export function withAssignedNumber(detail: TicketDetail, number: number, prefix: string): TicketDetail {
  const link = ticketLink(prefix, { id: detail.id, number });
  const openTicket = detail.device.openTicket;
  return {
    ...detail,
    number,
    numberLabel: link.numberLabel,
    device: { ...detail.device, openTicket: openTicket && openTicket.id === detail.id ? link : openTicket },
  };
}

/**
 * PERF-11: one statement (`detailBundle`); more only for a warranty ticket's covered lines (`warrantyOf`) and the
 * newest quote revision's decision, terms and users.
 */
export async function ticketDetail(tx: ScopedTx, id: string, shop: ShopInfo, now = new Date(), viewer?: LineViewer): Promise<TicketDetail> {
  const b = await detailBundle(tx, id);
  if (!b.customerId || !b.deviceId) throw notFound();
  const t = fromJsonRow<Ticket>('Ticket', b.ticket);
  const items = fromJsonRows<TicketItem>('TicketItem', b.items);
  const [latest] = await revisionDtosOf(tx, b.latestRevision ? [fromJsonRow<QuoteRevision>('QuoteRevision', b.latestRevision)] : [], now);
  const statuses = new Map(b.statuses.map((s) => [s.id, s]));
  const statusRef = (sid: string): StatusRef => {
    const s = statuses.get(sid);
    if (!s) throw new Error(`Unknown status ${sid}`);
    return { id: s.id, name: s.name, category: s.category as StatusCategory, colour: s.colour as StatusColour, systemRole: s.systemRole as StatusRef['systemRole'] };
  };
  const warrantyOf = b.warrantyOfId !== null ? { id: b.warrantyOfId, number: b.warrantyOfNumber!, closedAt: b.warrantyOfClosedAt, statusId: b.warrantyOfStatusId! } : null;
  const quote = await quoteSummary(tx, t, items, now, viewer, {
    users: new Map(b.itemUsers.map((u) => [u.userId, userRefOf(u.userId, u)])),
    onHand: new Map(b.itemProducts.map((p) => [p.id, p.trackStock ? Number(p.onHand ?? 0) : null])),
    latest: latest ?? null,
  });
  const coveredLines = warrantyOf ? await ticketWarrantyLines(tx, warrantyOf, shop, now) : null;
  const payment = ticketPaymentSummaryOf(
    t,
    {
      payments: b.deposits.map((p) => ({ ...p, createdAt: jsonTime(p.createdAt), businessDate: jsonDate(p.businessDate) })),
      invoice:
        b.invoiceId !== null
          ? { id: b.invoiceId, numberDisplay: b.invoiceNumberDisplay, status: b.invoiceStatus, totalMinor: b.invoiceTotalMinor, paidMinor: b.invoicePaidMinor, balanceDueMinor: b.invoiceBalanceDueMinor }
          : null,
      refunds: b.refunds,
      names: new Map(b.deposits.map((p) => [p.createdByUserId, firstName(userRefOf(p.createdByUserId, { name: p.byName, status: p.byStatus }).name)])),
    },
    viewer?.canSell ?? false,
  );
  const mine = newestInvoiceLines(b.warrantyLines);
  const warranty = mine.length
    ? invoiceWarrantyLines(mine, new Set(mine.filter((l) => l.refunded).map((l) => l.id)), t, shop, now)
    : b.warrantyLines.length === 0 && statuses.get(t.statusId)?.systemRole === 'COLLECTED' && t.closedAt
      ? collectionWarrantyLines(
          b.warrantyItems.map((i) => ({ ...i, productWarrantyDays: i.productId && i.productFound ? i.productWarrantyDays : undefined })),
          b.defaultProductWarrantyDays ?? 90,
          { number: t.number, closedAt: t.closedAt },
          shop,
          now,
        )
      : [];
  const viewerRef =
    b.passcodeLastViewedByUserId !== null ? userRefOf(b.passcodeLastViewedByUserId, { name: b.viewerName, status: b.viewerStatus }) : null;
  const device: DeviceDto = {
    id: b.deviceId,
    customerId: b.deviceCustomerId,
    type: b.deviceType as DeviceType,
    brand: b.brand,
    model: b.model,
    colour: b.colour,
    imei: b.imei,
    serial: b.serial,
    notes: b.deviceNotes,
    lockType: b.lockType as DeviceDto['lockType'],
    passcodeOnFile: b.passcodeKeyVersion !== null,
    passcodeSetAt: b.passcodeKeyVersion !== null ? isoOrNull(b.passcodeSetAt) : null,
    passcodeViewCount: b.passcodeViewCount,
    passcodeLastViewedAt: isoOrNull(b.passcodeLastViewedAt),
    passcodeLastViewedBy: nameRef(viewerRef),
    ticketCount: b.deviceTicketCount,
    openTicket: b.openTicketId !== null ? ticketLink(shop.prefix, { id: b.openTicketId, number: b.openTicketNumber! }) : null,
    lastTicketAt: isoOrNull(b.deviceLastTicketAt),
    archivedAt: isoOrNull(b.deviceArchivedAt),
    createdAt: iso(b.deviceCreatedAt),
    updatedAt: iso(b.deviceUpdatedAt),
  };
  const assignee = t.assigneeUserId ? userRefOf(t.assigneeUserId, { name: b.assigneeName, status: b.assigneeStatus }) : null;
  const createdBy = t.createdByUserId ? userRefOf(t.createdByUserId, { name: b.creatorName, status: b.creatorStatus }) : null;
  const erased = b.customerErased;
  const results = Object.fromEntries(b.checklist.map((c) => [c.itemKey, c.result])) as Partial<Record<ChecklistItemKey, ChecklistResult>>;
  const accessoryOrder = (code: string) => ['SIM_CARD', 'SIM_TRAY', 'MEMORY_CARD', 'CASE', 'CHARGER', 'CABLE', 'STYLUS', 'BOX', 'OTHER'].indexOf(code);
  const closed = t.statusCategory === 'CLOSED';
  return {
    id: t.id,
    number: t.number,
    numberLabel: formatTicketNumber(shop.prefix, t.number),
    status: statusRef(t.statusId),
    statusChangedAt: iso(t.statusChangedAt),
    statusBeforeClose: closed && t.statusIdBeforeClose ? statusRef(t.statusIdBeforeClose) : null,
    priority: t.priority,
    customer: {
      id: b.customerId,
      kind: b.customerKind as TicketDetail['customer']['kind'],
      displayName: b.customerName,
      phones: erased ? [] : b.phones.map(toPhoneDto),
      whatsappPhoneId: erased ? null : (b.phones.find((p) => p.isWhatsapp)?.id ?? null),
      email: erased ? null : b.customerEmail,
      preferredChannel: erased ? null : (b.customerChannel as TicketDetail['customer']['preferredChannel']),
      notes: erased ? null : b.customerNotes,
      archived: b.customerArchived,
      erased,
    },
    device: { ...device, previousTicketCount: b.previousTicketCount },
    assignee,
    issues: b.issues.map((i) => ({ code: (i.code as IssueCode | null) ?? null, label: i.label })),
    description: t.description,
    checklist: completeChecklist(b.deviceType as DeviceType, results) as Record<ChecklistItemKey, ChecklistResult>,
    conditionNotes: t.conditionNotes,
    accessories: b.accessories.map((a) => a as AccessoryCode).sort((x, y) => accessoryOrder(x) - accessoryOrder(y)),
    accessoriesOther: t.accessoriesOther,
    estimate: t.estimateMinor === null ? null : { amountMinor: t.estimateMinor, currency: t.currency },
    estimateIncludesTax: shop.pricesIncludeTax,
    dueAt: iso(t.dueAt),
    dueHasTime: t.dueHasTime,
    isOverdue: isOverdue({ statusCategory: t.statusCategory as StatusCategory, dueAt: t.dueAt }, now),
    warrantyOf: warrantyOf ? { ...ticketLink(shop.prefix, warrantyOf), coveredLines: coveredLines ?? [] } : null,
    warrantyTickets: b.warrantyTickets.map((w) => ticketLink(shop.prefix, w)),
    closedAt: isoOrNull(t.closedAt),
    cancelReason: closed ? ((t.cancelReason as CancelReason | null) ?? null) : null,
    cancelNote: closed ? t.cancelNote : null,
    reopenCount: t.reopenCount,
    reopenableUntil: closed && t.closedAt ? new Date(t.closedAt.getTime() + REOPEN_WINDOW_MS).toISOString() : null,
    version: t.version,
    createdBy: nameRef(createdBy),
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
    pricesIncludeTax: t.pricesIncludeTax,
    quote,
    photoCount: b.photoCount,
    signatures: b.signatures.map((sig) => ({
      attachmentId: sig.id,
      context: sig.context as SignatureContext,
      signerName: sig.signerName,
      termsVersionNumber: sig.termsVersionId ? (sig.termsNumber ?? null) : null,
      createdAt: sig.createdAt,
    })),
    signatureModes: shop.signatureModes,
    // Sprint 3 B: messaging flags and the public link
    notificationsMuted: b.muted ?? false,
    hasUnreadReply: b.hasUnreadReply ?? false,
    lastMessageFailed: b.lastMessageFailed ?? false,
    hasPublicLink: b.hasPublicLink,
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

/** Ticket ids → list items, in the given order. */
interface TicketListRow {
  id: string;
  number: number;
  warrantyOfTicketId: string | null;
  description: string | null;
  priority: TicketListItem['priority'];
  dueAt: Date;
  dueHasTime: boolean;
  statusCategory: string;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  quoteTotalMinor: number | null;
  currency: CurrencyCode;
  quoteDeclinedAt: Date | null;
  paymentState: string;
  depositMinor: number;
  balanceDueMinor: number | null;
  assigneeUserId: string | null;
  assigneeName: string | null;
  assigneeStatus: string | null;
  customerId: string;
  customerName: string;
  customerErased: boolean;
  primaryPhone: string | null;
  deviceId: string;
  deviceType: DeviceType;
  brand: string;
  model: string;
  issues: string[];
  statusId: string;
  statusName: string;
  statusColour: string;
  statusSystemRole: StatusRef['systemRole'];
  hasUnreadReply: boolean | null;
  lastMessageFailed: boolean | null;
}

/**
 * List rows (ticket list, dashboard queues) in the order of `ids`. PERF-01 / BF3: one statement (was 8: the tickets,
 * statuses, customers, primary phones, devices, issues, assignees and notification states one query each). Same rules
 * as before: the primary phone is hidden for an erased customer, an assignee without a membership row is "Former
 * member", issues are ordered by position.
 */
export async function ticketListItems(tx: ScopedTx, ids: string[], shop: ShopInfo, now = new Date()): Promise<TicketListItem[]> {
  if (ids.length === 0) return [];
  const rows = await tx.$queryRaw<TicketListRow[]>`
    SELECT t."id", t."number", t."warrantyOfTicketId", t."description", t."priority"::text AS "priority", t."dueAt",
           t."dueHasTime", t."statusCategory", t."createdAt", t."updatedAt", t."closedAt", t."quoteTotalMinor",
           t."currency"::text AS "currency", t."quoteDeclinedAt", t."paymentState", t."depositMinor", t."balanceDueMinor",
           t."assigneeUserId", u."name" AS "assigneeName", m."status"::text AS "assigneeStatus",
           c."id" AS "customerId", c."displayName" AS "customerName", (c."erasedAt" IS NOT NULL) AS "customerErased",
           (SELECT p."e164" FROM "customer_phones" p
             WHERE p."shopId" = t."shopId" AND p."customerId" = c."id" AND p."isPrimary" LIMIT 1) AS "primaryPhone",
           d."id" AS "deviceId", d."type"::text AS "deviceType", d."brand", d."model",
           ARRAY(SELECT i."label" FROM "ticket_issues" i
                  WHERE i."shopId" = t."shopId" AND i."ticketId" = t."id" ORDER BY i."position", i."id") AS "issues",
           s."id" AS "statusId", s."name" AS "statusName", s."colour" AS "statusColour",
           s."systemRole"::text AS "statusSystemRole",
           ns."hasUnreadReply", ns."lastMessageFailed"
      FROM "tickets" t
      JOIN "customers" c ON c."shopId" = t."shopId" AND c."id" = t."customerId"
      JOIN "devices" d ON d."shopId" = t."shopId" AND d."id" = t."deviceId"
      JOIN "ticket_statuses" s ON s."shopId" = t."shopId" AND s."id" = t."statusId"
      LEFT JOIN "memberships" m ON m."shopId" = t."shopId" AND m."userId" = t."assigneeUserId"
      LEFT JOIN "users" u ON u."id" = m."userId"
      LEFT JOIN "ticket_notification_states" ns ON ns."shopId" = t."shopId" AND ns."ticketId" = t."id"
     WHERE t."shopId" = app_current_shop_id() AND t."id" = ANY(${ids}::text[])`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids
    .map((id) => byId.get(id))
    .filter((t): t is TicketListRow => !!t)
    .map((t) => {
      const erased = t.customerErased;
      return {
        id: t.id,
        number: t.number,
        numberLabel: formatTicketNumber(shop.prefix, t.number),
        isWarranty: t.warrantyOfTicketId !== null,
        customer: { id: t.customerId, displayName: t.customerName, primaryPhone: erased ? null : t.primaryPhone, erased },
        device: { id: t.deviceId, type: t.deviceType, brand: t.brand, model: t.model },
        issues: t.issues,
        description: t.description,
        status: { id: t.statusId, name: t.statusName, category: t.statusCategory as StatusCategory, colour: t.statusColour as StatusColour, systemRole: t.statusSystemRole },
        assignee: t.assigneeUserId
          ? t.assigneeStatus !== null
            ? { userId: t.assigneeUserId, name: t.assigneeName ?? '', active: t.assigneeStatus === 'ACTIVE' }
            : { userId: t.assigneeUserId, name: 'Former member', active: false }
          : null,
        priority: t.priority,
        dueAt: iso(t.dueAt),
        dueHasTime: t.dueHasTime,
        isOverdue: isOverdue({ statusCategory: t.statusCategory as StatusCategory, dueAt: t.dueAt }, now),
        createdAt: iso(t.createdAt),
        updatedAt: iso(t.updatedAt),
        closedAt: isoOrNull(t.closedAt),
        quoteTotal: t.quoteTotalMinor === null ? null : { amountMinor: t.quoteTotalMinor, currency: t.currency },
        quoteDeclined: t.quoteDeclinedAt !== null,
        // Sprint 3 B badges
        hasUnreadReply: t.hasUnreadReply ?? false,
        lastMessageFailed: t.lastMessageFailed ?? false,
        // Sprint 5 (§8.7): the list's payment chip.
        payment: { state: t.paymentState as TicketPaymentState, depositMinor: t.depositMinor, balanceDueMinor: t.balanceDueMinor },
      };
    });
}
