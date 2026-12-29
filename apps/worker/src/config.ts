import {
  applyPoolSize,
  type ImportConsumer,
  parseImportConsumer,
  parseImportPoolSize,
  poolSettingsFromEnv,
  type PoolSizeSource,
  resolveAppDatabaseUrl,
  withConnectionLimit,
} from '@repairos/db';
import { type EmailConfig, isDevNodeEnv, loadEmailConfig, requireNodeEnv } from '@repairos/email';

export interface WorkerConfig {
  nodeEnv: string;
  logLevel: string;
  redisUrl: string;
  /** RLS-bound app role, used to record invite email delivery. Optional only in development and test. */
  appDatabaseUrl: string | null;
  /**
   * PERF-06: the worker's pool (`connection_limit` already in appDatabaseUrl): from the URL, else DATABASE_POOL_SIZE,
   * else 10. Null without a database.
   */
  databasePool: { connectionLimit: number; source: PoolSizeSource } | null;
  email: EmailConfig;
  /** Sprint 7 (CS1) SUPPORT_EMAIL, the support inbox (same as the API's). Unset: the support-email retry does nothing. */
  supportEmail: string | null;
  /**
   * Sprint 8 (PERF-10) IMPORT_CONSUMER: `worker` (default) → this process consumes the BullMQ `import` queue; `api`
   * (the API does, fallback) or `none` → it doesn't. The stuck-import sweeper runs here either way.
   */
  importConsumer: ImportConsumer;
  /** Deprecated IMPORT_WORKER or IMPORT_CONSUMER=none: logged once at startup. */
  importConsumerWarning: string | null;
  /**
   * The import runner's own pool: appDatabaseUrl with `connection_limit` = IMPORT_DATABASE_POOL_SIZE (default 2), so
   * a long import never takes the connections of the other queues. Null without a database or when not consuming.
   */
  importDatabaseUrl: string | null;
  importPoolSize: number;
  /** IMPORT_LOG_CHUNKS=1: log each import chunk's row count and duration (ids and numbers only). */
  importLogChunks: boolean;
}

/**
 * Worker settings. Refuses to start (throws) when:
 *  - NODE_ENV is not set (M2: no silent "development" default);
 *  - NODE_ENV is not development/test and RESEND_API_KEY or EMAIL_FROM is missing (D6, M2);
 *  - NODE_ENV is not development/test and APP_DATABASE_URL is missing (L5: invite email status would never be
 *    recorded, so the staff list would show "Sending" forever).
 */
export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const nodeEnv = requireNodeEnv(env);
  const email = loadEmailConfig(env);
  const rawDatabaseUrl = resolveAppDatabaseUrl(env);
  if (!rawDatabaseUrl && !isDevNodeEnv(nodeEnv)) {
    throw new Error(`Missing required environment variable APP_DATABASE_URL: NODE_ENV=${nodeEnv} must record invite email status`);
  }
  // Validates DATABASE_POOL_SIZE even without a database URL (a typo should not wait for the URL to show up).
  const poolSettings = poolSettingsFromEnv(env);
  const pooled = rawDatabaseUrl ? applyPoolSize(rawDatabaseUrl, poolSettings) : null;
  const appDatabaseUrl = pooled?.url ?? null;
  const importConsumer = parseImportConsumer(env);
  const importPoolSize = parseImportPoolSize(env.IMPORT_DATABASE_POOL_SIZE);
  return {
    nodeEnv,
    logLevel: env.LOG_LEVEL ?? 'info',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    appDatabaseUrl,
    databasePool: pooled ? { connectionLimit: pooled.connectionLimit, source: pooled.source } : null,
    email,
    supportEmail: env.SUPPORT_EMAIL?.trim() || null,
    importConsumer: importConsumer.consumer,
    importConsumerWarning: importConsumer.warning,
    importDatabaseUrl: appDatabaseUrl && importConsumer.consumer === 'worker' ? withConnectionLimit(appDatabaseUrl, importPoolSize) : null,
    importPoolSize,
    importLogChunks: env.IMPORT_LOG_CHUNKS?.trim() === '1',
  };
}

/**
 * The startup line when this worker does not consume the import queue (null when it does). A warn when it should (the
 * default IMPORT_CONSUMER=worker) but cannot, having no APP_DATABASE_URL: committed imports would stay queued.
 */
export function importConsumerNotice(c: Pick<WorkerConfig, 'importConsumer' | 'importDatabaseUrl'>): { level: 'info' | 'warn'; message: string } | null {
  if (c.importDatabaseUrl) return null;
  if (c.importConsumer === 'worker') {
    return { level: 'warn', message: 'IMPORT_CONSUMER=worker but APP_DATABASE_URL is not set: this worker does not consume the import queue; committed imports stay queued' };
  }
  return { level: 'info', message: `import queue is not consumed by this worker (IMPORT_CONSUMER=${c.importConsumer})` };
}
