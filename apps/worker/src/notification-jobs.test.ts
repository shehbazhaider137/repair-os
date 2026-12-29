import type { NotificationEngine } from '@repairos/notifications';
import { describe, expect, it, vi } from 'vitest';
import { MAINTENANCE_JOBS, MAINTENANCE_SCHEDULES, processMaintenanceJob } from './maintenance-jobs';
import { processSchedulerTick, processSendMessage, SCHEDULER_BATCH, SCHEDULER_TICK_BUDGET_MS, SCHEDULER_TICK_MS, scheduleNotificationTicks } from './notification-jobs';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe('notification jobs', () => {
  it('registers one repeating scheduler tick (idempotent upsert)', async () => {
    const upsertJobScheduler = vi.fn();
    await scheduleNotificationTicks({ upsertJobScheduler } as never);
    expect(upsertJobScheduler).toHaveBeenCalledWith('message-scheduler-tick', { every: SCHEDULER_TICK_MS }, expect.objectContaining({ name: 'tick' }));
    expect(SCHEDULER_TICK_MS).toBeLessThanOrEqual(15_000);
  });

  it('tick: consumes the outbox, advances due messages, queues the ones ready to send; a failing row does not stop the others', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'o1', shopId: 's1' },
        { id: 'o2', shopId: 's1' },
      ])
      .mockResolvedValueOnce([{ id: 'm9', shopId: 's2', kind: 'due' }]);
    const engine = {
      processOutboxRow: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ toSend: ['m1'], created: ['m1'] }),
      advance: vi.fn().mockResolvedValue('send'),
    } as unknown as NotificationEngine;
    const add = vi.fn();
    const r = await processSchedulerTick({ id: 'j' }, { engine, prisma: { $queryRaw: queryRaw } as never, messages: { add } as never, logger });
    expect(r).toEqual({ outbox: 2, advanced: 1, dispatched: 2 });
    expect(add.mock.calls.map((c) => c[1])).toEqual([
      { shopId: 's1', messageId: 'm1' },
      { shopId: 's2', messageId: 'm9' },
    ]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ what: 'outbox o1' }), expect.any(String));
  });

  describe('outbox backlog (Sprint 8 load test: one 200-row pass per 15 s capped the outbox at 800 rows a minute)', () => {
    const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `o${from + i}`, shopId: 's1' }));
    /** $queryRaw answers per pass: outbox rows, then due messages (none). */
    const passes = (...outbox: number[]) => {
      const q = vi.fn();
      let from = 0;
      for (const n of outbox) {
        q.mockResolvedValueOnce(rows(n, from)).mockResolvedValueOnce([]);
        from += n;
      }
      return q;
    };
    const deps = (queryRaw: ReturnType<typeof vi.fn>, engine: Partial<NotificationEngine>) => ({
      engine: engine as NotificationEngine,
      prisma: { $queryRaw: queryRaw } as never,
      messages: { add: vi.fn() } as never,
      logger,
    });

    it('a full pass is followed by the next one at once, until a pass is short; every row is consumed once', async () => {
      const queryRaw = passes(SCHEDULER_BATCH, SCHEDULER_BATCH, 30);
      const processOutboxRow = vi.fn().mockResolvedValue({ toSend: [], created: [] });
      const now = new Date('2026-12-29T09:00:00Z');
      let t = 0;
      const r = await processSchedulerTick({ id: 'j' }, deps(queryRaw, { processOutboxRow }), now, () => (t += 1_000));
      expect(r).toEqual({ outbox: 2 * SCHEDULER_BATCH + 30, advanced: 0, dispatched: 0 });
      expect(queryRaw).toHaveBeenCalledTimes(6);
      expect(new Set(processOutboxRow.mock.calls.map((c) => c[1])).size).toBe(2 * SCHEDULER_BATCH + 30);
      // Later passes use the time they actually run at, not the tick's start.
      const at = processOutboxRow.mock.calls.map((c) => (c[2] as Date).getTime());
      expect(at[0]).toBe(now.getTime());
      expect(at[at.length - 1]).toBeGreaterThan(now.getTime());
    });

    it('stops at the time budget even with more waiting (the next tick continues)', async () => {
      const queryRaw = passes(SCHEDULER_BATCH, SCHEDULER_BATCH, SCHEDULER_BATCH);
      const processOutboxRow = vi.fn().mockResolvedValue({ toSend: [], created: [] });
      let t = 0;
      const r = await processSchedulerTick({ id: 'j' }, deps(queryRaw, { processOutboxRow }), new Date(), () => (t += SCHEDULER_TICK_BUDGET_MS));
      expect(r.outbox).toBe(SCHEDULER_BATCH);
      expect(SCHEDULER_TICK_BUDGET_MS).toBeLessThan(SCHEDULER_TICK_MS);
    });

    it('a pass with a failing row is not repeated (the row stays pending for the next tick)', async () => {
      const queryRaw = passes(SCHEDULER_BATCH, SCHEDULER_BATCH);
      const processOutboxRow = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ toSend: [], created: [] });
      const r = await processSchedulerTick({ id: 'j' }, deps(queryRaw, { processOutboxRow }), new Date(), () => 0);
      expect(r.outbox).toBe(SCHEDULER_BATCH);
      expect(queryRaw).toHaveBeenCalledTimes(2);
    });
  });

  it('send job: one provider attempt; fallback messages are queued', async () => {
    const engine = { sendMessage: vi.fn().mockResolvedValue(['fb1']) } as unknown as NotificationEngine;
    const add = vi.fn();
    expect(await processSendMessage({ id: 'j', data: { shopId: 's', messageId: 'm' } }, { engine, prisma: {} as never, messages: { add } as never, logger })).toEqual({ fallbacks: 1 });
    expect(add).toHaveBeenCalledWith('send-message', { shopId: 's', messageId: 'fb1' }, expect.objectContaining({ attempts: 1 }));
  });

  it('daily webhook-event purge is scheduled and calls app_purge_messaging', async () => {
    expect(MAINTENANCE_SCHEDULES.map((s) => s.name)).toContain(MAINTENANCE_JOBS.webhookEventPurge);
    const purgeMessaging = vi.fn().mockResolvedValue(7);
    const r = await processMaintenanceJob(
      { id: 'x', name: MAINTENANCE_JOBS.webhookEventPurge },
      { sweepPasscodes: vi.fn(), purgeIdempotencyKeys: vi.fn(), purgeMessaging, logger },
    );
    expect(r).toEqual({ deleted: 7 });
  });
});
