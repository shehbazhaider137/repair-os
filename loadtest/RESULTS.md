# Load test results

## Sprint 9: public status page (frontend, web SSR CPU, local processes, 2026-12-29)

**Verdict: the web's own CPU per public page is down about 20 to 25 %, and one `next start` process now serves about
200 pages a second on one core with a web-side p95 of 62 to 66 ms (before: about 165 a second, p95 72 to 77 ms). At 90
pages a second the web-side p95 is 9 to 10 ms (before: 18 to 20 ms, with p99 spikes to 180 to 235 ms).** Most of what is
left, about 5 ms of the roughly 6 ms a page costs, is Next.js's own per-request work (proxy/middleware adapter, routing,
the RSC render plus the HTML render, streaming). This app can't remove that without dropping the App Router renderer.
**This is one 4-vCPU machine shared with another agent's tests, not the Public burst.** The burst was not rerun. When
the API ran on the same box, it (about 15 ms CPU a page) was the limit: at c=10 it used 1.6 to 1.8 cores against the
web's 0.9.

### Setup

| | |
|---|---|
| Code | `integration/sprint9` (08ae7e5) = **before**; this change = **after**. Production builds: `next build` (into `.next-loadtest`, `API_URL` baked as for the stack) and `next start`, `NODE_ENV=production`. Never dev mode |
| API | `node apps/api/dist/main.js`, `NODE_ENV=production`, the values in `config/api.env` (port, DB, Redis and `RATE_LIMIT_PREFIX` changed to private ones), one process with pool 10 |
| Data | `loadtest/seed.mjs --shops 20 --large 2 --large-customers 2000 --large-tickets 3000`: 400 status tokens. Each page shows status and due date with no quote, notes or photos, like most burst tokens. The allowlist now also accepts `repairos_s9b*` |
| Load | A small Node closed/open-loop generator, localhost only. Every request uses a random seeded token and a new client IP in `X-Forwarded-For`, so per-IP limits act per customer as in k6. Rate-limit keys were flushed between runs (per-token limit 30/min). Responses were checked for 200 and the page heading. Runs: c=1 for 10 s, c=10 for 12 s, a fixed 60 or 90 req/s for 12 s, after a 6 s warm-up. Before and after interleaved, 2 rounds. `Accept-Encoding: identity` unless marked gzip (k6 and browsers send gzip) |
| CPU | utime + stime of the `next-server` process (and of the API) from `/proc` across the run, divided by the requests |
| Web only | To measure the web alone, as on Vercel where it has its own CPU, the loader's `API_URL` pointed at a stub on localhost. The stub returns one recorded real API answer for any token, so the API's CPU and latency drop out |

### Results: web only (stub API); two rounds, ranges

| Load | | req/s | p50 ms | p95 ms | p99 ms | web CPU ms / page |
|---|---|---|---|---|---|---|
| c=1 | before | 121 to 131 | 7.1 to 7.5 | 10.4 to 11.6 | 11.8 to 14.8 | 8.2 to 9.2 |
| | **after** | 149 to 157 | 5.7 to 6.1 | 9.6 to 9.7 | 10.9 to 11.6 | **7.0 to 7.2** |
| c=10 (saturates the web: one JS thread) | before | 163 to 171 | 56 to 58 | 72 to 77 | 109 to 145 | 7.1 to 7.7 |
| | **after** | **197 to 209** | 46 to 48 | 62 to 66 | 78 | **5.9 to 6.0** |
| c=10, gzip | before | 153 to 155 | 62 to 63 | 78 to 88 | 97 to 196 | 8.1 to 8.4 |
| | **after** | 175 to 187 | 52 | 68 to 69 | 93 to 109 | **6.7 to 7.1** |
| 60 req/s | before | 60 | 8.0 to 8.3 | 12.2 to 12.9 | 14.1 to 14.7 | 8.5 to 8.9 |
| | **after** | 60 | 6.4 to 6.6 | 10.1 to 10.6 | 11.7 to 12.6 | **6.8 to 7.5** |
| 90 req/s | before | 90 | 7.2 to 7.3 | 18.3 to 19.9 | 179 to 236 | 8.3 to 8.7 |
| | **after** | 90 | 5.6 to 5.7 | **9.2 to 9.6** | 10.9 to 12.2 | **6.1 to 6.5** |

### Results: web + real API on the same box (seeded `repairos_s9b`); two rounds, ranges

| Load | | req/s | p50 ms | p95 ms | web CPU ms / page | API CPU ms / page |
|---|---|---|---|---|---|---|
| c=1 | before | 21 to 25 | 39 to 46 | 44 to 56 | 14.7 to 18.2 | 21.5 to 24.9 |
| | **after** | 25 to 27 | 37 to 39 | 43 to 44 | **11.5 to 12.5** | 21.8 to 22.6 |
| c=10 | before | 98 to 104 | 94 to 99 | 126 to 136 | 10.0 to 10.4 | 15.2 to 16.0 |
| | **after** | 110 to 113 | 86 to 89 | 114 to 122 | **8.2 to 8.3** | 15.4 to 15.5 |
| c=10, gzip | before | 92 to 99 | 98 to 106 | 133 to 145 | 10.8 to 11.6 | 15.4 to 16.0 |
| | **after** | 103 to 119 | 82 to 94 | 109 to 126 | **8.1 to 9.2** | 14.3 to 15.7 |
| 60 req/s | before | 60 | 41 to 44 | 48 to 163 | 10.0 to 11.9 | 18.4 to 19.4 |
| | **after** | 60 | 32 to 40 | 44 to 46 | **7.9 to 8.6** | 18.3 to 19.3 |

CPU per page is higher at low rates than at saturation: an idle event loop does fixed work per wake-up, and a busy one
shares it across requests. Compare rows at the same load only. The box was not always quiet (load average 1 to 4 during
these runs; earlier runs at 8 to 14 were thrown away), so one-off p99 values are noisy.

### What the profile showed (before; `node --cpu-prof` and inspector sampling of a warm `next start`, source-mapped)

Self plus inclusive time of a saturated web process (c=10). Shares are of busy samples:

- **React's HTML render (Fizz) about 25 %**, of which Astryx and StyleX about 8 %. **The RSC (Flight) render about
  10 %, and decoding it for the HTML render about 6 %.** Next's app-render, streaming, route module, tracer,
  base-server and router: about 25 to 30 %. Node streams/http/async_hooks: the rest.
