BEGIN;
DROP FUNCTION IF EXISTS public.senche_preview_ready_v1();
DROP FUNCTION IF EXISTS public.senche_preview_probe_v1(uuid,text);
DROP TABLE IF EXISTS senche_preview_probe.receipt;
DROP SCHEMA IF EXISTS senche_preview_probe;
COMMIT;
