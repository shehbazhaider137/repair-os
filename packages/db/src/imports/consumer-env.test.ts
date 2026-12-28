import { describe, expect, it } from 'vitest';
import { DEFAULT_IMPORT_POOL_SIZE, parseImportConsumer, parseImportPoolSize, withConnectionLimit } from './consumer-env';

describe('PERF-10: import consumer settings', () => {
  it('IMPORT_CONSUMER: worker by default; api / none; anything else stops the start', () => {
    expect(parseImportConsumer({})).toEqual({ consumer: 'worker', warning: null });
    expect(parseImportConsumer({ IMPORT_CONSUMER: ' API ' })).toEqual({ consumer: 'api', warning: null });
    expect(parseImportConsumer({ IMPORT_CONSUMER: 'worker' }).consumer).toBe('worker');
    expect(parseImportConsumer({ IMPORT_CONSUMER: 'none' })).toMatchObject({ consumer: 'none', warning: expect.stringContaining('no process runs imports') });
    expect(() => parseImportConsumer({ IMPORT_CONSUMER: 'both' })).toThrow(/IMPORT_CONSUMER must be/);
  });

  it('legacy IMPORT_WORKER keeps its Sprint 7 meaning with a warning; IMPORT_CONSUMER wins', () => {
    expect(parseImportConsumer({ IMPORT_WORKER: '1' })).toMatchObject({ consumer: 'api', warning: expect.stringContaining('IMPORT_CONSUMER=api') });
    expect(parseImportConsumer({ IMPORT_WORKER: 'off' })).toMatchObject({ consumer: 'none', warning: expect.stringContaining('IMPORT_CONSUMER=none') });
    expect(parseImportConsumer({ IMPORT_WORKER: '1', IMPORT_CONSUMER: 'worker' })).toEqual({ consumer: 'worker', warning: null });
    expect(parseImportConsumer({ IMPORT_WORKER: 'maybe' })).toEqual({ consumer: 'worker', warning: null });
  });

  it('IMPORT_DATABASE_POOL_SIZE: default 2, 1..20, else startup fails', () => {
    expect(parseImportPoolSize(undefined)).toBe(DEFAULT_IMPORT_POOL_SIZE);
    expect(parseImportPoolSize(' ')).toBe(2);
    expect(parseImportPoolSize('4')).toBe(4);
    for (const bad of ['0', '21', '2.5', 'two']) expect(() => parseImportPoolSize(bad)).toThrow(/IMPORT_DATABASE_POOL_SIZE/);
  });

  it('withConnectionLimit sets (or replaces) connection_limit and keeps the rest of the URL', () => {
    expect(withConnectionLimit('postgresql://u:p@h:5432/db?sslmode=require', 2)).toBe('postgresql://u:p@h:5432/db?sslmode=require&connection_limit=2');
    expect(new URL(withConnectionLimit('postgresql://u:p@h/db?connection_limit=10&pgbouncer=true', 2)).searchParams.toString()).toBe('connection_limit=2&pgbouncer=true');
  });
});
