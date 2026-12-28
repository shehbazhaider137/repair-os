/**
 * Sprint 7 §3 imports: the payloads a committed batch row carries (what the background run applies) and the customer
 * matching shared by the dry run (apps/api import-plan.ts) and the run (./runner.ts, apps/worker). Matching runs again
 * when a chunk is applied, so a customer created between the dry run and the commit is never duplicated or overwritten.
 * Moved from apps/api in Sprint 8 (PERF-10) so the worker can run imports.
 */
import type { ScopedTx } from '../tenant';

// ---------- Payloads (what the commit applies) ----------

export interface DevicePayload {
  type: 'PHONE' | 'TABLET' | 'LAPTOP' | 'DESKTOP' | 'CONSOLE' | 'WATCH' | 'OTHER';
  brand: string;
  model: string;
  colour: string | null;
  imei: string | null;
  serial: string | null;
  notes: string | null;
}

export interface CustomerPayload {
  kind: 'PERSON' | 'BUSINESS';
  firstName: string | null;
  lastName: string | null;
  businessName: string | null;
  businessContactName: string | null;
  displayName: string;
  email: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  region: string | null;
  postcode: string | null;
  notes: string | null;
  externalId: string | null;
  phones: string[];
  /** Marketing consent from the file (G18): granted channels with the given date (or null = import time). */
  consent: { channels: ('SMS' | 'EMAIL' | 'WHATSAPP')[]; at: string | null } | null;
}

export interface Ident {
  externalId: string | null;
  phones: string[];
  email: string | null;
}

export interface CustomerRowPayload {
  type: 'customer';
  /** The first row of this customer in the file (itself for the head row). */
  headRow: number;
  /** Head rows only. */
  customer: CustomerPayload | null;
  device: DevicePayload | null;
  ident: Ident;
}

export interface TicketRowPayload {
  type: 'ticket';
  externalRef: string;
  checkedInAt: string | null;
  due: { date: string; time: string | null } | null;
  statusId: string;
  customer: CustomerPayload;
  ident: Ident;
  device: DevicePayload;
  problem: string;
  accessories: string | null;
  conditionNotes: string | null;
  internalNote: string | null;
  assigneeUserId: string | null;
  estimateMinor: number | null;
  depositMinor: number | null;
  priority: 'NORMAL' | 'URGENT';
  /**
   * Sprint 7 review S3: the file row whose customer this row reuses (an earlier row naming the same customer by
   * customer ID, phone or email). Absent on the first row of a customer (it creates or matches it).
   */
  customerHeadRow?: number;
}

export type RowPayload = CustomerRowPayload | TicketRowPayload;

/** What an applied row created or used (`import_batch_rows.entityIds`). */
export interface EntityIds {
  customerId?: string | null;
  customerCreated?: boolean;
  deviceId?: string | null;
  deviceCreated?: boolean;
  ticketId?: string;
  number?: number;
}

/** Keys a customer identity is matched by (customer ID, each phone, email), for in-file grouping. */
export function identKeys(i: Ident): string[] {
  return [...(i.externalId ? [`x:${i.externalId.toLowerCase()}`] : []), ...i.phones.map((ph) => `p:${ph}`), ...(i.email ? [`e:${i.email.toLowerCase()}`] : [])];
}

// ---------- Lookups ----------

export interface ExistingCustomer {
  id: string;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  region: string | null;
  postcode: string | null;
  notes: string | null;
  externalId: string | null;
  phone: string | null;
  phoneCount: number;
}

/**
 * Existing (not erased) customers matching each identity: `external_id` first, then phone (E.164, any of the
 * customer's phones), then email (case-insensitive). Name alone never matches.
 */
