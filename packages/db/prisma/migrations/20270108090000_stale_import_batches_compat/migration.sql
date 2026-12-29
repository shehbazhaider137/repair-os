-- Sprint 8 review (nit 5): 20270107090000_sql_clock_audit replaced app_stale_import_batches(integer, integer, integer)
-- with a 4-argument version (p_now first). During a rolling deploy a Sprint 7 API / worker can still be running after
-- the migration, and its sweeper calls the 3-argument form: it would fail with "function does not exist" until it is
-- replaced. This wrapper keeps the old signature for ONE release: the database's time (p_now NULL), exactly the
-- Sprint 7 behaviour. Drop it in Sprint 9 (docs/BACKLOG.md).
--
-- SECURITY DEFINER like the function it calls (it must list every shop's batches); app_secure_schema() below gives it
-- the repairos_definer owner (as scripts/sync-app-role.ts does after every migration). apps/api/test/schema.test.ts
-- lists it in the DEFINER allow-list.
CREATE OR REPLACE FUNCTION app_stale_import_batches(p_active_minutes integer, p_undo_minutes integer, p_limit integer)
  RETURNS TABLE ("id" text, "shopId" text, "status" text, "undoStarted" boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s."id", s."shopId", s."status", s."undoStarted"
    FROM public.app_stale_import_batches(NULL::timestamp, p_active_minutes, p_undo_minutes, p_limit) s
$$;
REVOKE ALL ON FUNCTION app_stale_import_batches(integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_stale_import_batches(integer, integer, integer) TO repairos_app;

SELECT app_secure_schema();
