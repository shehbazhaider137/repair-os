-- Sprint 9 (docs/BACKLOG.md "Drop the 3-argument app_stale_import_batches wrapper"): 20270108090000_stale_import_batches_compat
-- kept app_stale_import_batches(integer, integer, integer) for ONE release so a Sprint 7 API / worker still running
-- during the Sprint 8 deploy could call its sweeper. Sprint 8 is deployed everywhere, so the wrapper goes; the sweeper
-- (packages/db/src/import-sweep.ts) calls only the 4-argument app_stale_import_batches(p_now, ...).
--
-- Dropping a function needs its owner (or the schema's owner). The wrapper is owned by repairos_definer (SEC-11,
-- given by app_secure_schema()). A superuser may drop it anyway, but a managed-Postgres login (Neon's neondb_owner) is
-- only a member of repairos_definer WITH INHERIT FALSE, SET TRUE: it does not hold the owner's rights implicitly, so a
-- plain DROP works only while that login also owns schema public, and fails with 42501 "must be owner of function"
-- otherwise (staging P3009, Sprint 8, was the same rule for CREATE OR REPLACE). So it acts as the owner explicitly here
-- and goes back to itself at the end, exactly like 20270105120000_sprint7_review_imports_beta.
SET ROLE repairos_definer;

DROP FUNCTION IF EXISTS app_stale_import_batches(integer, integer, integer);

RESET ROLE;
