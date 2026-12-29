import { describe, expect, it } from 'vitest';
import { lockInitialStatus } from './locks';
import { TxRetryError } from './retry';
import type { ScopedTx } from './tenant';

/** A transaction whose raw queries answer `results` in turn (and records the SQL). */
function fakeTx(results: unknown[][]): { tx: ScopedTx; sql: string[] } {
  const sql: string[] = [];
  const tx = {
    $queryRaw: (strings: TemplateStringsArray) => {
      sql.push(strings.join('?'));
      return Promise.resolve(results.shift() ?? []);
    },
  } as unknown as ScopedTx;
  return { tx, sql };
}

const statusRow = {
  id: 'st_1',
  shopId: 'shop_1',
  name: 'Checked in',
  category: 'OPEN',
  systemRole: 'INITIAL',
  colour: 'info',
  position: 0,
  isHidden: false,
  notifyCustomer: false,
  requiresNote: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('lockInitialStatus (Sprint 8 review nit 6)', () => {
  it('returns the locked row in one statement', async () => {
    const { tx, sql } = fakeTx([[{ row: statusRow }]]);
    await expect(lockInitialStatus(tx)).resolves.toMatchObject({ id: 'st_1', systemRole: 'INITIAL' });
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain('FOR SHARE');
  });

  it('the lock re-check found no row but the shop has an INITIAL status (it moved meanwhile): TxRetryError, not a 500', async () => {
    const { tx } = fakeTx([[], [{ exists: true }]]);
    await expect(lockInitialStatus(tx)).rejects.toBeInstanceOf(TxRetryError);
  });

  it('a shop without any INITIAL status: null (the caller reports it)', async () => {
    const { tx } = fakeTx([[], [{ exists: false }]]);
    await expect(lockInitialStatus(tx)).resolves.toBeNull();
  });
});
