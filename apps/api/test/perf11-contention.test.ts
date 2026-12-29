/**
 * Sprint 8 gate fix (PERF-11 under contention): the single-statement bundles must never be JIT-compiled.
 *
 * Once one shop's data skewed the planner statistics (reports-performance seeds 40,000 invoice lines on one ticket), the
 * ticket detail bundle's estimated cost passed `jit_above_cost` and every ticket read spent ~3.5 s of CPU compiling
 * ~460 functions for a query that executes in ~2 ms. In the parallel `pnpm test` run that turned into 503 "busy",
 * expired transactions and 30 s test timeouts. The tenant context now turns JIT off for the transaction (in the same
 * set_config statement, no extra round trip); reports keep the deployment's setting. See loadtest/RESULTS.md.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { reportTx } from '@repairos/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service';
import { ownerWithShop, type OwnerWithShop } from './fixtures';
import { createTestApp } from './helpers';
import { checkInNew } from './s2';

let app: NestExpressApplication;
let prisma: PrismaService;
let o: OwnerWithShop;

interface JitRow {
  jit: string;
  resetVal: string;
}
const JIT_SQL = `SELECT current_setting('jit') AS "jit", (SELECT reset_val FROM pg_settings WHERE name = 'jit') AS "resetVal"`;

beforeAll(async () => {
  app = await createTestApp();
  prisma = app.get(PrismaService);
  o = await ownerWithShop(app, { shopName: 'Perf11 Contention' });
});
afterAll(async () => {
  await app?.close();
});

describe('PERF-11 bundles are never JIT-compiled', () => {
  it('a tenant transaction runs with jit off; the setting does not outlive it (SET LOCAL)', async () => {
    const db = prisma.forShop({ shopId: o.shopId, userId: o.userId });
    const [inTx] = await db.tx((tx) => tx.$queryRawUnsafe<JitRow[]>(JIT_SQL));
    expect(inTx!.jit).toBe('off');
    // A plain statement on the pool afterwards sees the deployment's own value again.
    const [after] = await prisma.base.$queryRawUnsafe<JitRow[]>(JIT_SQL);
    expect(after!.jit).toBe(after!.resetVal);
  });

  it('reports keep the deployment JIT setting (reset_val) inside their snapshot', async () => {
    const db = prisma.forShop({ shopId: o.shopId, userId: o.userId });
    const [r] = await reportTx(db, (tx) => tx.$queryRawUnsafe<JitRow[]>(JIT_SQL));
    expect(r!.jit).toBe(r!.resetVal);
  });

  it('even with every JIT threshold at 0, a statement in a tenant transaction is not JIT-compiled', async () => {
    const t = await checkInNew(o.agent);
    // Thresholds at 0 (SET LOCAL, this transaction only): without the tenant context's jit=off every statement here
    // would be JIT-compiled, and EXPLAIN ANALYZE would report a "JIT" section.
    const db = prisma.forShop({ shopId: o.shopId, userId: o.userId });
    const plan = await db.tx(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('jit_above_cost', '0', true), set_config('jit_optimize_above_cost', '0', true),
                                         set_config('jit_inline_above_cost', '0', true)`);
      const rows = await tx.$queryRawUnsafe<{ 'QUERY PLAN': unknown }[]>(
        `EXPLAIN (ANALYZE, FORMAT JSON) SELECT row_to_json(t) FROM "tickets" t WHERE t."shopId" = app_current_shop_id() AND t."id" = $1`,
        t.id,
      );
      return JSON.stringify(rows[0]!['QUERY PLAN']);
    });
    expect(plan).not.toContain('"JIT"');
  });
});
