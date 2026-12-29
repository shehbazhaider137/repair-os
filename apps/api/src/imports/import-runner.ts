/**
 * Sprint 7 §3.3.2 (G16) / G17: the background commit and undo of an import batch, inside the API process.
 *
 * Sprint 8 (PERF-10): the runner itself is `ImportRunnerCore` in @repairos/db (100-row chunk transactions, one
 * batched row update per chunk), so apps/worker can consume the BullMQ `import` queue with its own small pool. The API
 * still runs it for the Vercel Queue consumer `repairos-import` (apps/api/api/queues/import.js), for the in-process
 * fallback (`IMPORT_CONSUMER=api`, ImportWorker) and in tests. Here it uses the API's scoped client (deadlock
 * retries, PERF-01 counters), the API's job transport for re-queues and the API's email delivery.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type ImportJob as DbImportJob, type ImportRunResult, ImportRunnerCore } from '@repairos/db';
import type { EmailProvider } from '@repairos/email';
import { CONFIG, type AppConfig } from '../config';
import { EMAIL_PROVIDER } from '../email/email.service';
import { digestEnqueue } from '../inventory-io/inventory-jobs';
import type { ImportJob, JobTransport } from '../jobs/transport';
import { JOB_TRANSPORT } from '../jobs/transport.provider';
import { PrismaService } from '../prisma/prisma.service';

export {
  type EntityIds,
  formatMoney,
  IMPORT_FAILED_MESSAGE,
  IMPORT_RUN_BUDGET_MS,
  IMPORT_UNDO_PAUSED_MESSAGE,
  keptText,
} from '@repairos/db';

@Injectable()
export class ImportRunner {
  private readonly logger = new Logger('Imports');
  private readonly core: ImportRunnerCore;

  constructor(
    @Inject(PrismaService) prisma: PrismaService,
    @Inject(CONFIG) config: AppConfig,
    @Inject(JOB_TRANSPORT) transport: JobTransport,
    @Inject(EMAIL_PROVIDER) email: EmailProvider,
  ) {
    this.core = new ImportRunnerCore({
      prisma: prisma.base,
      forShop: (ctx) => prisma.forShop(ctx),
      requeue: (job, opts) => transport.sendImport(job, opts?.delaySeconds ? { delaySeconds: opts.delaySeconds } : undefined),
      sendEmail: digestEnqueue(config, transport, email),
      appUrl: config.appUrl,
      logger: { warn: (m) => this.logger.warn(m), error: (m) => this.logger.error(m) },
    });
  }

  /**
   * One job delivery. Returns what happened (tests and logs); never throws for a data problem: a batch that can't go
   * on is marked FAILED (resumable) and the job is acknowledged.
   */
  run(job: ImportJob | DbImportJob, opts: { budgetMs?: number; now?: () => Date } = {}): Promise<ImportRunResult> {
    return this.core.run(job, opts);
  }

  /** Recounts the batch from its rows (own short transaction). True when it just completed. */
  progress(batch: { id: string; shopId: string }, now: Date): Promise<boolean> {
    return this.core.progress(batch, now);
  }
}
