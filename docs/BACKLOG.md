# Backlog

Known follow-ups that are deliberately not in the current sprint. Each item says where it came from.

## Done in Sprint 9 (kept for context)

- **Drop the 3-argument `app_stale_import_batches` wrapper** (Sprint 8 review, nit 5): dropped by migration
  `20270112090000_drop_stale_import_batches_wrapper` (as `repairos_definer` through `SET ROLE`, so it also applies on
  Neon, where the migrating login is a member WITH INHERIT FALSE; checked by applying every migration as a
  non-superuser login with that membership). Tests: `apps/api/test/schema.test.ts` (only the 4-argument function is
  left), `apps/api/test/sprint7-review-imports.test.ts` (the 3-argument call fails).
- **Shared store for rate limits** (Sprint 0 API): already done before Sprint 9 (B32, commit 9c79063). The auth
  limiters in `apps/api/src/auth/auth-front.ts` take `storeFor(name) = limits.expressStore(name)`, an
  express-rate-limit store in the shared Redis (`apps/api/src/common/rate-limit-store.ts`, keys
  `{RATE_LIMIT_PREFIX}:express:{name}:…`), so every API instance counts together and counts survive a restart. Test:
  `apps/api/test/api.test.ts` "auth rate limits are shared across API instances (backlog B32)".
- **Customer CSV import (Sprint 7)** (Sprint 4 ruling R3): built in Sprint 7 (commit 9d96319) on the import wizard:
  kind `customers` in `apps/api/src/imports` (customers with devices; dry run, commit, background run, undo), web
  page `apps/web/src/app/(main)/(app)/customers/import`. Tests: `apps/api/test/imports.test.ts` "customer + device
  import (IM3)".

## Done in Sprint 6 (kept for context)

- Billing ties extra shops to subscriptions (Sprint 0 API review, finding 15): `POST /api/shops` is allowed when the
  user owns no shop or every owned shop is paid for (FULL access with a subscription, or complimentary; F28), else
  `403 SHOP_LIMIT_REACHED { reason: 'UNPAID_SHOP', blockingShop }`. `SHOP_OWNED_LIMIT` stays as a safety cap, raised to
  10, with the 5-per-hour limit. `GET /api/me` reports `shopCreation`. Tests: `apps/api/test/billing.test.ts`.

## Done in Sprint 1 (kept for context)

- Finding 14 (email verification before invites attach memberships): resolved by design (story §3). Accepting needs
  the secret token from the invite email *and* a signed-in account with that email; on accept `emailVerified` is set
  unless the link was exposed through "Copy invite link" (D7). Tests: `apps/api/test/invites.test.ts`.
- Finding 15 (cap `POST /api/shops`): 3 owned shops + 5 per hour, tested at the boundary.

## Done in the review fix (kept for context)

- Finding 12 (getSession dropped refreshed `Set-Cookie`): fixed. The auth guard calls
  `getSession({ returnHeaders: true })` and forwards `Set-Cookie`, so sliding session expiry and
  cleared cookies reach the browser through `/api/*` calls (test: "forwards the refreshed session cookie").

### Stale-tab requests can be cached under the previous shop (Sprint 2, in progress)
*Web side done in `feat/sprint2-web-design`:* `apiFetch` sends `X-Shop-Id` on every shop-scoped request and
discards a response whose echoed `X-Shop-Id` differs (`ACTIVE_SHOP_CHANGED`, refetches `/api/me`). Still open: the
API guard + echo, the "You're now working in {shop}" banner, and the two-tab Playwright test.

*Source: Sprint 1 web fixes (M3 follow-up).*
If tab 2 switches shop, a request already sent by tab 1 is answered for the new shop but cached under the old shop's key until the next `/me` refetch (focus or 403) drops it. Close it fully by having the API echo `shopId` in shop-scoped responses (or accept an `X-Shop-Id` header and reject a mismatch with 409), with the web client discarding mismatched responses.
**API side done (Sprint 2, A13):** every shop-scoped route (`@RequirePermission` / `@ShopScoped`, Sprint 1 routes
included) rejects a mismatching `X-Shop-Id` with `409 ACTIVE_SHOP_CHANGED` before the handler runs and echoes the
session shop in `X-Shop-Id`; CORS allows/exposes the header. Remaining: the web client (send the header, discard
mismatched responses) and the two-tab Playwright test.

### Done in Sprint 2: flaky mocked e2e, onboarding country select (BK2)
*Source: Sprint 1 web fixes.* Playwright runs with `reducedMotion: 'reduce'` and picks Astryx `Selector` options
through `selectOption()` (`e2e/tests/support/select.ts`): waits for the listbox and the option, clicks, then checks
the trigger shows the choice. `--repeat-each=50 --retries=0` on `onboarding.spec.ts`: 200/200 passed.

