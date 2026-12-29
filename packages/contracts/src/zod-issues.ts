/**
 * Sprint 8 (zod 3 -> 4): turn Zod issues into the `ApiError.issues` list exactly as Zod 3 produced it.
 *
 * The default messages already match (see ./zod.ts). What Zod 4 also changed is *which* issues it reports when an
 * input is invalid in more than one way, and in which order:
 *  1. after a type error, Zod 4 still runs length checks on anything with a `.length` (`{ name: [] }` gives
 *     "Expected string, received array" and then "Enter a name"); Zod 3 stopped at the type error.
 *  2. `.int()` also rejects integers outside the safe range with its own issue, which came before the field's own
 *     `.max()` message ("Use 999 or less"). Zod 3 had no such check.
 *  3. arrays report their element issues before their own length issue; Zod 3 reported the length first.
 * This keeps the first issue per field, and the response body, identical to Zod 3's.
 */

/** `ApiError.issues[number]`. */
export interface ValidationIssue {
  path: (string | number)[];
  message: string;
}

/** The parts of a Zod 4 issue this reads (also fits our own `{ path, message }` issues). */
export interface IssueLike {
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly code?: string;
  readonly origin?: string;
  readonly note?: string;
}

const SAFE_INT_NOTE = 'Integers must be within the safe integer range.';

const toPath = (path: readonly PropertyKey[]): (string | number)[] =>
  path.map((k) => (typeof k === 'symbol' ? (k.description ?? String(k)) : k));
const pathKey = (path: readonly (string | number)[]) => JSON.stringify(path);
const isUnder = (path: readonly (string | number)[], parent: readonly (string | number)[]) =>
  path.length > parent.length && parent.every((k, i) => path[i] === k);

export function toValidationIssues(issues: readonly IssueLike[]): ValidationIssue[] {
  // 1. A type error ends its path.
  const typed = new Set<string>();
  const afterType: IssueLike[] = [];
  for (const issue of issues) {
    const key = pathKey(toPath(issue.path));
    if (typed.has(key)) continue;
    if (issue.code === 'invalid_type') typed.add(key);
    afterType.push(issue);
  }
  // 2. The safe-integer range issue only when nothing else is wrong with the field.
  const counts = new Map<string, number>();
  for (const issue of afterType) {
    const key = pathKey(toPath(issue.path));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const kept = afterType.filter((i) => i.note !== SAFE_INT_NOTE || counts.get(pathKey(toPath(i.path))) === 1);
  // 3. An array's own length issue goes before its elements' issues.
  const out = kept.map((i) => ({ issue: i, path: toPath(i.path) }));
  for (let idx = 0; idx < out.length; idx++) {
    const { issue, path } = out[idx]!;
    if (issue.origin !== 'array' || (issue.code !== 'too_small' && issue.code !== 'too_big')) continue;
    let j = idx;
    while (j > 0 && isUnder(out[j - 1]!.path, path)) j--;
    if (j < idx) out.splice(j, 0, ...out.splice(idx, 1));
  }
  return out.map(({ issue, path }) => ({ path, message: issue.message }));
}

/** `toValidationIssues` for a failed `safeParse` result's error. */
export const validationIssues = (error: { readonly issues: readonly IssueLike[] }): ValidationIssue[] => toValidationIssues(error.issues);
