import { CheckoutInput, CreateCustomerInput, CreateDeviceInput, CreateShopInput, CreateTicketInput, TicketListQuery, UpdateBusinessHoursInput } from '@repairos/contracts';
import { describe, expect, it } from 'vitest';
import { toApiError } from './api-error.filter';
import { type ParseSchema, ZodValidationPipe } from './zod';

const SCHEMAS: Record<string, ParseSchema<unknown>> = {
  CheckoutInput,
  CreateCustomerInput,
  CreateDeviceInput,
  CreateShopInput,
  CreateTicketInput,
  TicketListQuery,
  UpdateBusinessHoursInput,
};

/**
 * Sprint 8 (zod 3 -> 4): pins the exact 400 body the validation pipe produces. Every expected list below was
 * recorded with zod 3.25 on the pre-migration contracts; the migration must not change a path, a message, or the
 * order (type errors, unions, enum-keyed records, array length vs element issues, integers).
 */
const CASES: [string, unknown, { path: (string | number)[]; message: string }[]][] = [
  [
    'CreateShopInput',
    {},
    [{"path":["name"],"message":"Required"},{"path":["country"],"message":"Required"}],
  ],
  [
    'CreateShopInput',
    {"name":"","country":"XX","phone":5,"extra":true},
    [{"path":["name"],"message":"String must contain at least 2 character(s)"},{"path":["country"],"message":"Invalid enum value. Expected 'US' | 'GB' | 'PK', received 'XX'"},{"path":["phone"],"message":"Expected string, received number"}],
  ],
  [
    'CreateShopInput',
    {"name":'x'.repeat(200),"country":"US","timezone":""},
    [{"path":["name"],"message":"String must contain at most 80 character(s)"},{"path":["timezone"],"message":"String must contain at least 1 character(s)"}],
  ],
  [
    'CreateDeviceInput',
    {"type":"PHONE","brand":"Apple","model":"iPhone 15","imei":"12345"},
    [{"path":["imei"],"message":"This IMEI isn't valid. Check the 15 digits (dial *#06# on the phone). IMEI has 15 digits"}],
  ],
  [
    'CreateDeviceInput',
    {"type":"LAPTOP","brand":"Dell","model":"XPS","serial":"!"},
    [{"path":["serial"],"message":"Use 4–30 letters and numbers"}],
  ],
  [
    'CreateCustomerInput',
    {"firstName":[],"email":"nope"},
    [{"path":["firstName"],"message":"Expected string, received array"},{"path":["email"],"message":"Invalid input"}],
  ],
  [
    'UpdateBusinessHoursInput',
    {"days":[1]},
    [{"path":["days"],"message":"Array must contain exactly 7 element(s)"},{"path":["days",0],"message":"Expected object, received number"}],
  ],
  [
    'CreateTicketInput',
    {"checklist":{"NOT_AN_ITEM":"PASS"}},
    [{"path":["checklist","NOT_AN_ITEM"],"message":"Invalid enum value. Expected 'POWERS_ON' | 'SCREEN' | 'FRONT_CAMERA' | 'REAR_CAMERA' | 'BUTTONS' | 'BIOMETRICS' | 'SPEAKERS' | 'MICROPHONE' | 'CHARGING' | 'WIRELESS' | 'LIQUID' | 'KEYBOARD' | 'TRACKPAD' | 'PORTS' | 'BATTERY' | 'WEBCAM' | 'DISPLAY_OUTPUT' | 'DISC_DRIVE' | 'CONTROLLERS' | 'STRAP', received 'NOT_AN_ITEM'"}],
  ],
  [
    'TicketListQuery',
    {"limit":"7","view":"nope","status":[""]},
    [{"path":["view"],"message":"Invalid enum value. Expected 'open' | 'mine' | 'unassigned' | 'ready' | 'overdue' | 'closed' | 'all', received 'nope'"},{"path":["limit"],"message":"Use 25, 50 or 100"}],
  ],
  [
    'CheckoutInput',
    {"lines":"x","tenders":[{"method":"CASH","amountMinor":1.5}]},
    [{"path":["sessionId"],"message":"Required"},{"path":["lines"],"message":"Expected array, received string"},{"path":["expectedTotalMinor"],"message":"Required"},{"path":["tenders",0,"amountMinor"],"message":"Expected integer, received float"},{"path":["tenders",0,"tenderedMinor"],"message":"Required"}],
  ],
];

function bodyFor(schema: ParseSchema<unknown>, input: unknown): unknown {
  try {
    new ZodValidationPipe(schema).transform(input);
  } catch (e) {
    return toApiError(e);
  }
  throw new Error('expected a validation error');
}

describe('ZodValidationPipe 400 body (zod 3 parity)', () => {
  it.each(CASES)('%s %j', (name, input, issues) => {
    expect(JSON.stringify(bodyFor(SCHEMAS[name]!, input))).toBe(
      JSON.stringify({ statusCode: 400, code: 'VALIDATION_FAILED', message: 'Validation failed', issues }),
    );
  });

  it('passes the parsed value (defaults applied) through on success', () => {
    const out = new ZodValidationPipe(TicketListQuery).transform({});
    expect(out).toMatchObject({ view: 'open', sort: 'default' });
  });
});
