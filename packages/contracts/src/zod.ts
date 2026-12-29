import { z } from 'zod';

/**
 * Sprint 8 (zod 3 -> 4): Zod 4 rewrote its built-in English messages ("Required" became
 * "Invalid input: expected string, received undefined", and so on). Those messages reach users: the API returns them
 * in `ApiError.issues[].message` and the web shows them next to fields. This error map reproduces Zod 3's default
 * messages exactly, so the migration changes no visible copy and no response body.
 *
 * It is installed with `z.config({ customError })`, the lowest-precedence map: a message set on a schema or check
 * (`.min(1, 'Enter a name')`, `{ error: ... }`) or passed at parse time still wins, exactly as in Zod 3.
 *
 * Issues raised with `ctx.addIssue` inside a `.transform()` pass `continue: true`: Zod 3 treated them as non-fatal
 * ("dirty"), so a union still reported that option's message (IMEI, serial) instead of a bare "Invalid input".
 *
 * Every contracts module imports `z` from here, so the map is in place before any contracts schema parses, and
 * because `z.config` is global to the zod instance, the web's own schemas get it too.
 */

/** Zod 3's `getParsedType`, which named the "received" type in its messages. */
function parsedType(data: unknown): string {
  switch (typeof data) {
    case 'undefined':
      return 'undefined';
    case 'string':
      return 'string';
    case 'number':
      return Number.isNaN(data) ? 'nan' : 'number';
    case 'boolean':
      return 'boolean';
    case 'function':
      return 'function';
    case 'bigint':
      return 'bigint';
    case 'symbol':
      return 'symbol';
    case 'object': {
      if (Array.isArray(data)) return 'array';
      if (data === null) return 'null';
      const d = data as { then?: unknown; catch?: unknown };
      if (typeof d.then === 'function' && typeof d.catch === 'function') return 'promise';
      if (typeof Map !== 'undefined' && data instanceof Map) return 'map';
      if (typeof Set !== 'undefined' && data instanceof Set) return 'set';
      if (typeof Date !== 'undefined' && data instanceof Date) return 'date';
      return 'object';
    }
    default:
      return 'unknown';
  }
}

/** Zod 3's `util.joinValues`: strings quoted with single quotes. */
const joinValues = (values: readonly unknown[], separator = ' | '): string =>
  values.map((v) => (typeof v === 'string' ? `'${v}'` : String(v))).join(separator);

/** Zod 3 named some expected types differently. */
const EXPECTED_V3: Record<string, string> = { record: 'object', tuple: 'array' };

type Issue = z.core.$ZodRawIssue & { inst?: { _zod: { def: { type: string } } } };

