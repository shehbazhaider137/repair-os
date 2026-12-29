import { IMPORT_JOB_NAME, IMPORT_JOB_OPTIONS } from '@repairos/contracts';
import type { PrismaClient } from '@repairos/db';
import { EMAIL_JOB_OPTIONS, SEND_EMAIL_JOB } from '@repairos/email';
import { describe, expect, it, vi } from 'vitest';
import { createImportRunner, IMPORT_QUEUE, processImportJob } from './import-jobs';

const job = { shopId: 'shop_1', batchId: 'batch_1', op: 'run' as const };

describe('PERF-10: the import queue consumer', () => {
  it('consumes the same BullMQ queue the API and the sweeper send to', () => {
    expect(IMPORT_QUEUE).toBe('import');
  });

  it('runs one step and logs ids, the result and the time only', async () => {
    const run = vi.fn().mockResolvedValue('done');
    const info = vi.fn();
    await expect(processImportJob({ id: '7', name: IMPORT_JOB_NAME, data: { ...job, extra: 'ignored' } }, { run }, { info })).resolves.toBe('done');
    expect(run).toHaveBeenCalledWith(job);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ jobId: '7', importBatchId: 'batch_1', op: 'run', result: 'done' }), 'import step done');
    expect(Object.keys(info.mock.calls[0]![0] as object).sort()).toEqual(['importBatchId', 'jobId', 'ms', 'op', 'result']);
  });

  it('a malformed payload fails the job without running anything', async () => {
    const run = vi.fn();
    for (const data of [null, {}, { ...job, op: 'delete' }, { ...job, shopId: 1 }]) {
      await expect(processImportJob({ id: '8', name: IMPORT_JOB_NAME, data }, { run }, { info: vi.fn() })).rejects.toThrow('Malformed import job 8');
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('wires re-queues to the import queue (with the busy delay) and the finished email to the email queue (deduped)', async () => {
    const imports = { add: vi.fn().mockResolvedValue(undefined) };
    const emails = { add: vi.fn().mockResolvedValue(undefined) };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runner = createImportRunner({ prisma: {} as PrismaClient, imports, emails, appUrl: 'https://app.example', logger });
    const deps = (runner as unknown as { deps: { requeue: (j: typeof job, o?: { delaySeconds?: number }) => Promise<void>; sendEmail: (m: object, meta: object) => Promise<void>; appUrl: string; logger: { debug?: unknown } } }).deps;
    await deps.requeue(job);
    await deps.requeue(job, { delaySeconds: 15 });
    expect(imports.add).toHaveBeenNthCalledWith(1, IMPORT_JOB_NAME, job, IMPORT_JOB_OPTIONS);
    expect(imports.add).toHaveBeenNthCalledWith(2, IMPORT_JOB_NAME, job, { ...IMPORT_JOB_OPTIONS, delay: 15_000 });
    const message = { to: 'o@example.com', subject: 'Your import is done: 2 customers', html: '<p/>', text: 't' };
    await deps.sendEmail(message, { shopId: 'shop_1', dedupeKey: 'import-done-batch_1' });
    expect(emails.add).toHaveBeenCalledWith(SEND_EMAIL_JOB, { message, shopId: 'shop_1' }, { ...EMAIL_JOB_OPTIONS, jobId: 'import-done-batch_1' });
    expect(deps.appUrl).toBe('https://app.example');
    expect(deps.logger.debug).toBeUndefined();
    const chatty = createImportRunner({ prisma: {} as PrismaClient, imports, emails, appUrl: 'x', logger, logChunks: true });
    (chatty as unknown as { deps: { logger: { debug: (m: string) => void } } }).deps.logger.debug('import b: chunk of 100 rows in 40 ms');
    expect(logger.info).toHaveBeenCalledWith({}, 'import b: chunk of 100 rows in 40 ms');
  });
});
