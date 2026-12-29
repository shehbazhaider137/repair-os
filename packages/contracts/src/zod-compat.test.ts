import { describe, expect, it } from 'vitest';
import {
  CreateTicketInput,
  FeatureFlagsSchema,
  IsoDateTime,
  PurchaseOrderPrefillQuery,
  TicketListQuery,
  toValidationIssues,
} from './index';
import { isoDateTime, z } from './zod';

/**
 * Sprint 8 (zod 3 -> 4). The expected messages were recorded with zod 3.25 running the same schemas: the compat
 * error map in ./zod.ts must keep every default message byte for byte (they reach users via ApiError.issues and
 * field errors), and a message set on a schema must still win.
 */
const MESSAGES: [string, () => z.ZodType, unknown, { path: (string | number)[]; message: string }[]][] = [
  ['required string', () => z.object({ a: z.string() }), {}, [{"path": ["a"], "message": "Required"}]],
  ['wrong type', () => z.string(), 5, [{"path": [], "message": "Expected string, received number"}]],
  ['null', () => z.string(), null, [{"path": [], "message": "Expected string, received null"}]],
  ['array for object', () => z.object({}), [], [{"path": [], "message": "Expected object, received array"}]],
  ['nan', () => z.number(), NaN, [{"path": [], "message": "Expected number, received nan"}]],
  ['float for int', () => z.number().int(), 1.5, [{"path": [], "message": "Expected integer, received float"}]],
  ['string min', () => z.string().min(3), "ab", [{"path": [], "message": "String must contain at least 3 character(s)"}]],
  ['string max', () => z.string().max(2), "abc", [{"path": [], "message": "String must contain at most 2 character(s)"}]],
  ['string length', () => z.string().length(2), "abc", [{"path": [], "message": "String must contain exactly 2 character(s)"}]],
  ['number min', () => z.number().min(1), 0, [{"path": [], "message": "Number must be greater than or equal to 1"}]],
  ['number gt', () => z.number().gt(1), 1, [{"path": [], "message": "Number must be greater than 1"}]],
  ['number max', () => z.number().max(9), 10, [{"path": [], "message": "Number must be less than or equal to 9"}]],
  ['number lt', () => z.number().lt(9), 9, [{"path": [], "message": "Number must be less than 9"}]],
  ['array min', () => z.array(z.string()).min(1), [], [{"path": [], "message": "Array must contain at least 1 element(s)"}]],
  ['array max', () => z.array(z.string()).max(1), ["a", "b"], [{"path": [], "message": "Array must contain at most 1 element(s)"}]],
  ['array length', () => z.array(z.string()).length(2), ["a"], [{"path": [], "message": "Array must contain exactly 2 element(s)"}]],
  ['enum value', () => z.enum(['A', 'B']), "C", [{"path": [], "message": "Invalid enum value. Expected 'A' | 'B', received 'C'"}]],
  ['enum missing', () => z.object({ e: z.enum(['A', 'B']) }), {}, [{"path": ["e"], "message": "Required"}]],
  ['enum wrong type', () => z.enum(['A', 'B']), 1, [{"path": [], "message": "Expected 'A' | 'B', received number"}]],
  ['literal', () => z.literal('X'), "Y", [{"path": [], "message": "Invalid literal value, expected \"X\""}]],
  ['regex', () => z.string().regex(/^a$/), "b", [{"path": [], "message": "Invalid"}]],
  ['email', () => z.email(), "nope", [{"path": [], "message": "Invalid email"}]],
  ['url', () => z.url(), "nope", [{"path": [], "message": "Invalid url"}]],
  ['startsWith', () => z.string().startsWith('ab'), "x", [{"path": [], "message": "Invalid input: must start with \"ab\""}]],
  ['endsWith', () => z.string().endsWith('ab'), "x", [{"path": [], "message": "Invalid input: must end with \"ab\""}]],
  ['includes', () => z.string().includes('ab'), "x", [{"path": [], "message": "Invalid input: must include \"ab\""}]],
  ['multipleOf', () => z.number().multipleOf(5), 7, [{"path": [], "message": "Number must be a multiple of 5"}]],
  ['unrecognized keys', () => z.strictObject({ a: z.string() }), {"a": "x", "b": 1, "c": 2}, [{"path": [], "message": "Unrecognized key(s) in object: 'b', 'c'"}]],
  ['union', () => z.union([z.string(), z.number()]), true, [{"path": [], "message": "Invalid input"}]],
  ['discriminated union', () => z.discriminatedUnion('t', [z.object({ t: z.literal('a') }), z.object({ t: z.literal('b') })]), {"t": "c"}, [{"path": ["t"], "message": "Invalid discriminator value. Expected 'a' | 'b'"}]],
  ['refine', () => z.string().refine(() => false), "x", [{"path": [], "message": "Invalid input"}]],
  ['record value', () => z.record(z.string(), z.number()), {"k": "v"}, [{"path": ["k"], "message": "Expected number, received string"}]],
  ['record key', () => z.record(z.string().max(1), z.number()), {"kk": 1}, [{"path": ["kk"], "message": "String must contain at most 1 character(s)"}]],
  ['boolean', () => z.boolean(), "true", [{"path": [], "message": "Expected boolean, received string"}]],
  ['custom message wins', () => z.string().min(3, 'Too short'), "a", [{"path": [], "message": "Too short"}]],
];

