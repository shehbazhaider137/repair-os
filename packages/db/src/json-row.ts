import { Prisma } from '@prisma/client';

/**
 * PERF-11: a row read as JSON inside a bigger statement (`row_to_json(t)`, `json_agg(row_to_json(x))`) back into the
 * shape Prisma returns for that model, so one statement can carry several models' rows.
 *
 * JSON already has the right value for String, Int, Boolean, enums (their label), String[] and Json columns. Only
 * DateTime needs converting: TIMESTAMP(3) columns (UTC, no zone) come as "2026-12-28T08:16:33.72" and DATE columns as
 * "2026-12-28"; both become the Date Prisma would return. Models with BigInt, Decimal or Bytes columns are refused
 * (JSON loses their type), as are unknown models; the result has the model's fields in Prisma's order.
 */
interface FieldPlan {
  name: string;
  date: boolean;
}

const plans = new Map<string, FieldPlan[]>();

function planOf(model: Prisma.ModelName): FieldPlan[] {
  let plan = plans.get(model);
  if (!plan) {
    const m = Prisma.dmmf.datamodel.models.find((x) => x.name === model);
    if (!m) throw new Error(`fromJsonRow: unknown model ${model}`);
    plan = [];
    for (const f of m.fields) {
      if (f.kind === 'object' || f.kind === 'unsupported') continue;
      if (f.kind === 'scalar' && ['BigInt', 'Decimal', 'Bytes', 'Float'].includes(f.type)) {
        throw new Error(`fromJsonRow: ${model}.${f.name} (${f.type}) does not survive JSON`);
      }
      if (f.dbName && f.dbName !== f.name) throw new Error(`fromJsonRow: ${model}.${f.name} is mapped to ${f.dbName}`);
      plan.push({ name: f.name, date: f.kind === 'scalar' && f.type === 'DateTime' && !f.isList });
    }
    plans.set(model, plan);
  }
  return plan;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const HAS_ZONE = /(Z|[+-]\d{2}(:?\d{2})?)$/;

/** A JSON time or date of Postgres → Date (no zone = UTC, as the columns are stored). */
export function jsonDateTime(value: string): Date {
  if (DATE_ONLY.test(value)) return new Date(`${value}T00:00:00.000Z`);
  return new Date(HAS_ZONE.test(value) ? value : `${value}Z`);
}

export function fromJsonRow<T>(model: Prisma.ModelName, row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const f of planOf(model)) {
    if (!(f.name in row)) throw new Error(`fromJsonRow: ${model}.${f.name} missing from the row`);
    const v = row[f.name];
    out[f.name] = f.date && typeof v === 'string' ? jsonDateTime(v) : v;
  }
  return out as T;
}

export function fromJsonRows<T>(model: Prisma.ModelName, rows: readonly Record<string, unknown>[]): T[] {
  return rows.map((r) => fromJsonRow<T>(model, r));
}