/** The Zod 3 message for a Zod 4 issue, or undefined to fall through to Zod's own. */
export function zod3Message(issue: Issue): string | undefined {
  const iss = issue as Issue & Record<string, unknown>;
  switch (issue.code) {
    case 'invalid_type': {
      const input = issue.input;
      if (iss.expected === 'int') return `Expected integer, received ${typeof input === 'number' ? 'float' : parsedType(input)}`;
      if (input === undefined) return 'Required';
      // Zod 3 accepted Infinity as a number; Zod 4 rejects it as a type error. Closest Zod 3 copy.
      if (typeof input === 'number' && !Number.isNaN(input) && !Number.isFinite(input)) return 'Number must be finite';
      const expected = String(iss.expected);
      return `Expected ${EXPECTED_V3[expected] ?? expected}, received ${parsedType(input)}`;
    }
    case 'invalid_value': {
      const values = (iss.values as unknown[] | undefined) ?? [];
      const kind = issue.inst?._zod.def.type;
      if (kind === 'enum') {
        // Zod 3's z.enum checked the type first: "Required" / "Expected 'A' | 'B', received number".
        if (issue.input === undefined) return 'Required';
        if (typeof issue.input !== 'string' && values.every((v) => typeof v === 'string'))
          return `Expected ${joinValues(values)}, received ${parsedType(issue.input)}`;
        return `Invalid enum value. Expected ${joinValues(values)}, received '${String(issue.input)}'`;
      }
      return `Invalid literal value, expected ${JSON.stringify(values.length === 1 ? values[0] : values, (_k, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      )}`;
    }
    case 'unrecognized_keys':
      return `Unrecognized key(s) in object: ${joinValues(iss.keys as string[], ', ')}`;
    case 'invalid_union':
      if (iss.discriminator !== undefined && Array.isArray(iss.options))
        return `Invalid discriminator value. Expected ${joinValues(iss.options as unknown[])}`;
      return 'Invalid input';
    case 'invalid_key': {
      // Zod 3 reported the key schema's own issue at the key's path.
      const nested = (iss.issues as { message?: string; code?: string; errors?: { message?: string }[][] }[] | undefined)?.[0];
      return nested?.message ?? 'Invalid input';
    }
    case 'invalid_element':
      return 'Invalid input';
    case 'invalid_format': {
      switch (iss.format) {
        case 'regex':
          return 'Invalid';
        case 'starts_with':
          return `Invalid input: must start with "${String(iss.prefix)}"`;
        case 'ends_with':
          return `Invalid input: must end with "${String(iss.suffix)}"`;
        case 'includes':
          return `Invalid input: must include "${String(iss.includes)}"`;
        case 'guid':
          return 'Invalid uuid';
        default:
          return `Invalid ${String(iss.format)}`;
      }
    }
    case 'too_small': {
      const exact = iss.exact === true;
      const inclusive = iss.inclusive !== false;
      const min = String(iss.minimum);
      switch (iss.origin) {
        case 'array':
          return `Array must contain ${exact ? 'exactly' : inclusive ? 'at least' : 'more than'} ${min} element(s)`;
        case 'string':
          return `String must contain ${exact ? 'exactly' : inclusive ? 'at least' : 'over'} ${min} character(s)`;
        case 'number':
        case 'int':
        case 'bigint':
          return `Number must be ${exact ? 'exactly equal to ' : inclusive ? 'greater than or equal to ' : 'greater than '}${min}`;
        case 'date':
          return `Date must be ${exact ? 'exactly equal to ' : inclusive ? 'greater than or equal to ' : 'greater than '}${String(new Date(Number(iss.minimum)))}`;
        default:
          return 'Invalid input';
      }
    }
    case 'too_big': {
      const exact = iss.exact === true;
      const inclusive = iss.inclusive !== false;
      const max = String(iss.maximum);
      switch (iss.origin) {
        case 'array':
          return `Array must contain ${exact ? 'exactly' : inclusive ? 'at most' : 'less than'} ${max} element(s)`;
        case 'string':
          return `String must contain ${exact ? 'exactly' : inclusive ? 'at most' : 'under'} ${max} character(s)`;
        case 'number':
        case 'int':
          return `Number must be ${exact ? 'exactly' : inclusive ? 'less than or equal to' : 'less than'} ${max}`;
        case 'bigint':
          return `BigInt must be ${exact ? 'exactly' : inclusive ? 'less than or equal to' : 'less than'} ${max}`;
        case 'date':
          return `Date must be ${exact ? 'exactly' : inclusive ? 'smaller than or equal to' : 'smaller than'} ${String(new Date(Number(iss.maximum)))}`;
        default:
          return 'Invalid input';
      }
    }
    case 'not_multiple_of':
      return `Number must be a multiple of ${String(iss.divisor)}`;
    case 'custom':
      return 'Invalid input';
    default:
      return undefined;
  }
}

z.config({ customError: (issue) => zod3Message(issue as Issue) });

/**
 * A record keyed by an enum, partial, as Zod 3's `z.record(Enum, V)` was. Zod 4's `z.record(Enum, V)` requires every
 * key, and its `z.partialRecord(Enum, V)` reports an unknown key as "Unrecognized key(s)" on the whole record; piping
 * the key through a string keeps Zod 3's issue on the key itself (`["checklist", "FOO"]`, "Invalid enum value...").
 */
export const enumRecord = <K extends z.ZodEnum<Record<string, string>>, V extends z.ZodType>(key: K, value: V) => z.partialRecord(z.string().pipe(key), value);

/**
 * Zod 3's `z.string().datetime()` regex (precision unset, not local): seconds optional, any fraction, `Z` or, with
 * `offset`, `+hh:mm` / `+hhmm`. Zod 4's `z.iso.datetime()` requires seconds and rejects `+0100`, so a client sending
 * `2026-01-01T09:30Z` would start getting 400s; the contracts keep the zod 3 rule.
 */
const DATE_SOURCE =
  '((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))';
const TIME_SOURCE = '([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d+)?)?';
const DATETIME = new RegExp(`^${DATE_SOURCE}T${TIME_SOURCE}(Z)$`);
const DATETIME_OFFSET = new RegExp(`^${DATE_SOURCE}T${TIME_SOURCE}(Z|([+-]\\d{2}:?\\d{2}))$`);

/** ISO 8601 date-time string, exactly as zod 3's `z.string().datetime({ offset })` accepted it ("Invalid datetime"). */
export const isoDateTime = (opts: { offset?: boolean } = {}) => z.stringFormat('datetime', opts.offset ? DATETIME_OFFSET : DATETIME);

export { z };
