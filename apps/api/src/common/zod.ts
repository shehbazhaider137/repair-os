import { Body, type PipeTransform, Query } from '@nestjs/common';
import { type IssueLike, validationIssues } from '@repairos/contracts';
import { validationFailed } from './errors';

/**
 * Structural type for a Zod schema (contracts own the zod dependency; the API never builds its own
 * schemas, it validates with the shared ones).
 */
export interface ParseSchema<T> {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly IssueLike[] } };
}

export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ParseSchema<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    // Sprint 8: Zod 4 issues reduced to Zod 3's list (contracts `validationIssues`), so the 400 body is unchanged.
    throw validationFailed(validationIssues(result.error));
  }
}

/** `@ZodBody(CreateShopInput) input: CreateShopInput` validates the body with a contracts schema. */
export const ZodBody = <T>(schema: ParseSchema<T>) => Body(new ZodValidationPipe(schema));
export const ZodQuery = <T>(schema: ParseSchema<T>) => Query(new ZodValidationPipe(schema));
