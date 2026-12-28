-- Backlog "Audit SQL functions for the TIMESTAMP(3) vs CURRENT_TIMESTAMP rounding trap" (docs/BACKLOG.md has the
-- table of every function, trigger and raw query checked).
--
-- No other function writes a TIMESTAMP(3) value with now() and compares it with now() in the same transaction (the
-- trap fixed in 20261210100000_storage_cleanup_same_clock). The one clock mismatch found is the stuck-import sweeper:
-- app_stale_import_batches listed batches against the DATABASE clock (now()), then sweepStaleImports
-- (packages/db/src/import-sweep.ts) re-checked each one against its own JS clock (`deps.now`, captured before the
-- listing). A batch whose age crossed the limit between the two readings was listed and then skipped as "moved since
-- it was listed", so it waited for the next sweep; and an injected `now` (tests, a catch-up run) was ignored by the
-- listing. Now the caller passes its time, so the listing and the re-check use one clock (as app_due_messages and
-- app_billing_due_shops already do). p_now is a UTC timestamp like Prisma writes; NULL means the database's time.
DROP FUNCTION IF EXISTS app_stale_import_batches(integer, integer, integer);

CREATE OR REPLACE FUNCTION app_stale_import_batches(p_now timestamp, p_active_minutes integer, p_undo_minutes integer, p_limit integer)
  RETURNS TABLE ("id" text, "shopId" text, "status" text, "undoStarted" boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_now timestamp := coalesce(p_now, now() AT TIME ZONE 'UTC');
BEGIN
  IF public.app_current_shop_id() IS NOT NULL THEN
    RAISE EXCEPTION 'app_stale_import_batches() is for the sweeper job, not a tenant transaction' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT b."id", b."shopId", b."status", b."undoStartedAt" IS NOT NULL FROM public.import_batches b
   WHERE (b."status" IN ('QUEUED', 'RUNNING') AND b."updatedAt" < v_now - make_interval(mins => GREATEST(p_active_minutes, 1)))
      OR (b."status" = 'UNDOING' AND b."updatedAt" < v_now - make_interval(mins => GREATEST(p_undo_minutes, 1)))
   ORDER BY b."updatedAt", b."id"
   LIMIT LEAST(GREATEST(p_limit, 1), 500);
END
$$;
REVOKE ALL ON FUNCTION app_stale_import_batches(timestamp, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_stale_import_batches(timestamp, integer, integer, integer) TO repairos_app;
