import type { PrismaClient } from '@repairos/db';
import {
  MESSAGE_JOB_OPTIONS,
  type NotificationEngine,
  runSchedulerTick,
  SEND_MESSAGE_JOB_NAME,
  type SendMessageJob,
} from '@repairos/notifications';
import type { Job, Queue } from 'bullmq';
import type { Logger } from 'pino';

/** Scheduler tick every 15 s (grace delay is 60 s, so a message is late by at most one tick). */
export const SCHEDULER_TICK_MS = 15_000;
export const SCHEDULER_JOB = 'tick';

export async function scheduleNotificationTicks(queue: Pick<Queue, 'upsertJobScheduler'>, everyMs = SCHEDULER_TICK_MS): Promise<void> {
  await queue.upsertJobScheduler('message-scheduler-tick', { every: everyMs }, { name: SCHEDULER_JOB, data: {}, opts: { removeOnComplete: 20, removeOnFail: 50 } });
}

export interface NotificationJobDeps {
  engine: NotificationEngine;
  prisma: PrismaClient;
  messages: Pick<Queue<SendMessageJob>, 'add'>;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
}

/** Outbox rows and due messages one pass of `runSchedulerTick` takes (each). */
export const SCHEDULER_BATCH = 200;
/**
 * Sprint 8 load test: a tick that found a full outbox batch takes the next one at once, for at most this long. One
 * batch per 15 s capped the outbox at 800 rows a minute, below what traffic from about 1.2x Baseline up writes, so the
 * notification lag grew without bound (loadtest/RESULTS.md, "Sprint 8 rerun"). Stays under SCHEDULER_TICK_MS so ticks
 * don't pile up.
 */
export const SCHEDULER_TICK_BUDGET_MS = 12_000;

/**
 * `message-scheduler` tick: the transactional-outbox consumer (ticket events → planned messages) plus due-message
 * advancement; messages ready for the provider become `messages` jobs. Never logs message bodies or addresses.
 * While a pass finds a full outbox batch (a backlog) without errors, the next pass runs straight away, within
 * SCHEDULER_TICK_BUDGET_MS.
 */
export async function processSchedulerTick(_job: Pick<Job, 'id'>, deps: NotificationJobDeps, now = new Date(), clock: () => number = Date.now) {
  const started = clock();
  const total = { outbox: 0, advanced: 0, dispatched: 0 };
  let passes = 0;
  for (;;) {
    let failed = 0;
    const at = passes === 0 ? now : new Date(now.getTime() + (clock() - started));
    const r = await runSchedulerTick(
      deps.engine,
      deps.prisma,
      async (shopId, messageId) => {
        await deps.messages.add(SEND_MESSAGE_JOB_NAME, { shopId, messageId }, MESSAGE_JOB_OPTIONS);
      },
      at,
      {
        limit: SCHEDULER_BATCH,
        onError: (err, what) => {
          failed += 1;
          deps.logger.error({ what, err: err instanceof Error ? err.message : String(err) }, 'notification tick step failed');
        },
      },
    );
    passes += 1;
    total.outbox += r.outbox;
    total.advanced += r.advanced;
    total.dispatched += r.dispatched;
    // Only an outbox backlog repeats (each row is consumed exactly once, so a full pass means more are waiting). A
    // failing row stays pending: it waits for the next tick instead of being retried in a tight loop.
    if (r.outbox < SCHEDULER_BATCH || failed > 0 || clock() - started >= SCHEDULER_TICK_BUDGET_MS) break;
  }
  if (total.outbox || total.advanced) deps.logger.info({ ...total, passes }, 'notification tick');
  return total;
}

/** `messages` job: one provider attempt (claimed first, so a duplicate job never sends twice); fallbacks are queued. */
export async function processSendMessage(job: Pick<Job<SendMessageJob>, 'id' | 'data'>, deps: NotificationJobDeps, now = new Date()) {
  const fallbacks = await deps.engine.sendMessage(job.data.shopId, job.data.messageId, now);
  for (const id of fallbacks) await deps.messages.add(SEND_MESSAGE_JOB_NAME, { shopId: job.data.shopId, messageId: id }, MESSAGE_JOB_OPTIONS);
  return { fallbacks: fallbacks.length };
}