describe('zod 3 default messages under zod 4', () => {
  it.each(MESSAGES)('%s', (_label, schema, input, expected) => {
    const r = schema().safeParse(input);
    expect(r.success).toBe(false);
    expect(toValidationIssues(r.error!.issues)).toEqual(expected);
  });
});

describe('toValidationIssues (zod 3 issue lists)', () => {
  it('stops at a type error: no length issue after "Expected string, received array"', () => {
    const r = z.object({ name: z.string().min(1, 'Enter a name') }).safeParse({ name: [] });
    expect(r.error!.issues).toHaveLength(2); // zod 4 runs the length check on the array too
    expect(toValidationIssues(r.error!.issues)).toEqual([{ path: ['name'], message: 'Expected string, received array' }]);
  });

  it("keeps a field's own max message instead of zod 4's safe-integer issue", () => {
    const r = z.object({ qty: z.number().int().max(999, 'Use 999 or less') }).safeParse({ qty: 1e20 });
    expect(toValidationIssues(r.error!.issues)).toEqual([{ path: ['qty'], message: 'Use 999 or less' }]);
  });

  it('reports an unsafe integer when nothing else is wrong (zod 4 rejects it; zod 3 accepted it)', () => {
    const r = z.number().int().safeParse(2 ** 60);
    expect(toValidationIssues(r.error!.issues)).toEqual([{ path: [], message: 'Number must be less than or equal to 9007199254740991' }]);
  });

  it("puts an array's length issue before its elements' issues", () => {
    const r = z.array(z.object({})).length(7).safeParse([1]);
    expect(toValidationIssues(r.error!.issues)).toEqual([
      { path: [], message: 'Array must contain exactly 7 element(s)' },
      { path: [0], message: 'Expected object, received number' },
    ]);
  });
});

describe('behaviour kept through the migration', () => {
  it('defaults give the same output (TicketListQuery)', () => {
    expect(TicketListQuery.parse({})).toEqual({ view: 'open', sort: 'default', limit: 25 });
  });

  it('prefault: an absent prefill list still goes through the parser (zod 3 .default)', () => {
    expect(PurchaseOrderPrefillQuery.parse({})).toEqual({ lines: [] });
    expect(PurchaseOrderPrefillQuery.parse({ lines: 'p1:2' })).toEqual({ lines: [{ productId: 'p1', quantity: 2 }] });
  });

  it('enum-keyed records stay partial and report an unknown key at the key', () => {
    expect(FeatureFlagsSchema.parse({})).toEqual({});
    const r = CreateTicketInput.safeParse({ checklist: { NOT_AN_ITEM: 'PASS' } });
    const issue = toValidationIssues(r.error!.issues).find((i) => i.path[0] === 'checklist');
    expect(issue?.path).toEqual(['checklist', 'NOT_AN_ITEM']);
    expect(issue?.message).toMatch(/^Invalid enum value\. Expected 'POWERS_ON'/);
  });

  it("IsoDateTime keeps zod 3's rule: seconds optional, any fraction, Z only", () => {
    for (const ok of ['2026-01-01T09:30Z', '2026-01-01T09:30:15Z', '2026-01-01T09:30:15.123456Z', '2024-02-29T00:00:00Z']) {
      expect(IsoDateTime.safeParse(ok).success).toBe(true);
    }
    for (const bad of ['2026-02-30T00:00:00Z', '2026-01-01T09:30:00+01:00', '2026-01-01T09:30:00', '2026-01-01 09:30:00Z']) {
      expect(toValidationIssues(IsoDateTime.safeParse(bad).error!.issues)).toEqual([{ path: [], message: 'Invalid datetime' }]);
    }
    expect(isoDateTime({ offset: true }).safeParse('2026-01-01T09:30:00+0100').success).toBe(true);
  });

  it('money stays integer minor units', () => {
    const Money = z.object({ amountMinor: z.number().int() });
    expect(Money.safeParse({ amountMinor: 1999 }).success).toBe(true);
    expect(toValidationIssues(Money.safeParse({ amountMinor: 19.99 }).error!.issues)).toEqual([
      { path: ['amountMinor'], message: 'Expected integer, received float' },
    ]);
  });
});