### Done in the Sprint 2 API fix: clean up expired ticket idempotency keys
*Source: Sprint 2 API.*
Expired `ticket_idempotency_keys` rows were only replaced when the same key was reused. **Done:** the worker's
`maintenance` queue runs `idempotency-key-purge` daily (03:43 UTC, BullMQ job scheduler), which calls
`app_purge_ticket_idempotency_keys` and deletes rows older than `IDEMPOTENCY_WINDOW_MINUTES` (10 minutes; the
function never deletes younger keys). The same queue runs the daily `passcode-sweep` (code review H1 backstop).
Tests: `apps/api/test/maintenance.test.ts`, `apps/worker/src/maintenance-jobs.test.ts`.

### Messaging go-live: buy numbers and register WhatsApp senders (launch, needs product-owner approval)
*Source: Sprint 3 decisions B21–B24.*
Costs money and needs outside registration with lead time: Twilio account and per-shop subaccounts, a US toll-free number with verification, UK mobile numbers, WhatsApp sender registration and Meta template approval. Until then messaging runs in outbox mode, and shops use email plus WhatsApp click-to-chat.

### Done: audit SQL functions for the TIMESTAMP(3) vs CURRENT_TIMESTAMP rounding trap (Sprint 3 review)
*Source: storage clean-up flake root cause.*
`TIMESTAMP(3)` columns round to the nearest millisecond, while `CURRENT_TIMESTAMP` keeps microseconds for the whole transaction, so a row written with `CURRENT_TIMESTAMP` can compare as "in the future" within the same transaction. Fixed in `app_due_storage_cleanup`/`app_finish_storage_cleanup`; the Sprint 3 code review must check every other SQL function and query that writes and then compares such timestamps in one transaction.

**Done (SQL clock audit, migration `20270107090000_sql_clock_audit`).** Latest definition of every function / trigger in
`packages/db/prisma/migrations`, and every raw query in `packages/db/src`, `packages/*/src`, `apps/api/src`,
`apps/worker/src` that uses `now()` / `CURRENT_TIMESTAMP`. The trap needs a TIMESTAMP(3) value written from the
database clock and compared with that clock (or with a just-written value) in the same transaction at sub-millisecond
precision; nothing else has it. One two-clock mismatch (import sweep) is fixed.

| Place checked | Result | Why |
| --- | --- | --- |
| `app_due_storage_cleanup` / `app_finish_storage_cleanup` | safe (fixed in `20261210100000`) | one `date_trunc('milliseconds', now())` value for the insert and both comparisons |
| `app_stale_import_batches` + `sweepStaleImports` (import sweep) | **fixed** | listed against the DB clock, then re-checked against the JS `now` taken before the listing: a batch crossing the limit between the two was listed and skipped until the next sweep, and an injected `now` was ignored. Now takes `p_now` (NULL = DB time); test `apps/api/test/sprint7-review-imports.test.ts` "one clock (SQL clock audit)" (exact ms boundary, sweep with an injected `now`) |
| `app_support_emails_due` (support-email retry) | safe | reads only; `createdAt` written by Prisma (JS clock) in an earlier transaction; min age 15 min; no second-clock re-check |
| `app_sweep_unused_passcodes` (daily maintenance) | safe | `passcodeSetAt` from JS; 60-minute cutoff; the `ticket_events` row it writes with `now()` is not compared |
| `app_purge_ticket_idempotency_keys` (idempotency cleanup) | safe | cutoff at least 10 minutes back; `sales_idempotency_keys.createdAt = now()` and `ticket_idempotency_keys` DB default are only compared with minute windows; stock keys use one JS clock (`claimIdempotencyKey`) |
| ticket check-in idempotency window (`tickets.service.ts`) | safe | DB-default `createdAt` against a JS window start 10 minutes back: no sub-ms comparison |
| `app_purge_import_batch_rows` | safe | cutoff at least 1 day; writes `rowsPurgedAt = now()`, compared only with `IS NULL` |
| `app_purge_messaging` / `app_purge_billing_webhook_events` | safe | 30 / 90-day cutoffs; `receivedAt` / `processedAt` written by `app_record_*` / `app_mark_*` in other transactions |
| `app_record_webhook_event`, `app_record_billing_webhook_event`, `app_mark_*_processed`, `app_take_pending_webhook_events` | safe | write `receivedAt` / `processedAt = now()`; never compared with time in the same transaction (`processedAt IS NULL` only) |
| `app_due_messages` (notification grace / scheduler) | safe | takes `p_now` from the caller; `scheduledFor`, `nextAttemptAt`, `sendStartedAt`, `createdAt` written by the JS clock |
| `app_next_notification_work_at` | safe | read-only; returns `now()` or a stored time, the caller turns it into a delay of at least `MIN_REARM_SECONDS` |
| `app_billing_due_shops` / billing jobs (trial end, past-due grace, complimentary end) | safe | `p_now` from the caller; `trialEndsAt` from `app_trial_ends_at` is an exact `.999` ms value; grace windows in days |
| `app_ensure_billing_defaults` (`trialEndsAt`) | safe | the trial end is the end of a shop-local day 14 days on; not compared in the creating transaction |
| `app_tickets_first_ready` (trigger) | safe | takes `statusChangedAt` (JS) when it changed; the `now()` fallback is only stored, reports compare it with day bounds |
| `app_erase_customer` | safe | writes `erasedAt` / `archivedAt` / `updatedAt = CURRENT_TIMESTAMP`; erased state is tested with `IS NOT NULL` |
| `app_ensure_ticket_defaults`, `app_ensure_inventory_defaults`, `app_ensure_sales_defaults` | safe | `updatedAt` only |
| `app_ticket_event_to_outbox` (trigger), `app_pending_notification_outbox` | safe | copies the event's JS `createdAt`; ordering only |
| 2FA lockout (`auth-front.ts`, `lockedUntil`), pilot codes (`expiresAt`), invitations, quote expiry | safe | set and compared with the JS clock (`Date.now()` / a passed `now`) |
| raw `updatedAt = now()` / `CURRENT_TIMESTAMP` writes (counters in `packages/db/src` tickets / sales / stock / billing, `packages/notifications` engine / links / privacy / context, `apps/api` shops / staff / imports / print / beta / products) | safe | bookkeeping only, never compared; SMS usage `warnedAt` / `usedUpAt` set once (`IS NULL`) |
| import undo "used since import" (`import-undo.ts`) | safe | compares `updatedAt` / `createdAt` with 2-second and 1-minute tolerances |

