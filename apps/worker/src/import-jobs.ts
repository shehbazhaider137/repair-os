import { IMPORT_JOB_NAME, IMPORT_JOB_OPTIONS, IMPORT_QUEUE_NAME } from '@repairos/contracts';
import { type ImportJob, type ImportRunResult, ImportRunnerCore, type PrismaClient } from '@repairos/db';
import { EMAIL_JOB_OPTIONS, SEND_EMAIL_JOB, type SendEmailJobData } from '@repairos/email';
import type { Job } from 'bullmq';

/**
 * Sprint 8 (PERF-10): the consumer of the BullMQ `import` queue (customer / open-ticket import batches: run, resume,
 * undo). It used to run inside the API process (Sprint 7 ImportWorker) and share its pool; now it runs here with its
 * own Prisma client of IMPORT_DATABASE_POOL_SIZE connections (default 2) and 100-row chunk transactions
 * (`ImportRunnerCore`, @repairos/db). One job at a time per worker process; the runner's per-batch advisory lock makes
 * several worker processes (and a duplicate delivery) safe. Never logs job data beyond the batch id.
 */
export const IMPORT_QUEUE = IMPORT_QUEUE_NAME;

export interface ImportConsumerDeps {
  /** The import pool's client (RLS app role). */
  prisma: PrismaClient;
  /** BullMQ `import` queue (re-queues: time budget reached, or another delivery holds the batch). */
  imports: { add: (name: string, data: ImportJob, opts: Record<string, unknown>) => Promise<unknown> };
  /** BullMQ `email` queue ("Your import is done"; the job id dedupes a repeated completion). */
  emails: { add: (name: string, data: SendEmailJobData, opts: Record<string, unknown>) => Promise<unknown> };
  appUrl: string;
  logger: { info: (obj: object, msg?: string) => void; warn: (obj: object, msg?: string) => void; error: (obj: object, msg?: string) => void };
  logChunks?: boolean;
}

export function createImportRunner(deps: ImportConsumerDeps): ImportRunnerCore {
  return new ImportRunnerCore({
    prisma: deps.prisma,
    requeue: async (job, opts) => {
      await deps.imports.add(IMPORT_JOB_NAME, job, { ...IMPORT_JOB_OPTIONS, ...(opts?.delaySeconds ? { delay: Math.ceil(opts.delaySeconds * 1000) } : {}) });
    },
    sendEmail: async (message, meta) => {
      await deps.emails.add(SEND_EMAIL_JOB, { message, shopId: meta.shopId }, { ...EMAIL_JOB_OPTIONS, jobId: meta.dedupeKey });
    },
    appUrl: deps.appUrl,
    logger: {
      warn: (msg) => deps.logger.warn({}, msg),
      error: (msg) => deps.logger.error({}, msg),
      ...(deps.logChunks ? { debug: (msg: string) => deps.logger.info({}, msg) } : {}),
    },
  });
}

const isImportJob = (d: unknown): d is ImportJob =>
  !!d &&
  typeof d === 'object' &&
  typeof (d as ImportJob).shopId === 'string' &&
  typeof (d as ImportJob).batchId === 'string' &&
  ((d as ImportJob).op === 'run' || (d as ImportJob).op === 'undo');

/**
 * One delivery. A malformed payload fails the job (nothing to run). Data problems never throw: the runner marks the
 * batch FAILED (resumable) and the job completes; the sweeper picks up anything left active.
 */
export async function processImportJob(
  job: Pick<Job, 'id' | 'name' | 'data'>,
  runner: Pick<ImportRunnerCore, 'run'>,
  logger: Pick<ImportConsumerDeps['logger'], 'info'>,
): Promise<ImportRunResult> {
  if (!isImportJob(job.data)) throw new Error(`Malformed import job ${job.id ?? ''}`.trim());
  const started = Date.now();
  const result = await runner.run({ shopId: job.data.shopId, batchId: job.data.batchId, op: job.data.op });
  logger.info({ jobId: job.id, importBatchId: job.data.batchId, op: job.data.op, result, ms: Date.now() - started }, 'import step done');
  return result;
}