export async function matchCustomers(tx: ScopedTx, idents: readonly Ident[]): Promise<(string | null)[]> {
  const ext = [...new Set(idents.map((i) => i.externalId?.toLowerCase()).filter((x): x is string => !!x))];
  const phones = [...new Set(idents.flatMap((i) => i.phones))];
  const emails = [...new Set(idents.map((i) => i.email?.toLowerCase()).filter((x): x is string => !!x))];
  const [byExt, byPhone, byEmail] = await Promise.all([
    ext.length
      ? tx.$queryRaw<{ k: string; id: string }[]>`
          SELECT lower(c."externalId") AS "k", c."id" FROM "customers" c
           WHERE c."shopId" = app_current_shop_id() AND c."erasedAt" IS NULL AND lower(c."externalId") = ANY(${ext}::text[])`
      : [],
    phones.length
      ? tx.$queryRaw<{ k: string; id: string }[]>`
          SELECT DISTINCT ON (p."e164") p."e164" AS "k", c."id" FROM "customer_phones" p
            JOIN "customers" c ON c."shopId" = p."shopId" AND c."id" = p."customerId"
           WHERE p."shopId" = app_current_shop_id() AND c."erasedAt" IS NULL AND p."e164" = ANY(${phones}::text[])
           ORDER BY p."e164", c."archivedAt" NULLS FIRST, c."createdAt", c."id"`
      : [],
    emails.length
      ? tx.$queryRaw<{ k: string; id: string }[]>`
          SELECT DISTINCT ON (lower(c."email")) lower(c."email") AS "k", c."id" FROM "customers" c
           WHERE c."shopId" = app_current_shop_id() AND c."erasedAt" IS NULL AND lower(c."email") = ANY(${emails}::text[])
           ORDER BY lower(c."email"), c."archivedAt" NULLS FIRST, c."createdAt", c."id"`
      : [],
  ]);
  const e = new Map(byExt.map((r) => [r.k, r.id]));
  const p = new Map(byPhone.map((r) => [r.k, r.id]));
  const m = new Map(byEmail.map((r) => [r.k, r.id]));
  return idents.map((i) => {
    if (i.externalId && e.has(i.externalId.toLowerCase())) return e.get(i.externalId.toLowerCase())!;
    for (const ph of i.phones) if (p.has(ph)) return p.get(ph)!;
    if (i.email && m.has(i.email.toLowerCase())) return m.get(i.email.toLowerCase())!;
    return null;
  });
}

export async function loadExistingCustomers(tx: ScopedTx, ids: readonly string[]): Promise<Map<string, ExistingCustomer>> {
  if (!ids.length) return new Map();
  const rows = await tx.$queryRaw<ExistingCustomer[]>`
    SELECT c."id", c."displayName", c."firstName", c."lastName", c."email", c."addressLine1", c."addressLine2", c."city",
           c."region", c."postcode", c."notes", c."externalId",
           (SELECT p."e164" FROM "customer_phones" p WHERE p."shopId" = c."shopId" AND p."customerId" = c."id" ORDER BY p."isPrimary" DESC, p."position" LIMIT 1) AS "phone",
           (SELECT count(*)::int FROM "customer_phones" p WHERE p."shopId" = c."shopId" AND p."customerId" = c."id") AS "phoneCount"
      FROM "customers" c WHERE c."shopId" = app_current_shop_id() AND c."id" = ANY(${[...new Set(ids)]}::text[])`;
  return new Map(rows.map((r) => [r.id, { ...r, phoneCount: Number(r.phoneCount) }]));
}

/** "Fill in empty fields only" (IM3.6): the fields this row would set on the existing customer. */
export function fillableFields(existing: ExistingCustomer, c: CustomerPayload, externalIdTaken: boolean): Partial<Record<string, string>> & { phones?: string[] } {
  const out: Partial<Record<string, string>> & { phones?: string[] } = {};
  const fields = ['email', 'addressLine1', 'addressLine2', 'city', 'region', 'postcode', 'notes'] as const;
  for (const f of fields) if (!existing[f] && c[f]) out[f] = c[f]!;
  if (!existing.externalId && c.externalId && !externalIdTaken) out.externalId = c.externalId;
  if (existing.phoneCount === 0 && c.phones.length) out.phones = c.phones;
  return out;
}