### Done: expose pickup-signature mode to front desk (Sprint 4)
*Source: Sprint 3 web fixes.* The pickup-signature mode is only readable with `settings.view`, so front desk learns it is REQUIRED only from a 400. Put the mode on `TicketDetail` (readable with `tickets.view`). **API done (Sprint 4):** `TicketDetail.signatureModes`; test
`apps/api/test/inventory-stock.test.ts` (FD without `settings.view` sees REQUIRED). **Web done:** the collect dialog reads
`signatureModes` (`components/tickets/status-change.tsx`, `TicketDetailPage.tsx`).

### Done: record when the shop's tax mode changed (Sprint 4)
*Source: Sprint 3 web fixes.* The price-list "prices were entered in the other tax mode" banner is remembered per browser. Store a `taxModeChangedAt` on the shop so the banner is reliable for every user. **API done (Sprint 4):** set/cleared by
`PATCH /api/shop/tax-settings`; `GET /api/shop/tax-mode-notice`, `POST /api/shop/tax-mode-notice/dismiss` (audited). **Web done:**
`components/TaxModeNoticeBanner.tsx` on the price list and product list.

### Hourly scheduler for the low-stock digest (before production)
*Source: Sprint 4 ruling R2.* Vercel Hobby allows only a daily cron, so staging sends the digest from the 03:17 UTC catch-up. Before production (Vercel Pro) add an hourly cron so the digest arrives at 08:00 shop time.

### Accountant review: deposits and tax point (before paid launch)
Sprint 5 R5 puts no tax on deposits. Confirm with a UK accountant (HMRC advance-payment tax point) and a PK tax adviser; if needed, issue a tax invoice for deposits.

### Legal review of invoice wording and refund policy text (before paid launch)
Sprint 5 E14 invoice titles, UK full vs simplified VAT invoices, PK sales tax invoice content, sample refund policy (R6).

### FBR Tier-1 check for Pakistan pilots (before PK beta)
Ask pilot shops whether FBR POS integration applies to them (R7). If yes, plan FBR integration before the PK beta.

### Confirm subscription prices (before go-live)
Sprint 6 R1 uses working figures (PK $20/month USD, UK and extra-user/SMS bundle prices). Product owner confirms.

### Stripe account and go-live (before paid launch)
Create the Stripe account for the RepairOS entity, test and live keys, statement descriptor, portal branding; run the price setup script; switch production to `BILLING_PROVIDER=stripe` (Sprint 6 R2).

### Accountant: tax on RepairOS subscriptions; legal: subscription terms and data retention (before paid launch)
Stripe Tax decision (R3); auto-renewal, cancellation, refunds of unused annual time, retention of cancelled shops' data (R4).
