import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { fromJsonRow, fromJsonRows, jsonDateTime } from './json-row';

const ticketJson = () => {
  const m = Prisma.dmmf.datamodel.models.find((x) => x.name === 'Ticket')!;
  const row: Record<string, unknown> = {};
  for (const f of m.fields) if (f.kind !== 'object') row[f.name] = null;
  return row;
};

describe('PERF-11 fromJsonRow', () => {
  it('turns Postgres JSON times and dates into the Dates Prisma returns', () => {
    expect(jsonDateTime('2026-12-28T08:16:33.72').toISOString()).toBe('2026-12-28T08:16:33.720Z');
    expect(jsonDateTime('2026-12-28T08:16:33').toISOString()).toBe('2026-12-28T08:16:33.000Z');
    expect(jsonDateTime('2026-12-28').toISOString()).toBe('2026-12-28T00:00:00.000Z');
    expect(jsonDateTime('2026-12-28T08:16:33.5+00:00').toISOString()).toBe('2026-12-28T08:16:33.500Z');
    expect(jsonDateTime('2026-12-28T08:16:33.123Z').toISOString()).toBe('2026-12-28T08:16:33.123Z');
  });

  it('keeps the model fields in Prisma order, converts DateTime fields only, and leaves nulls', () => {
    const json = { ...ticketJson(), id: 't1', number: 7, createdAt: '2026-12-28T08:00:00.5', closedAt: null, priority: 'HIGH', extra: 'dropped' };
    const row = fromJsonRow<Record<string, unknown>>('Ticket', json);
    expect(Object.keys(row)).toEqual(Object.keys(ticketJson()));
    expect(row.createdAt).toEqual(new Date('2026-12-28T08:00:00.500Z'));
    expect(row).toMatchObject({ id: 't1', number: 7, closedAt: null, priority: 'HIGH' });
    expect('extra' in row).toBe(false);
    expect(fromJsonRows('Ticket', [json, json])).toHaveLength(2);
  });

  it('refuses a row missing a field, an unknown model and models whose columns do not survive JSON', () => {
    const json = ticketJson();
    delete json.number;
    expect(() => fromJsonRow('Ticket', json)).toThrow(/Ticket.number missing/);
    expect(() => fromJsonRow('Nope' as Prisma.ModelName, {})).toThrow(/unknown model/);
    // stock_movements.seq is a BigInt; devices hold passcode Bytes.
    expect(() => fromJsonRow('StockMovement', {})).toThrow(/BigInt/);
    expect(() => fromJsonRow('Device', {})).toThrow(/Bytes/);
  });
});
