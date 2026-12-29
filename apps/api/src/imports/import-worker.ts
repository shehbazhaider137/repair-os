import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import { CONFIG, type AppConfig } from '../config';
import { IMPORT_QUEUE, type ImportJob, redisConnection } from '../jobs/transport';
import { ImportRunner } from './import-runner';

/**
 * Sprint 7 §3.3.2 / Sprint 8 PERF-10: the API-side FALLBACK consumer of the BullMQ `import` queue. Since Sprint 8
 * apps/worker consumes it by default (IMPORT_CONSUMER=worker, its own small pool), so imports never share the API's
 * pool or event loop. This runs only with QUEUE_TRANSPORT=bullmq and IMPORT_CONSUMER=api (a host with no always-on
 * worker), never in tests (they drive ImportRunner directly). One job at a time per process; the runner's per-batch
 * advisory lock makes several consumers safe. On Vercel the `repairos-import` queue function
 * (apps/api/api/queues/import.js) runs the same runner in its own function instances.
 */
@Injectable()
export class ImportWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('ImportWorker');
  private worker: Worker<ImportJob> | null = null;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(ImportRunner) private readonly runner: ImportRunner,
  ) {}

  onModuleInit(): void {
    if (!this.config.importWorker) return;
    this.logger.log('IMPORT_CONSUMER=api: this API process consumes the import queue (fallback; apps/worker is the default)');
    this.worker = new Worker<ImportJob>(
      IMPORT_QUEUE,
      async (job) => {
        await this.runner.run(job.data);
      },
      { connection: { ...redisConnection(this.config.redisUrl), maxRetriesPerRequest: null }, concurrency: 1 },
    );
    this.worker.on('error', (err) => this.logger.warn(`import worker: ${err.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
