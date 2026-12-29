/**
 * Sprint 8 (PERF-10): which process consumes the BullMQ `import` queue (QUEUE_TRANSPORT=bullmq), and the import
 * runner's own database pool. Read by both the API and apps/worker from the same environment, so exactly one of them
 * consumes:
 *
 *  - IMPORT_CONSUMER=worker (default): apps/worker runs imports with its own pool of IMPORT_DATABASE_POOL_SIZE
 *    connections (default 2); request handling in the API never shares a connection or the event loop with them.
 *  - IMPORT_CONSUMER=api: fallback for a host without an always-on worker; the API process consumes the queue
 *    (Sprint 7 behaviour, its main pool).
 *  - IMPORT_CONSUMER=none: nobody consumes (QA: stuck-import tests). Batches stay QUEUED until a consumer runs.
 *
 * Legacy IMPORT_WORKER (Sprint 7: "the API runs the import worker", default on): `1` → `api`, `0` → `none`, each with
 * a startup warning. IMPORT_CONSUMER wins when both are set. On Vercel (QUEUE_TRANSPORT=vercel) none of this applies:
 * the `repairos-import` queue function runs imports in its own function instances.
 */
export type ImportConsumer = 'worker' | 'api' | 'none';

export const DEFAULT_IMPORT_POOL_SIZE = 2;
export const MAX_IMPORT_POOL_SIZE = 20;

export interface ImportConsumerSettings {
  consumer: ImportConsumer;
  /** A deprecation or configuration warning to log once at startup, else null. */
  warning: string | null;
}

export function parseImportConsumer(env: Record<string, string | undefined>): ImportConsumerSettings {
  const raw = env.IMPORT_CONSUMER?.trim().toLowerCase();
  if (raw) {
    if (raw !== 'worker' && raw !== 'api' && raw !== 'none') throw new Error(`IMPORT_CONSUMER must be "worker", "api" or "none" (got "${raw}")`);
    return { consumer: raw, warning: raw === 'none' ? 'IMPORT_CONSUMER=none: no process runs imports; committed batches stay queued' : null };
  }
  const legacy = env.IMPORT_WORKER?.trim().toLowerCase();
  if (legacy === '1' || legacy === 'true' || legacy === 'on') {
    return { consumer: 'api', warning: 'IMPORT_WORKER=1 is deprecated: set IMPORT_CONSUMER=api (imports now run in apps/worker by default)' };
  }
  if (legacy === '0' || legacy === 'false' || legacy === 'off') {
    return { consumer: 'none', warning: 'IMPORT_WORKER=0 is deprecated: set IMPORT_CONSUMER=none' };
  }
  return { consumer: 'worker', warning: null };
}

/** IMPORT_DATABASE_POOL_SIZE: unset/blank → 2; otherwise a whole number 1..20, or startup fails. */
export function parseImportPoolSize(raw: string | undefined): number {
  const v = raw?.trim();
  if (!v) return DEFAULT_IMPORT_POOL_SIZE;
  if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > MAX_IMPORT_POOL_SIZE) {
    throw new Error(`IMPORT_DATABASE_POOL_SIZE must be a whole number from 1 to ${MAX_IMPORT_POOL_SIZE} (got "${v}")`);
  }
  return Number(v);
}

/** The runtime URL with `connection_limit` set to `limit` (replacing one already there: the import pool is its own). */
export function withConnectionLimit(rawUrl: string, limit: number): string {
  const url = new URL(rawUrl);
  url.searchParams.set('connection_limit', String(limit));
  return url.toString();
}
