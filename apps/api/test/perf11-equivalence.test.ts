/**
 * PERF-11: the one-statement ticket detail (`detailBundle`) and invoice detail (`invoiceBundle`) return exactly what the
 * per-table reads returned before (test/perf11-reference.ts, the Sprint 7 code), for every viewer role, across the
 * states that take different branches: lines with a tracked part, a deposit, an invoice with a credit note, a collected
 * ticket, a warranty ticket, a collection without an invoice, and a voided invoice. Real Postgres, app role + RLS.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Role, TicketDetail } from '@repairos/contracts';
import { PrismaClient } from '@repairos/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service';
import { lineViewer } from '../src/quotes/quote-read';
import { loadShopInfo, ticketDetail } from '../src/repair/read';
import { invoiceDetail } from '../src/sales/sales-read';
import { createTestApp } from './helpers';
import { referenceInvoiceDetail, referenceTicketDetail } from './perf11-reference';
import { checkInExisting, checkInNew } from './s2';
import { addItem, createPart, type ShopTeam, shopTeam, usd } from './s3a';
import { key, openSession, sell, setStatus, ticketWithLine } from './s5';

let app: NestExpressApplication;
let adminDb: PrismaClient;
let prisma: PrismaService;
let team: ShopTeam;
let session: string;
const now = new Date();

beforeAll(async () => {
  app = await createTestApp();
  adminDb = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL_TEST });
  prisma = app.get(PrismaService);
  team = await shopTeam(app, adminDb, 'US', 'PERF-11 equivalence');
  session = await openSession(adminDb, team.owner.agent, team.owner.shopId, 50_000);
});
afterAll(async () => {
  await adminDb?.$disconnect();
  await app?.close();
});

const viewers = (): { userId: string; role: Role }[] => [
  { userId: team.owner.userId, role: 'OWNER' },
  { userId: team.manager.userId, role: 'MANAGER' },
  { userId: team.frontDesk.userId, role: 'FRONT_DESK' },
  { userId: team.tech.userId, role: 'TECHNICIAN' },
];

async function expectSameTicket(ticketId: string): Promise<TicketDetail> {
  let last!: TicketDetail;
  for (const v of viewers()) {
    await prisma.forShop({ shopId: team.owner.shopId, userId: v.userId }).tx(async (tx) => {
      const shop = await loadShopInfo(tx);
      const fresh = await ticketDetail(tx, ticketId, shop, now, lineViewer(v));
      const reference = await referenceTicketDetail(tx, ticketId, shop, now, lineViewer(v));
      expect(fresh, `ticket ${ticketId} as ${v.role}`).toEqual(reference);
      // Same keys in the same order (the JSON the client gets).
      expect(JSON.stringify(fresh)).toBe(JSON.stringify(reference));
      last = fresh;
    });
  }
  return last;
}

async function expectSameInvoice(invoiceId: string): Promise<void> {
  for (const v of viewers()) {
    await prisma.forShop({ shopId: team.owner.shopId, userId: v.userId }).tx(async (tx) => {
      const shop = await loadShopInfo(tx);
      const fresh = await invoiceDetail(tx, v, invoiceId, shop, now);
      const reference = await referenceInvoiceDetail(tx, v, invoiceId, shop, now);
      expect(fresh, `invoice ${invoiceId} as ${v.role}`).toEqual(reference);
      expect(JSON.stringify(fresh)).toBe(JSON.stringify(reference));
    });
  }
}

describe('PERF-11 detail bundles = the per-table reads', () => {
  it('a sold, collected and partly refunded ticket (part line, deposit, retail line) and its warranty ticket', async () => {
    const part = await createPart(team.owner.agent, { name: 'Battery X', sku: `BAT-${Date.now()}`, kind: 'PART', price: usd(4000), cost: usd(1500), openingStock: 5 });
    const retail = await createPart(team.owner.agent, { name: 'Charger X', sku: `CHG-${Date.now()}`, kind: 'ACCESSORY', price: usd(2500), cost: usd(1000), openingStock: 5 });
    const t = await checkInNew(team.owner.agent, { extra: { accessories: ['CHARGER', 'CASE'], assigneeUserId: team.tech.userId } });
    await addItem(team.owner.agent, t.id, { item: { kind: 'CUSTOM', description: 'Labour', unitPrice: usd(3000), taxClass: 'SERVICES' }, quantity: 1 });
    await addItem(team.tech.agent, t.id, { item: { kind: 'PART', productId: part.id }, quantity: 1 });
    await team.frontDesk.agent.post(`/api/tickets/${t.id}/deposits`).set('Idempotency-Key', key()).send({ sessionId: session, tender: { method: 'CARD', amountMinor: 1000, cardLast4: '4242' } }).expect(201);
    await expectSameTicket(t.id);
    expect((await setStatus(team.owner.agent, t.id, 'Ready for pickup')).status).toBe(200);
    const { body } = await sell(team.owner.agent, session, { ticketIds: [t.id], lines: [{ kind: 'PRODUCT', productId: retail.id, quantity: 2 }] }, {
      pay: (due) => [
        { method: 'CASH', amountMinor: 1000, tenderedMinor: 2000 },
        { method: 'CARD', amountMinor: due - 1000, cardLast4: '1111' },
      ],
      extra: { collect: { ticketIds: [t.id] } },
      expect: 201,
    });
    await expectSameInvoice(body.invoice.id);
    const retailLine = body.invoice.lines.find((l) => l.productId === retail.id)!;
    const rf = await team.manager.agent.get(`/api/invoices/${body.invoice.id}/refundable`).expect(200);
    await team.manager.agent
      .post(`/api/invoices/${body.invoice.id}/refunds`)
      .set('Idempotency-Key', key())
      .send({ sessionId: session, version: rf.body.version, lines: [{ invoiceLineId: retailLine.id, quantity: 1, restock: true }], reason: 'FAULTY', tenders: [{ method: 'CARD', amountMinor: Math.round(retailLine.totalMinor / 2), cardLast4: '1111' }] })
      .expect(201);
    await expectSameInvoice(body.invoice.id);
    const sold = await expectSameTicket(t.id);
    expect(sold.status.systemRole).toBe('COLLECTED');
    expect(sold.warranty?.length).toBeGreaterThan(0);
    expect(sold.payment?.invoice?.id).toBe(body.invoice.id);

    const w = await checkInExisting(team.owner.agent, t.customer.id, t.device.id, { warrantyOfTicketId: t.id });
    const warrantyTicket = await expectSameTicket(w.id);
    expect(warrantyTicket.warrantyOf?.coveredLines?.length).toBeGreaterThan(0);
    expect((await expectSameTicket(t.id)).warrantyTickets.map((x) => x.id)).toEqual([w.id]);
  });

  it('collected without an invoice (collection-date warranty) and a voided invoice', async () => {
    const t = await checkInNew(team.owner.agent);
    await expect(setStatus(team.owner.agent, t.id, 'Ready for pickup')).resolves.toMatchObject({ status: 200 });
    await expect(setStatus(team.owner.agent, t.id, 'Collected')).resolves.toMatchObject({ status: 200 });
    expect((await expectSameTicket(t.id)).statusBeforeClose?.name).toBe('Ready for pickup');

    const v = await ticketWithLine(team.owner.agent, 2500);
    const { body } = await sell(team.owner.agent, session, { ticketIds: [v.id] }, { expect: 201 });
    await team.owner.agent.post(`/api/invoices/${body.invoice.id}/void`).set('Idempotency-Key', key()).send({ reason: 'WRONG_ITEMS' }).expect(200);
    await expectSameInvoice(body.invoice.id);
    await expectSameTicket(v.id);
  });

  it("another shop's ticket or invoice is not found through the bundles (RLS + shop filter)", async () => {
    const other = await shopTeam(app, adminDb, 'GB', 'PERF-11 other shop');
    const theirs = await checkInNew(other.owner.agent, { phone: '+447400123456' });
    await prisma.forShop({ shopId: team.owner.shopId, userId: team.owner.userId }).tx(async (tx) => {
      const shop = await loadShopInfo(tx);
      await expect(ticketDetail(tx, theirs.id, shop, now)).rejects.toMatchObject({ status: 404 });
    });
    const s = await openSession(adminDb, other.owner.agent, other.owner.shopId);
    const t2 = await ticketWithLine(other.owner.agent, 1000, { currency: 'GBP' });
    const sale = await sell(other.owner.agent, s, { ticketIds: [t2.id] }, { expect: 201 });
    await prisma.forShop({ shopId: team.owner.shopId, userId: team.owner.userId }).tx(async (tx) => {
      const shop = await loadShopInfo(tx);
      await expect(invoiceDetail(tx, { userId: team.owner.userId, role: 'OWNER' }, sale.body.invoice.id, shop, now)).rejects.toMatchObject({ status: 404 });
    });
  });
});