- **The page's own code:** `fmtDate` at **4 %** self, because `new Intl.DateTimeFormat` ran for every date on every
  render. The server-side `fetch` (Next's patched fetch over undici, whose HTTP parser is WebAssembly) at about 4.5 %.
  Zod 1 %. `proxy.ts` plus CSP 2 to 3 %.
- **gzip** (Next's `compression` in `next start`): **about 25 % of web CPU** with `Accept-Encoding: gzip` (12.3 against
  9.0 ms a page in the same run). Vercel doesn't run this: its edge compresses.
- Experiments on the same build: a trivial page under the same root layout with no API call cost **5.0 ms**; adding the
  API call cost **8.5**; the full page cost **10.0** (c=10, no gzip, shared box). So about half of the page was the
  framework floor, about a third the data load (fetch, plus the render waiting on it), and the rest the view.
- Client graph: the page's client component needed **34 JS chunks** (48 `<script>` tags, 2.2 MB raw / 710 KB gzip).
  It pulled in the staff app's `Providers` (React Query client, Next link adapter, service-busy notice), the staff
  quote table (through `QuoteParts`), the app's query hooks (through `sprint3-queries` for `apiPath`) and the photo
  editor. Every chunk reference is serialised into every render's RSC payload and HTML.
- Not significant: CSP nonce generation (under 0.5 %), i18n (none on this page), sequential calls (the layout and the
  page already shared one API call through React `cache()`). `force-dynamic` is needed: the page is per token and
  per request.

### What changed (apps/web only; no API change)

1. **No app shell on the status page.** `s/[token]/layout.tsx` uses the new `public-document.tsx`: the same CSS and the
   Astryx theme (`PublicTheme`), but none of the staff app's providers (the page uses none of them). Metadata moved to
   `root-meta.ts`, so the public layout doesn't import the app document.
2. **One API call over `node:http`.** `lib/server-get.ts` replaces fetch with a keep-alive `http`/`https` agent: same
   3 s cap, 1 MB body cap, and the same headers (`ssrApiHeaders`: client IP plus secret, nothing copied from the
   browser). Nothing is cached. A failure still means "load in the browser" (H1).
3. **Cached date formatters** (`publicDateFormatter` in `lib/public-status.ts`), keyed by locale, time zone and
   options. Money formatters were already cached.
4. **Lighter client graph:** `TotalsBlock` and `apiPath` moved to their own files (`QuoteParts` and `sprint3-queries`
   re-export them). The approve/decline fields load on tap (`next/dynamic`, `ssr: false`; they are never in the server
   render, and they are preloaded once a pending quote is on screen). The photo grid is `next/dynamic` and still
   server-rendered when there are photos. **The page needs 20 chunks instead of 34** (28 script tags, 1.6 MB raw /
   490 KB gzip; HTML 32.6 → 26.7 KB).
5. **Proxy:** `/s/*` no longer parses cookies (only site paths need the session cookie). The public CSP skips the Sentry
   and report-sampling work it never used and computes its storage `img-src` list once per process. Same policy and a
   fresh nonce per request; the e2e CSP tests pass under the enforced policy.

**Why it is safe:** every render still asks the API, so a revoked or expired link is a dead end on the next load
(tested: `e2e/tests/sprint9-public.spec.ts` flips one token from a page to a 404 between two loads). No data is shared
between tokens: the only process-level state is formatter objects and the HTTP agent. The page, its no-JavaScript
forms, `<html lang>` and the CSP are unchanged (all existing public e2e tests pass).

**A short-lived per-token cache was considered and not added.** In the web it would save only the API call (about a
third of the web's per-page cost here; a few ms). It would also let a revoked link keep working for the TTL and skip
`viewCount`. A page cache is not possible either: the HTML carries a per-request CSP nonce. The API side is where a cache
could pay (Sprint 8's step 2), and it needs a revocation-aware key.

### Not done, for the tech lead

- **gzip for self-hosting.** On `next start`, gzip costs about 1 to 3 ms a page, about 25 % of the page. On Vercel it is
  already off the function. For the Docker or VM stack, compress at nginx and set `compress: false`. That is a
  deployment decision, so it is not in this change.
- **Client bundle:** the biggest remaining chunk (about 490 KB raw) is `@repairos/contracts` with Zod and libphonenumber,
  loaded whole because the package has one entry point. A subpath export (or `sideEffects: false`) for the
  public-status schemas would make it much smaller on phones. That is in `packages/contracts`, outside frontend's
  folders.
- **Rerun the Public burst** with the web on its own CPU, as Vercel runs it (or with 2 or more `next start` processes
  behind the proxy). At about 6 ms a page, one core serves about 160 to 200 pages a second, against the burst's 100.

## Sprint 8 rerun: 2026-12-29 (backend, local processes)

**Verdict: Baseline PASS with every budget met. Checkout p95 is 99 ms (budget 400 ms; Sprint 7: 424 ms), and the
G11 Baseline condition is met. Soak (30 of 60 min) PASS. Peak: 0 errors at 130 req/s served, but p95 is 540 to
780 ms. Spike: only 503s, and recovers within about a minute. Public burst FAIL: the public page p95 is 9 to 20 s, because the box runs out
of CPU and the single web SSR process is where requests wait.** Two changes came out of this run: fewer pool checkouts
per public page, and a notification worker that keeps up above Baseline. Both are described below.

### Setup (and what differs from Run 2)

| | |
|---|---|
| Code | `main` + `integration/sprint8` (PERF-11, PERF-10, PERF-12 harness), production builds (`apps/api/dist`, `apps/worker/dist`, `next build` into `.next-loadtest`) |
| Machine | 4 vCPU, 15 GB, the same class as Run 2. **No Docker daemon on this box**, so the stack ran as plain host processes: 2 APIs (`node apps/api/dist/main.js`, `NODE_ENV=production`, values from `config/api.env`), the worker, `next start`, and a small Node round-robin proxy that plays `config/nginx.conf` (it copies `X-Loadtest-Client-IP` into `X-Forwarded-For` and `X-Real-IP`). k6 v2.4.0 is the binary from the `grafana/k6` image. **No container CPU limits** (Run 2 gave each API 1 CPU and Postgres 2) |
| Database | Local Postgres 16, private database `repairos_lt8`, Redis db 13. **No PgBouncer.** The APIs connect directly with `?pgbouncer=true` (so Prisma behaves as it does behind the pooler: no prepared statements and the same `pg_type` lookups) and `DATABASE_POOL_SIZE=10` (2 × 10 = 20 connections, as in Run 2's fixed config). Worker: pool 10, imports 2 |
| Data | `loadtest/seed.mjs` (100 shops, 10 large with 5,000 customers and 10,000 closed tickets each, 2,000 status tokens), freshly seeded before every run. **Exception:** the Soak's seed failed (its TRUNCATE deadlocked with the freshly started worker), so the Soak ran on the Spike's data plus the Spike's notification backlog: a heavier start than a fresh seed. Since then the worker starts only after the seed |
| Durations | Baseline 15 min, Public burst 5 min, Spike 5 min 20 s, **Soak 30 min (story: 60, shortened)** with a 5,000-row import every 10 min. Extra: Peak 5 min, and the Baseline mix at `RATE=100` for 5 min (the highest rate that passes) |
| Targets | Only localhost. The scripts' defaults are already local (`localhost:54080/54081`); they were overridden to this stack's ports with `LOADTEST_TARGET=http://localhost:3850`, `LOADTEST_WEB=http://localhost:3851` and `LOADTEST_API=http://localhost:3850` for the seed |
| Not available | `pg_stat_statements` is not preloaded on this server, and server-wide config was out of bounds. In its place: `pg_stat_activity` and `pg_locks` sampled every 5 s, CPU per process from `/proc`, proxy-side latency per class, and the APIs' ALERT lines |

Harness change: `seed.mjs` now also accepts `repairos_lt<n>*` databases (`checks.sh` was not changed: run `checks.sql`
with `psql` against such a database).

### Results (ms; budget in brackets; requests = every k6 request of that class)

**Baseline (50 req/s mix, 15 min): PASS, k6 exit 0**

| Class | Requests | req/s | p50 | p95 | p99 | 5xx + timeouts |
|---|---|---|---|---|---|---|
| list (300) | 5,299 | 5.9 | 15 | **22** | 29 | 0 |
| detail = ticket GET (300) | 7,430 | 8.3 | 17 | **24** | 31 | 0 |
| search (300) | 3,223 | 3.6 | 26 | **38** | 49 | 0 |
| dashboard (300) | 1,215 | 1.4 | 44 | **61** | 73 | 0 |
| status change (300) | 5,222 | 5.8 | 36 | **50** | 64 | 0 |
| check-in (400) | 4,736 | 5.3 | 45 | **59** | 71 | 0 |
| checkout (400) | 2,449 | 2.7 | 61 | **99** | 125 | 0 |
| 31-day report (300) | 1,215 | 1.4 | 16 | **25** | 33 | 0 |
| 366-day report (1,000) | 45 | 0.1 | 25 | **39** | 43 | 0 |
| print / write / export | 4,420 / 5,349 / 1,215 | 4.9 / 5.9 / 1.4 | 34 / 36 / 25 | 49 / 59 / 34 | 61 / 73 / 45 | 0 |
| **all** | **41,818** | **46.5** | | | | **0 %** (0 × 503, 0 other 5xx, 0 timeouts) |

0 `CONFLICT` 409s, 0 unexpected 4xx, 0 dropped iterations, 0 ALERT lines, no lock waits in any sample, longest open
transaction 91 ms. A second 15-minute Baseline after the changes below matched within a few ms (checkout p95 94 ms, the
rest 21 to 60 ms, 0 errors).

**Other profiles (p95 per class, ms)**

| Class (budget) | Public burst (100/s public + 50/s mix) | Public burst, after the public-page change | Spike 50→300→50 | Soak 30/s, 30 min | Peak 150, 5 min | Mix at `RATE=100`, 5 min |
|---|---|---|---|---|---|---|
| list (300) | 6,910 | 526 | 9,144 | **25** | 541 | **29** |
| detail (300) | 6,831 | 520 | 9,282 | **28** | 537 | **31** |
| search (300) | 6,881 | 586 | 9,460 | **43** | 591 | **47** |
| dashboard (300) | 6,822 | 768 | 9,750 | **67** | 746 | **77** |
| status change (300) | 6,971 | 617 | 9,324 | **54** | 607 | **59** |
| check-in (400) | 7,037 | 678 | 9,618 | **65** | 691 | **73** |
| checkout (400) | 7,290 | 815 | 9,381 | **104** | 784 | **124** |
| 31-day report (300) | 6,621 | 582 | 9,607 | **32** | 557 | **33** |
| 366-day report (1,000) | 8,674 | **692** | 9,714 | **51** | **634** | **39** |
| public page `/s/[token]` (200) | 8,975 (p50 5,768) | 20,000 (p50 5,591) | | | | |
| p50 / p99, checkout | 2,544 / 9,450 | 332 / 1,045 | 3,865 / 10,190 | 65 / 127 | 276 / 1,005 | 65 / 149 |
| requests / served req/s | 30,032 / 96.9 | 31,937 / 105.1 | 29,584 / 92.5 (peak 138) | 47,712 / 26.5 | 39,115 / 130.4 | 25,759 / 85.9 |
| **5xx + timeouts (< 0.1 %)** | 2.15 % | 2.98 % | 3.21 % | **0 %** | **0 %** | **0 %** |
| of which 503 / other 5xx / timeouts | 252 / 0 / 395 | **0** / 0 / 952 (all public page) | 949 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| dropped iterations (k6 out of VUs) | 11,766 | 11,468 | 2,418 | 0 | 0 | 0 |
| ALERT `db-overloaded` (pool waits → 503) | 668 | **0** | 949 | 0 | 0 | 0 |
| `CONFLICT` 409s (0) | 0 | 0 | 0 | 0 | 0 | 0 |
| k6 exit | 99 | 99 | 99 | **0** | 99 | **0** |

Bold = meets its budget. Every 5xx was a 503 with Retry-After (overload) or a k6 20 s timeout on the public page. There
were no 500s in any run.

- **Spike.** Per 30 s: 32 to 44 req/s at p95 56 to 96 ms before the spike, then 130 to 138 req/s served at p50 3 to 9 s
  (300 offered) with 503s. **Within about a minute of the ramp-down (the second 30 s window after it) the p95 was
  73 ms again.** Run 2 had 47.5 % errors, all 503, and took about 2 minutes to recover.
- **Soak.** p95 per 5 minutes stayed flat (59 to 68 ms for all requests together). API RSS went from 240 to 420 MB in
  the first 15 minutes and then stayed level (418 to 428 MB from minute 15 to 30). The worker held at 220 MB. Three
  5,000-row imports finished in 15.5 s median, 17.8 s max (Run 2: 58.5 s), with `import_failed` 0. Open queues
  (PERF-12): 4,924 opened, 2,759 closed in 30 minutes.
- **Correctness after the Soak** (`checks.sql`): 0 problems for the stock ledger, invoice lines, payments, refunds
  (108), balance due, and gapless invoice and ticket numbers (2,104 invoices). The same after the `RATE=100` run.

### Budget verdicts

| Budget | Verdict |
|---|---|
| Checkout p95 ≤ 400 ms at Baseline | **PASS: 99 ms** (Sprint 7: 424 ms). Also met at `RATE=100` (124 ms, 216 ms with the faster worker below) and in the Soak (104 ms) |
| Every Baseline p95 budget, < 0.1 % errors, 0 `CONFLICT` | **PASS**: every class at 61 ms or less except checkout, 0 errors |
| G11: Baseline passes with ≥ 3× headroom over measured pilot traffic | **The Baseline condition is met** for the first time. Baseline (100 shops, 10× the pilots by the story's sizing) passing gives ≥ 3× headroom as long as measured pilot traffic stays at or below about 15 req/s (46 req/s served ÷ 3). Pilot traffic itself was not measured here (it needs staging or production data). Under Run 2's stricter reading, capacity ≥ 3× Baseline on this box: **not met**. Every budget holds at 86 req/s (1.9×). 130 req/s (2.8×) is served with 0 errors but p95 540 to 780 ms, and the box saturates at about 135 req/s |
| Pool waits | **None up to Peak**: 0 `db-overloaded` alerts in Baseline, Soak, Peak and `RATE=100`, and transactions under 0.5 s. They appear only past CPU saturation (Spike, Public burst before the change), where they answer 503 as designed (PERF-02) |
| Peak 150 | p95 budgets FAIL (540 to 780 ms), errors PASS (0 %). Run 2: 24.6 % errors at 84 req/s served |
| Public burst | **FAIL** (public page p95 9 to 20 s; see below) |
| Spike | FAIL as expected at 300 req/s (3.2 % errors, all 503); recovers within about a minute |
| Soak (30 of 60 min) | **PASS** (0 errors, flat p95, flat memory after 15 min) |
| Notifications within 2 min | **PASS** at Soak rate (steady state p50 7.5 s, max 15 s). **FAILED above about 1.2× Baseline before the worker change** below. With the change, it keeps up at 86 req/s |

### Compared with Sprint 7 (Run 2, pool 10) and PERF-11

| | Run 2, 2 APIs × 10 (Docker, PgBouncer) | Sprint 8 rerun |
|---|---|---|
| Baseline p95 list / detail / search / dashboard / status / check-in / checkout / r31 / r366 | 93 / 137 / 164 / 259 / 284 / 369 / **424** / 118 / 221 | 22 / 24 / 38 / 61 / 50 / 59 / **99** / 25 / 39 |
| Baseline errors / served req/s | 0 % / 48.9 | 0 % / 46.5 |
| Peak 150 (5 min): errors / served req/s / p95 | 24.6 % / about 84 / 4,100 to 6,500 | 0 % / 130 / 537 to 784 |
| Spike: errors / recovery | 47.5 % / about 2 min | 3.2 % / about 1 min |
| Soak | 15 min, 0.45 % errors, p95 climbing to seconds (Run 1 pool config) | 30 min, 0 %, flat |
| Import 5,000 rows | 58.5 s | 15.5 s (PERF-10 runner in the worker) |

PERF-11 predicted fewer round trips on status change, check-in and checkout: 37→17, 48→25 and 63→29 per request. The
classes it targeted improved the most: checkout p95 424 → 99 ms, check-in 369 → 59 ms, status change 284 → 50 ms.
**Caveat:** this run had no container CPU caps and no PgBouncer hop, so part of the gain over Run 2 is the setup, not
the code. The PERF-11 statement counts are pinned by `perf-round-trips.test.ts` (it passes). A Docker rerun on
`integration/sprint8` would separate the two effects.

### Public burst: cause, evidence and what changed

**Cause: CPU saturation of the shared 4-vCPU box, with the web SSR process as the queue.** The offered load is
150 req/s (100 SSR pages + 50 mix), and every public page costs a web render plus an API call.

- Box CPU stayed at 371 to 383 of 400 % for the whole run (APIs 70 % each, web 55 to 65 %, Postgres about 115 %,
  worker 30 %, plus k6).
- Proxy-side latency per 30 s: **the API answered `/api/public/s/:token` in p50 210 to 390 ms (p95 380 to 800 ms),
  while the web page took p50 5.2 to 6.6 s**. The web made one API call per page (React `cache()` works: API public
  calls ≈ pages), so about 5 s of each page is spent queued inside `next start`.
- Served pages levelled at about 60 a second with 400 k6 VUs busy (Little's law: 400 / 6 s ≈ 65), hence the dropped
  iterations and the 20 s timeouts.
- No lock waits: at most 1 ungranted lock in 1 or 2 samples. The longest transaction was 0.9 s.

**What made it worse, now fixed (`apps/api/src/notifications/public.service.ts`).** The page's link and ticket checks
were two standalone scoped reads, each its own BEGIN / set_config / query / COMMIT with its own pool checkout, ahead of
the page transaction: 3 checkouts per page. Under the burst this emptied the 2 × 10 pool: **668 `db-overloaded` alerts
and 252 503s on the staff mix, whose p95 rose to about 7 s.** The checks now run inside the page's transaction
(through `PrismaService.forShop`, so standalone reads are counted). An invalid link is counted after the transaction,
so Redis is never called while a connection is held. Decision and unsubscribe use one transaction for the same two
reads.

| `GET /api/public/s/:token` (perf-round-trips.test.ts) | Before | After |
|---|---|---|
| statements / round trips / transactions | 16 / 25 / 3 | 16 / **19** / **1** |
| revoked link (404): transactions | 2 | **1** (nothing written) |

Rerun of the same burst: **0 `db-overloaded`, 0 503s, staff-mix p95 7 s → 0.5 to 0.8 s**. The public page itself is
unchanged (p50 5.6 s), because the web process is still the queue. More k6 requests hit the 20 s timeout this time
(952 against 395), all on the public page.

**Proposed next steps (not done here; outside backend's folders or too large):**

1. Measure the burst with the web on its own CPU (in production it runs on Vercel Functions, which scale out, not on
   the API box), or with several `next start` processes behind the proxy. On this box the web costs about 10 ms CPU a
   page, so one dedicated core should serve about 100 pages a second.
2. API side, if still needed: build the page in one statement, as PERF-11 did for the ticket detail. It is 16 statements
   now (shop context 4, ticket, status, device, customer, notes, photos, logo, revision). Or cache the page per token
   for a few seconds, with `viewCount` kept in Redis.

### Notification worker: capped at 800 outbox rows a minute (fixed)

**Evidence.** The scheduler tick ran every 15 s and consumed at most 200 outbox rows: exactly 200 rows per
`processedAt` timestamp, four per minute, **800 rows a minute in every minute of the `RATE=100` run**. The mix writes
about 0.24 outbox rows per request: Baseline ≈ 680 rows a minute (85 % of the cap, which is why Run 2's lag was already
75 to 107 s), Peak ≈ 1,900. Above about 1.2× Baseline the lag grows without bound. At `RATE=100` it reached 195 to
207 s, with 4,357 rows still pending at the end. The Spike's backlog of about 5,000 rows took the following Soak 7
minutes to drain (max lag 306 s).

**Fix (`apps/worker/src/notification-jobs.ts`, no API change).** When a pass consumes a full batch of 200, the tick
runs the next pass at once, within 12 s (under the 15 s interval, so ticks don't pile up). It stops early when a pass
had an error, so a failing row waits for the next tick instead of being retried in a tight loop. Due-message
advancement is unchanged. Unit tests are in `notification-jobs.test.ts`. Same `RATE=100` run after the fix:
**1,400 to 1,600 rows processed a minute**, lag falling from 100 s (the seed's backlog) to 35 s, 0 rows pending beyond
the last minute. Cost: the worker uses 52 % of a core instead of 25 % while it catches up, and the mix p95 rose a
little (checkout 124 → 216 ms, still in budget). The API's inline transport (`JobsService.runNotifyTick`, used without
BullMQ) still takes one batch per tick: worth the same change if production uses it.

### Other observations

- **PERF-09 is still open:** `report-export-audit-failed` 11 times in the Public burst and 21 in the Spike (the CSV went
  out, the audit row didn't). This happens only under overload.
  **Resolved (Sprint 9):** the "Total" row is now sent only after `report.exported` commits; if that write fails, the
  file ends with the truncation marker (the web saves nothing) and the export is not counted, so a complete file
  always has both audit rows (`apps/api/test/perf-run2-fixes.test.ts` "PERF-09").
- The seed's TRUNCATE can deadlock with a worker that is already running. Start the worker after the seed (the Docker
  stack starts `lt-worker` with the APIs, so this can happen there too).

Logs of this run: k6 summaries and per-request CSVs, the proxy timings, `pg_stat_activity` samples and CPU samples were
kept outside the repo, on the machine that ran it.

## PERF-11 changes: fewer round trips on check-in, status change and checkout (backend, Sprint 8)

Measured per request in the API's integration tests (`apps/api/test/perf-round-trips.test.ts`, real Postgres, app role
+ RLS, PrismaService counters; one request at a time on an idle process), **not** with the load test. The same file now
fails if any of these grow again. "Statements" excludes BEGIN/COMMIT/`set_config`; "round trips" counts every
statement sent; "tx" is pool checkouts for transactions. Before = Sprint 7 main (8599fc7), after = this change.

| Request | Statements before → after | Round trips before → after | Transactions before → after |
|---|---|---|---|
| `POST /api/tickets/:id/status` (to In repair) | 29 → **11** | 37 → **17** | 3 → **2** |
| `POST /api/tickets/:id/status` (Collected: closes the ticket) | 38 → **17** | 46 → **23** | 3 → **2** |
| `POST /api/tickets` (new customer + device) | 36 → **15** | 44 → **21** | 3 → **2** |
| `POST /api/tickets` (returning customer, Idempotency-Key: the load-test shape) | 40 → **19** | 48 → **25** | 3 → **2** |
| `POST /api/sales/checkout` (one ticket, cash) | 55 → **23** | 63 → **29** | 3 → **2** |
| `GET /api/tickets/:id` (side effect of the shared detail) | 20 → **4** | 25 → **9** | 2 → 2 |

`pg_type` lookups (Prisma re-reads type metadata for every statement with an unknown type OID when `pgbouncer=true`),
counted in the Postgres statement log with `?pgbouncer=true` on the app URL: the ticket detail did 2 per call (its
warranty read was `SELECT l.*` over `invoice_lines`, which returns two enum columns), so status change and check-in had
2 each and `GET /api/tickets/:id` 2; now 0. Checkout still has 1: Prisma binds a null `chargeMode` on the invoice-line
insert as an untyped parameter of an enum column (same for ticket-line inserts on "add line"). Removing that one needs a
hand-written insert of the money rows, which was not worth the risk here.

What changed (all invariants kept: RLS through the scoped client, immutable money rows, StockMovement-only stock, the
idempotency keys, the PERF-07 number as the check-in's last statement, audit rows):

- **The read-only guard's billing read joined the auth batch** (`sessionWithMemberships(..., { withBilling })`, only on
  routes the guard checks): it no longer opens a transaction of its own. The shop context is set to the session's
  active shop only when the user is an ACTIVE member there (isolation test in `isolation-perf01.test.ts`); otherwise
  the guard reads as before.
- **Ticket detail in one statement** (`apps/api/src/repair/detail-bundle.ts`, was 17): ticket, lines and latest quote
  revision as `row_to_json` (turned back into Prisma rows by `fromJsonRow` in `@repairos/db`), plus the customer,
  phones, device and its stats, statuses, user names, signatures, deposits, invoice, credit notes, warranty lines and
  on-hand. Every response of a ticket write uses it.
- **Invoice detail in one statement** (`apps/api/src/sales/invoice-bundle.ts`, was about 23), and **the cart reads in
  one** (`cart-bundle.ts`, was 9 to 13: tickets, lines, statuses, deposits, approved revisions, accessories, devices,
  technicians, products, services, stock, the inventory setting, the customer).
- **Lock and read in one statement** where a row was locked and then re-read: the ticket (`lockTicketRow`), the statuses
  a status change takes (`lockStatusRows`), the INITIAL status at check-in (`lockInitialStatus`) and the register
  session (`requireOpenSession`). Under READ COMMITTED a row lock that waited returns the row as committed by the
  previous holder, so the values are the ones the separate read saw.
- **No repeated lookups:** check-in uses the intake-signature mode loadShopInfo already read, writes the quote total on
  the insert when there are no lines (no aggregate + update), and the customer counters skip re-locking a customer the
  transaction already holds.
- `perf11-equivalence.test.ts` compares the new ticket and invoice details with the Sprint 7 implementation
  (`perf11-reference.ts`) for all four roles across sold, refunded, collected, warranty, collection-only and voided
  states: same DTOs, same JSON key order.

Not measured here: the effect on Baseline p95 (checkout was 424 ms against 400 ms). The next DevOps run should show it.

### PERF-11 under contention: the bundles were JIT-compiled (Sprint 8 gate fix)

**Symptom.** The full parallel `pnpm test` run failed on Sprint 8 with 33, then 59 API failures (503 "RepairOS is busy",
"Transaction already closed ... timeout 5000 ms, however 7143 ms passed", 30 s test timeouts), while Sprint 7 passed the
same run and Sprint 8's API tests passed on their own. The API suite took 3,058 s in the failing run against 609 s on
Sprint 7 (`tickets.test.ts` 25 s → 293 s, `notifications.test.ts` 18 s → 252 s, `sales-checkout.test.ts` 11 s →
210 s), and stayed slow after the e2e job had finished, so it was not CPU pressure from the other jobs.

**Cause.** Not a lock: Postgres JIT. Vitest orders files by its cached durations, and in those runs
`reports-performance.test.ts` ran first: it seeds one shop with 20,000 invoices whose 40,000 lines all point at one
ticket. With those statistics the planner estimates ~10,000 invoice lines per ticket, and the ticket detail bundle's
estimated cost became ~807,000 (most of it a refunds subquery written as `ticketId = … OR invoiceId IN (…)`: a
sequential scan of every refund with a subquery per row). That is over `jit_above_cost` (100,000) and the optimize /
inline thresholds (500,000), so every ticket detail, i.e. every ticket write's response, JIT-compiled ~460 functions:
**3.4 s of CPU for a statement that executes in 2 ms** (auto_explain: `JIT: Functions: 459 ... Optimization 1967 ms,
Emission 1490 ms, Total 3552 ms`). The transaction kept its row locks meanwhile, so concurrent writers queued behind
it, the pool ran dry and the 5 s transaction budget expired. Sprint 7's per-table reads were each far below the
threshold. Reproduced without any other load: `reports-performance` then `tickets` alone took 467 s (4 failures).

**Fix (no round trips added, all PERF-11 statement counts unchanged):**

- The tenant context statement (`packages/db/src/tenant.ts`) also does `set_config('jit', 'off', true)`: every
  tenant transaction (API and worker) runs without JIT. SET LOCAL, so nothing stays on the pooled connection.
  `reportTx` restores the deployment's own value (`reset_val`) in its existing `statement_timeout` statement, so the
  reports behave as before (366-day p95 unchanged within noise: items 290 → 310 ms, sales 117 → 141 ms; targets 1,000 ms).
- The detail bundle's refunds are a UNION of two index lookups (`shopId+ticketId`, `shopId+invoiceId`) instead of the
  OR: estimated cost 807,000 → 88,000, and no scan of the shop's refunds. The cart bundle's products and stock levels
  likewise (`IN (unnest(ids) UNION ticket line products)` instead of an OR that scanned every product of the shop).
- Hand-run on the seeded database, the same detail statement: 3,459 ms with JIT → 2.3 ms with `jit = off` (2.9 ms
  with JIT on but the UNION rewrite alone).
- `apps/api/test/perf11-contention.test.ts` guards it: jit is off inside a tenant transaction (and not after it),
  reports keep `reset_val`, and with every JIT threshold at 0 a tenant statement's EXPLAIN shows no JIT section.

After: `reports-performance` then `tickets` takes 14 s (was 467 s); the full parallel run passes (see the hand-off).

**PERF-12 (harness):** checkout now collects the ticket it sells, and the technician journey ends with "collect and
close" (up to 3 front desk check-ins of its shop go Ready for pickup → Collected; 2 requests each, about 1.6 a journey
on average, so its request estimate is 9.2). New counters `tickets_opened` / `tickets_closed`. Smoke-tested only: 90 s at
5 req/s against one local API on a private database (3 shops), 432 of 432 checks passed, 0 server errors, no unexpected
4xx; both close paths worked (16 tickets collected at checkout, 4 by the technician step). A 90 s run is too short to
show the queues level off (52 opened, 20 closed: each VU's queue only drains when that VU later runs a technician journey
for the same shop); a Soak will.

## Run 2: 2026-12-26, after PERF-01/PERF-02 (DevOps, local Docker)

**Verdict: Baseline FAIL on the Run 1 configuration, PASS on all but one budget after a pool-size fix; Peak, Public
burst, Spike and Soak FAIL.** PERF-01 removed the per-query connection churn. With the Run 1 pool settings (Prisma
`connection_limit=30` per API, 60 in total, over PgBouncer's 40), the stack still collapsed under Baseline after 6 to
11 minutes. With `connection_limit=10` (20 in total), a fresh 15-minute Baseline ran with **0 errors, no pool waits,
and every p95 in budget except checkout (424 ms against 400 ms)**. That is now the default of the load-test stack.
Peak still fails, because a 4-vCPU box runs out of CPU at about **85 served req/s**. The launch gate G11 (Baseline passes
with ≥ 3× headroom) is **not met yet**: checkout misses by 24 ms, and this box has about 1.7× headroom over Baseline.

### Setup

| | |
|---|---|
| Code | `integration/sprint7` at 59df3ac (PERF-01 request-scoped transactions, session fast path, dashboard 20 statements, PERF-02 503), production builds |
| Machine | Same as Run 1: 4 vCPU, 15 GB, one box for k6, APIs, worker, web, nginx, PgBouncer and Postgres. Same container limits |
| Data | Same seed as Run 1 (100 shops, 10 large with 5,000 customers and 10,000 closed tickets each, 2,000 status tokens); private database `repairos_s7lt`, Redis db 2. Seeding took 99 to 237 s. **Reseeded before every run** except Baseline 2 (see "Data growth") |
| Durations | **Full length** this time: Baseline and Peak 15 min, Public burst 5 min, Spike about 5 min, Soak **15 min** (story: 60) with the 5,000-row import every 10 min. Experiments: 15-min Baselines, 5-min Peaks |
| Pooling | Run 1 config: PgBouncer transaction mode, `default_pool_size` 40, Prisma `pgbouncer=true&connection_limit=30` per API. Experiments below change only the pool size and the number of API processes |
| Observability | New in the harness: 503 / other 5xx / timeouts counted separately, PrismaService counters via the inspector (`counters.sh`), `pg_stat_statements`, PgBouncer `SHOW POOLS` and `pg_stat_activity` every 5 s, k6 per-request CSV, `cpu-profile.sh`, `checks.sh` |

### Results on the Run 1 configuration (p95 ms; target in brackets)

| Endpoint class | Baseline 1 | Baseline 2 (grown data) | Peak 150 | Public burst | Spike 50→300→50 | Soak 30 (15 min) |
|---|---|---|---|---|---|---|
| list (300) | 1,252 | 5,012 | 20,001 | 4,851 | 5,020 | 3,387 |
| detail (300) | 1,433 | 5,419 | 20,001 | 5,071 | 5,107 | 3,651 |
| search (300) | 1,533 | 5,573 | 20,002 | 5,184 | 5,192 | 3,711 |
| dashboard (300) | 1,962 | 6,573 | 20,002 | 5,727 | 5,807 | 4,887 |
| status change (300) | 2,526 | 8,877 | 20,001 | 7,862 | 7,556 | 6,205 |
| check-in (400) | 3,070 | 9,681 | 20,001 | 8,490 | 7,820 | 6,816 |
| checkout (400) | 2,736 | 8,482 | 7,968 | 7,502 | 6,337 | 7,639 |
| 31-day report (300) | 1,283 | 5,307 | 20,001 | 5,142 | 5,790 | 3,710 |
| 366-day report (1,000) | **902** | 5,513 | 20,003 | 5,244 | 6,018 | 4,335 |
| public page `/s/[token]` (200) | | | | 20,001 (timeouts) | | |
| **5xx + timeouts (< 0.1 %)** | **0 %** | 6.1 % | 71.9 % | 30.0 % | 47.5 % | 0.45 % |
| of which 503 / other 5xx / timeouts | 0 / 0 / 0 | 2,332 / 29 / 0 | 45,998 / 2,296 / 6,136 | 3,686 / 340 / 2,736 | 15,735 / 0 / 0 | 53 / 63 / 0 |
| achieved req/s | 48.6 | 41.5 | 79.8 | 68.7 | 99.7 | 27.6 |
| `CONFLICT` 409s (0) | 0 | 0 | 0 | 0 | 0 | 0 |
| k6 exit | 99 | 99 | 99 | 99 | 99 | 99 |

Bold = meets its target. The medians tell the real story: in Baseline 1, list was 26 ms, check-in 116 ms and dashboard
78 ms. Minutes before the collapse met nearly every budget (Baseline 2 minute 3: list 74, detail 110, dashboard 194,
check-in 329, checkout 488). The p95s come from the collapse.

**How it fails (all runs on this configuration):** the stack is healthy, then tips into a stall it doesn't leave while
load lasts. Baseline 1 stalled from minute 11 to 13 and recovered. Baseline 2 stalled from minute 8 to the end. In
Soak, p95 crept up from 112 ms (minute 2) to 1.1 s (minute 9) and 8.4 s (minute 13). During a stall:

- PgBouncer `SHOW POOLS`: all 40 server connections active, about 20 clients waiting (`cl_waiting` max 21).
- `pg_stat_activity`: 37 to 40 sessions `idle in transaction (ClientRead)`, transactions 0.5 to 3.6 s old, with fast
  statements and 17 ms or more between them. Postgres is waiting on the API, not the other way round.
- CPU drops (APIs about 35 %, Postgres about 50 % of a core), and CFS throttling of the APIs doesn't rise. Nothing is
  CPU-bound.
- Row-lock waits over 500 ms (logged): `shop_ticket_settings` (the per-shop ticket number, `nextTicketNumber`) and
  `products` (stock). The mean of the `nextNumber` UPDATE went from 2.7 ms (Baseline 1) to 20 ms (Baseline 2). That is
  lock wait behind other check-ins of the same shop, whose transactions stay open longer during the stall.
- Postgres statement time (`pg_stat_statements`): 227 s in Baseline 1 and 635 s in Baseline 2 over 900 s, for the
  same request rate.

**What is ruled out:**

- **A request needing a second connection while it holds a transaction.** With `connection_limit=1` per API, the whole
  mix ran at about 5 req/s with medians of 20 to 140 ms and nothing near the 2 s `maxWait`.
- **API process CPU.** At 30 req/s the main thread was 80 % idle (`cpu-profile.sh`; `@prisma/client` was the biggest
  busy share). With 4 API processes (pool 15 each, still 60 in total), Baseline collapsed at minute 7 anyway: 3.5 %
  errors, APIs at 25 % CPU each.
- **CPU throttling**: about 7 throttled periods a minute per API in steady state, and none extra during stalls.
- **PERF-01 regressions**: `standaloneOps` stayed at 0 in every run except 3 in Soak (from the import worker).

### The configuration fix: fewer pooled connections

| Config (Baseline 50, 15 min, fresh seed) | Errors | 503 / other 5xx | Pool waits (`BEGIN` > 200 ms) | p95 list / detail / search / dashboard / status / check-in / checkout / r31 / r366 | Postgres statement time |
|---|---|---|---|---|---|
| 2 APIs × `connection_limit=30` (Run 1 config) | 0 % (B1) / 6.1 % (B2) | 0 / 0 and 2,332 / 29 | 2,895 / 24,650 | see above | 227 / 635 s |
| 4 APIs × 15 | 3.5 % | 1,385 / 6 | 21,833 | 4,483 / 4,754 / 4,876 / 5,697 / 7,757 / 8,277 / 8,714 / 4,636 / 5,073 | 665 s |
| **2 APIs × 10** | **0 %** | **0 / 0** | **0** | **93 / 137 / 164 / 259 / 284 / 369** / 424 / **118 / 221** | **140 s** |

With 20 connections over PgBouncer's 40, PgBouncer never queued (`cl_waiting` 0 for 15 minutes, at most 16 sessions
in a transaction). Every minute had a p95 under 800 ms, with 0 dropped iterations, 48.9 req/s achieved, and only 2
slow-query alerts. Excess requests now wait in Prisma's own queue, where they hold no transaction and no row lock.
Fewer concurrent transactions also made each one shorter: the ticket-list statement's mean went from 10 ms to 1.4 ms.
Postgres did a fifth of the work for the same requests. This matches `packages/db/PERF.md` (a bigger pool made p95
worse on this box). Prisma's own default on 4 vCPUs would have been 9; the explicit 30 in `loadtest/config/api.env`
was the misconfiguration.

Peak on the fixed config (5 min):

| Config (Peak 150, 5 min, fresh seed) | Errors | 503 / other 5xx / timeouts | Served req/s | p95 (ms) | CPU (% of a core) |
|---|---|---|---|---|---|
| 2 APIs × 30 (15 min, above) | 71.9 % | 45,998 / 2,296 / 6,136 | about 22 | 20,000 (timeouts) | APIs 26, Postgres 33 |
| 2 APIs × 10 | 24.6 % | 9,047 / **0 / 0** | **about 84** | 4,100 to 6,500 | APIs **80** (max 96), Postgres 108 |
| 4 APIs × 5 | 22.7 % | 8,336 / 0 / 0 | about 87 | 4,100 to 6,300 | APIs 4 × 49, Postgres 102 |

Overload is now clean: only 503s with `Retry-After`, no 500s, no timeouts, and no PgBouncer queue. **What limits
throughput now is CPU per request on a box that shares 4 vCPUs between everything:** about 23 ms of API CPU and 12 ms
of Postgres CPU per served request. That saturates at about 85 req/s here, and doubling the API processes added only 3
req/s because the box was full. Peak (150 req/s) needs about twice this CPU (separate machines for the database and
the APIs, as in production) or a lower cost per request (below).

### Before → after (Baseline, 50 req/s)

| | Run 1 (fresh stack) | Run 2, Run 1 config | Run 2, pool 10 |
|---|---|---|---|
| 5xx + timeouts | 1.3 % | 0 % (B1), 6.1 % (B2) | **0 %** |
| 500s on pool exhaustion | 4,021 "Unable to start a transaction" (15 min, recorded run) | 29 (B2); the rest answer **503** | 0 |
| p95 list / dashboard / check-in | 6,820 / 7,660 / 9,970 | 1,252 / 1,962 / 3,070 (B1) | **93 / 259 / 369** |
| achieved req/s | 33 | 48.6 | 48.9 |
| PgBouncer | 40 active, 19 waiting | 40 active, up to 21 waiting during stalls | at most 16 in a transaction, 0 waiting |
| `ALERT slow-query sql=BEGIN` | 7,557 (15 min) | 2,895 (B1), 24,650 (B2) | **0** |
| round trips / statements / transactions per request | dashboard 113 statement phases, detail 93 (one transaction per query) | **27.9 / 18.7 / 2.49** (mix average), `standaloneOps` 0 | same |
| CPU (% of a core) | APIs 12–29, Postgres 8–18 | APIs 52, Postgres 67 (B1) | APIs 56, Postgres 75 |
| Peak 150: errors / served req/s | 71.9 % / about 12 | 71.9 % / about 22 | 24.6 % / about 84 (5 min) |

### Other scenarios

- **Public burst: FAIL.** 30.0 % errors (Run 1: 34.4 %), the public page timing out (p95 20 s), 68.7 req/s achieved
  (Run 1: 46). It ran on the Run 1 pool configuration; it was not rerun on pool 10 for lack of time. The public page
  goes web SSR → API → the same database pool, so it shares the collapse.
- **Spike: FAIL as expected** at 300 req/s: 47.5 % errors, **all 503** (0 other 5xx, 0 timeouts). It recovered within
  about 2 minutes after the spike (minute 5 median 137 ms).
- **Soak (15 of 60 min, 30 req/s, with imports): FAIL.** 0.45 % errors (53 × 503, 63 × 500), with the slow climb
  described above. The second import started at minute 10 and its chunk transaction (500 rows, thousands of sequential
  statements) stayed open for up to 95 s. That was not the trigger (latency was already climbing), but it made the
  stall worse. Soak was not rerun on pool 10; it is the first run to repeat, at full length (60 min, API memory).
- **Import (new journey `customerImport`, profiles `soak` and `import`): PASS on a healthy stack.** 5,000 rows in
  58.5 s (preview p95 1.2 s, commit 202, the batch `COMPLETED` with 5,000 created and 0 errors) while 30 req/s ran,
  with no effect on the mix. `import_failed` 0. Under the Soak stall, the second batch reached 4,500 of 5,000 rows by
  the end of the run.
- **Limits** was not rerun (it passed in Run 1; nothing in the rate limits changed).

### Post-run correctness (`loadtest/checks.sh`, now automated)

After Baseline 1 and after the pool-10 Baseline: **0 problems** for the stock ledger (SL2), invoice lines against
totals, SALE payments against `paidMinor`, refunds against refunded/credited and REFUND payments, balance due, and
gapless invoice numbers (1,318 to 1,393 invoices, 60 to 66 refunds). No duplicate check-ins for a repeated
Idempotency-Key, and no `CONFLICT` 409s in any run. **Notification lag** (outbox `createdAt` → `processedAt`): p95
75 to 89 s and max 93 to 107 s, 0 pending over 2 minutes, 0 with errors. That is within the story's 2 minutes, but
close: the worker drains it in batches.

### Findings (for the tech lead and backend; not changed here: `apps/api` and `packages/db` are outside DevOps)

**PERF-06 (S1, config, fixed in the load-test stack; needs a production decision): pool oversubscription collapses the
stack.** Evidence above: Prisma `connection_limit` 30 per API (60 over 40 PgBouncer server connections) causes a
metastable stall at 30 to 50 req/s. 10 per API passes Baseline. *Action:* in staging and production, set
`connection_limit` explicitly so that (number of API + worker instances) × `connection_limit` ≤ the pooler's server
pool, with about 10 per 1-vCPU process. On Vercel functions each instance has its own pool, so 1 to 3 per instance
there. Documented in `.env.example`. The production value needs the tech lead's go-ahead; nothing was changed outside
the local stack.

**PERF-07 (S2): ticket number lock held to the end of check-in.** `nextTicketNumber` (`packages/db/src/tickets.ts`)
updates `shop_ticket_settings` about two thirds of the way through the check-in transaction, and the row stays locked
until COMMIT. Under any slowdown, a shop's check-ins queue on it: mean 2.7 → 20 ms, and logged lock waits of 0.5 to
1.4 s, always on `shop_ticket_settings` or `products`. *Suggestion:* take the number as late as possible (just before
the ticket insert, with everything that can fail checked first), or use a per-shop sequence if gaps are acceptable for
tickets (invoices must stay gapless).

**PERF-08 (S2): a transaction that expires mid-flight still answers 500.** At Peak, 414 requests failed with
Prisma "Transaction already closed / expired" (P2028 other than "unable to start"). `api-error.filter.ts` keeps these
500 on purpose. Under overload they are the same condition as the 503s. *Suggestion:* map P2028 "expired" to 503 when
the transaction took longer than its timeout, or at least tag it `db-overloaded`.
**Resolved (Sprint 8, confirmed in Sprint 9):** `api-error.filter.ts` maps every P2028 other than "unable to start"
(and "Transaction already closed / expired / not found") to 503 SERVICE_UNAVAILABLE with Retry-After, logged as
`ALERT db-overloaded kind=tx-expired`; unit cases in `apps/api/test/perf-run2-fixes.test.ts` "PERF-08".

**PERF-09 (S2): export audit row lost under load.** `ReportsService.audit` writes `report.exported` in its own
transaction after the CSV has streamed. At Peak, 1,624 of those writes failed ("Unable to start a transaction"), so
the file went out without an audit row. *Suggestion:* write the audit row before streaming (with the row count updated
after), or retry it outside the request.
**Resolved (Sprint 9):** `report.export_started` is committed before any byte (Sprint 8; if it fails: 503, no file),
and the "Total" row that completes the file is sent only after `report.exported` (row count; audit rows are
append-only, so a second row) commits; otherwise the file ends with the truncation marker. Tests:
`apps/api/test/perf-run2-fixes.test.ts` "PERF-09" (incl. the audit INSERT failing in the database: 503, no CSV).

**PERF-10 (S3): imports share the API process and run 500-row chunks as one long transaction.** One chunk stayed open
for 95 s under load. *Suggestion:* run the import consumer in the worker (or a separate process) with its own small
pool, and keep chunk transactions short (100 rows, or batched inserts).
**Resolved (Sprint 8):** the runner moved to `packages/db/src/imports/runner.ts`. With `QUEUE_TRANSPORT=bullmq` (this
harness: `lt-worker`) apps/worker consumes the `import` queue on its own pool (`IMPORT_DATABASE_POOL_SIZE`, default
2); the API runs it only with `IMPORT_CONSUMER=api`. Chunks are 100 rows (`IMPORT_COMMIT_CHUNK_ROWS`) and each one
marks its rows applied in one statement instead of one per row, with one customer-ID check per chunk and no duplicate
device lookup for customers the chunk created. Local measurement (2,000 customers with phone, email, consent and a
device, no other load, one chunk per delivery): the old runner took 4.0 s per 500-row chunk (max 4.3 s); the new one
takes 2.8 s per 500 rows (about 2,000 statements), and **0.56 s per 100-row chunk (max 0.70 s, about 420 statements)**,
with the same total time (11.3 s against 16.0 s before). Not re-run under the Peak profile yet: the next load-test run
should confirm the longest import transaction (expect about a fifth of before) and the API p95 during `import`.

**PERF-11 (S3): cost per request.** About 28 round trips, 19 statements and 2.5 transactions per request (mix
average), and about 23 ms API CPU plus 12 ms Postgres CPU per request at Peak. Within the main-thread profile,
`@prisma/client` is the biggest share. 16,880 Prisma `pg_type` lookups ran in 26,000 Soak requests (about 0.65 a
request, inside transactions: with `pgbouncer=true` Prisma doesn't cache them). The fastest remaining capacity win is
fewer round trips on check-in, status change and checkout (the slowest classes) and batching their reads.

**PERF-12 (S3, harness): the mix only opens tickets.** Journeys check tickets in but rarely close them, so open queues
grew from 20 to 110–145 per shop within 30 minutes. Each later run is heavier, which is why every run here starts from
a fresh seed. A "collect and close" step in the technician or checkout journey would make long runs (Soak) realistic.

**Resolved since Run 1:** PERF-01 (no standalone scoped calls; 2.5 transactions per request instead of one per
query), PERF-02 (pool exhaustion answers 503 with `Retry-After`; 45,998 of the Peak errors were 503 and the 500s
nearly vanished), PERF-03 (dashboard p95 259 ms at 50 req/s on pool 10; checkout still 424 ms).

### Harness changes in this run

- Private database and Redis db (`LT_DB`, `LT_REDIS_DB`), pool knobs (`LT_PRISMA_POOL`, default now **10**;
  `LT_PRISMA_EXTRA`), optional `lt-api3`/`lt-api4` (`--profile loadtest-4api`, `config/nginx-4api.conf`), and
  `pg_stat_statements` preloaded.
- `APP_URL` is `https://lt-web:3000`: Sprint 7's SEC-16 refuses an http APP_URL in production. The seed signs in after
  sign-up (SEC-06: sign-up no longer signs in).
- The k6 UK phone generator uses `+447400…`: half of the old `+447911…` numbers are invalid in the current
  libphonenumber metadata (about 3 % of check-ins got 400s).
- New metrics `http_503`, `http_5xx_other`, `transport_errors`; the `customerImport` journey (`import_failed`,
  `import_preview_ms`, `import_complete_s`) in `soak` and the new `import` profile; `run.sh` forwards `IMPORT_EVERY`,
  `IMPORT_ROWS`, `WARMUP` and `COOLDOWN`.
- `checks.sh` (post-run correctness), `counters.sh` (PrismaService counters through the inspector, no API change), and
  `cpu-profile.sh`.

### Caveats

- Baseline 1 overlapped about 2 minutes of security scans (gitleaks containers, 14:35–14:37) on the same box. Its stall
  (14:42–14:44) came after them and matches the clean Baseline 2, so the conclusion stands, but its p95s are not a
  clean measurement.
- Soak ran 15 of 60 minutes, and Peak on the fixed config ran 5 of 15. Public burst, Spike and Soak were not rerun on
  pool 10.
- Still not done: the staging smoke (cold starts, Neon latency; needs the tech lead) and a full 60-minute Soak for API
  memory.

### Next run

1. Public burst, Spike and a 60-minute Soak on pool 10. Then Peak on a split setup (database on its own 2 to 4 vCPUs),
   to measure headroom without k6 and the APIs competing with Postgres.
2. After PERF-07 and fewer round trips on checkout: Baseline must show checkout under 400 ms for G11.

## Run 1: 2026-12-26 (DevOps, local Docker)

**Verdict: FAIL. Baseline does not pass, so the launch gate "Baseline passes with ≥ 3× headroom" (G11) is not
met.** The highest rate that met most budgets on this machine was **about 10 req/s**. The main cause is in the API's
data access pattern (PERF-01 below), not the machine size: under load, CPU stayed low everywhere while requests
queued for database connections.

### Setup

| | |
|---|---|
| Code | `feat/s7-devops` on `integration/sprint7` (7c58926), production builds (`pnpm build`) |
| Machine | 4 vCPU, 15 GB RAM, Ubuntu 24.04, Docker 29.10. **Everything on one box:** k6, two APIs, worker, web, nginx, PgBouncer, Postgres |
| Limits | Postgres 2 CPU / 4 GB; each API 1 CPU / 768 MB; web 1 CPU; PgBouncer 0.5 CPU |
| Pooling | PgBouncer transaction mode, `default_pool_size` 40; Prisma `pgbouncer=true&connection_limit=30` per API |
| Data | 100 shops (60 % US, 30 % UK, 10 % PK); 10 large shops with 5,000 customers and 10,000 closed tickets each; 20 open tickets and 20 status tokens per shop (2,000 tokens); about 105,000 tickets in total after the runs. Seeding took 190 s |
| Durations | **Shortened** (story: 15 min Baseline and Peak, 5 min Public burst): Baseline 3 min, Peak 2 min, Public burst 2 min, plus 90 s runs at 20 and 10 req/s |

### Numbers (p95, ms; target in brackets)

| Endpoint class | 10 req/s | 20 req/s | Baseline 50 (fresh stack) | Baseline 50 (recorded) | Peak 150 | Public burst |
|---|---|---|---|---|---|---|
| list (300) | **183** | 589 | 6,820 | 12,670 | 9,970 | 10,160 |
| detail (300) | **279** | 925 | 6,830 | 13,880 | 10,840 | 10,360 |
| search (300) | **278** | 671 | 7,000 | 13,560 | 10,910 | 12,010 |
| dashboard (300) | 320 | 1,410 | 7,660 | 15,380 | 13,590 | 14,650 |
| status change (300) | 374 | 1,610 | 9,620 | 17,890 | 14,630 | 11,630 |
| check-in (400) | 567 | 1,700 | 9,970 | 18,160 | 14,830 | 13,550 |
| checkout (400) | 767 | 2,250 | 9,870 | 14,520 | 10,930 | 8,840 |
| 31-day report (300) | **151** | 555 | 6,820 | 12,340 | 11,360 | 11,320 |
| 366-day report (1,000) | n/a | n/a | 5,820 | 10,680 | 10,240 | 6,800 |
| public page `/s/[token]` (200) | | | | | | 20,000 (timeouts) |
| **5xx + timeouts (< 0.1 %)** | **0 %** | **0 %** | 1.3 % | 45.8 % | 71.9 % | 34.4 % |
| achieved req/s | 8.5 | 15.1 | 33 | 13.9 | 41.9 | 46 |
| `CONFLICT` 409s (0) | 0 | 0 | 0 | 0 | 0 | 0 |

Bold = meets its target. "Fresh stack" was the first 50 req/s run after a restart. The recorded Baseline ran after
several back-to-back runs and was worse: once requests start timing out, k6 opens more connections (up to 600 VUs)
and the queue gets longer. That is a property of the saturated system, not of the data size.

**What passed:**

- **Per-IP limit at its real value** (`limits` profile): 55 of 55 requests under the limit got 200, and every request
  after the 65th got 429. The client IP survived nginx → web SSR → API end to end, which verifies the SEC-13 change.
- **Idempotent check-in under load:** no duplicate tickets for a repeated `Idempotency-Key` (no `IDEMPOTENCY BROKEN`
  lines in any run).
- **No retry give-ups:** zero 409 `CONFLICT` and no deadlocks logged (`log_lock_waits` on).

CPU averages during the runs (`docker stats`, percent of one core): APIs 12–29 %, Postgres 8–18 %, PgBouncer 2–5 %,
web 0–20 %. **Nothing was CPU-bound.**

### Findings (filed for the tech lead; none fixed here, because they are outside DevOps's folders)

**PERF-01 (S1, blocks launch gate): every scoped query is its own transaction, so one request queues for a pooled
connection dozens of times.**
In `packages/db/src/tenant.ts`, `forShop(...).$allOperations` wraps each model call outside `tenantDb().tx()` in
`client.$transaction([set_config(...), query])`: BEGIN, set_config, query, COMMIT. Each one takes a Prisma pool
slot and a PgBouncer server connection, then gives it back. Measured with `log_min_duration_statement=0` for one
request each, on an idle stack, in a large shop:

| Request | Statement phases logged (parse/bind/execute) | Time in Postgres | Total |
|---|---|---|---|
| `GET /api/dashboard` | 113 | 48 ms | 414 ms |
| `GET /api/tickets/:id` | 93 | 17 ms | 358 ms |
| `GET /api/search?q=Customer` | 51 | 95 ms | 487 ms |
| `GET /api/tickets?view=open` | 34 | 11 ms | 134 ms |

So 75–90 % of each request is spent between statements, not in Postgres. Under load every one of those mini
transactions waits in the pool queue again. With 2 APIs × 30 Prisma connections over 40 PgBouncer server
connections, `SHOW POOLS` showed 40 active and 19 waiting, `pg_stat_activity` showed 39 sessions "idle in
transaction (ClientRead)", and the API logged `Transaction API error: Unable to start a transaction in the given
time` 4,021 times in 15 minutes (Prisma's 2 s `maxWait`; these are the 500s) and `ALERT slow-query sql=BEGIN`
7,557 times. Bypassing PgBouncer (API straight to Postgres) gave the same single-request times, so PgBouncer is not
the cause. Using PgBouncer's prepared-statement support instead of `pgbouncer=true` made no improvement.

*Suggested fix (backend + tech lead):* run each request's reads in one `tenantDb().tx()` (request-scoped, through the
AsyncLocalStorage store that already routes `db.client` calls into an open transaction). That makes it one
BEGIN/set_config/COMMIT per request instead of per query. Then run independent dashboard and detail queries in
parallel inside it, or batch them. Expected effect: 3–5× fewer round trips and one pool slot per request. Re-run
Baseline after the change.

**PERF-02 (S2): pool exhaustion returns 500, not 503.** "Unable to start a transaction in the given time" (Prisma
P2028) maps to 500 `INTERNAL`. It should be 503 with `Retry-After`, so clients and the uptime monitor see overload
rather than a bug, and Sentry isn't flooded with one "error" per request.

**PERF-03 (S2): dashboard and status change miss 300 ms even at 10 req/s; check-in and checkout miss 400 ms.**
Dashboard p95 is 320 ms and an idle single request takes 340–440 ms in a large shop, so the dashboard misses its
budget even without load. It is probably fixed mostly by PERF-01, and worth an endpoint-level look after that.

**PERF-04 (S3, fixed in this branch): ALERT flood to Sentry.** An overloaded API would have sent every
`ALERT slow-query` line to Sentry, which is thousands of events in minutes and would burn the free quota in one
incident. `@repairos/observability` now sends each alert kind at most once a minute per process, with a "+N similar"
count (`createAlertThrottle`, unit-tested).

**PERF-05 (S3): slow-query alert counts pool waits.** `ALERT slow-query sql=BEGIN` measures waiting for a
connection, not a slow statement. Excluding `BEGIN`/`COMMIT` from the slow-query alert (or reporting them as
`pool-wait`) would keep the log useful.

### Not run yet (next run, after PERF-01)

- Full-length profiles (15 min Baseline and Peak, 5 min Public burst), Spike and Soak. The scripts are ready; they
  can only pass once Baseline passes.
- Post-run correctness checks (stock integrity, payments per invoice), notification lag (outbox within 2 min), and
  API memory over a soak.
- The import scenario (the import API is being built this sprint).
- Staging smoke for cold starts and Neon latency (≤ 5 req/s with the tech lead, story §2.4). Not done; needs the
  tech lead.

A bigger machine would raise these numbers somewhat, but would not change the conclusion: the bottleneck is
connection churn per query, not CPU.
