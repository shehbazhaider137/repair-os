/**
 * Path builder with no dependencies, so light pages (the public status page) can use it without the app's query
 * hooks. Re-exported from `sprint3-queries.ts`, where it used to live.
 */

/** `/api/tickets/:id/items` + `{ id }` → `/api/tickets/tkt_1/items`. Unknown params stay as `:name`. */
export function apiPath(template: string, params: Record<string, string> = {}, query?: Record<string, string | number | boolean | null | undefined>): string {
  const path = template.replace(/:(\w+)/g, (m, k: string) => (params[k] !== undefined ? encodeURIComponent(params[k]!) : m));
  if (!query) return path;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
