-- Install once, in the isolated preview deployment. All objects are probe-only.
BEGIN;
CREATE SCHEMA senche_preview_probe;
REVOKE ALL ON SCHEMA senche_preview_probe FROM PUBLIC;
CREATE TABLE senche_preview_probe.receipt (
  slot integer PRIMARY KEY CHECK (slot BETWEEN 0 AND 4095),
  run_id uuid NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON senche_preview_probe.receipt FROM PUBLIC;
GRANT USAGE ON SCHEMA senche_preview_probe TO service_role;
GRANT SELECT, INSERT, DELETE ON senche_preview_probe.receipt TO service_role;

CREATE FUNCTION public.senche_preview_probe_v1(run_id uuid, operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  bucket integer := get_byte(uuid_send(run_id), 0) * 16 + get_byte(uuid_send(run_id), 1) / 16;
  stored senche_preview_probe.receipt%ROWTYPE;
  created boolean := false;
BEGIN
  IF run_id IS NULL OR operation IS NULL OR operation NOT IN ('commit','rollback','read','clean') THEN
    RAISE EXCEPTION 'INVALID_PROBE';
  END IF;
  -- Serialize only this probe bucket. Expired leases bound abandoned runs to 4096 rows.
  PERFORM pg_advisory_xact_lock(194037625, bucket);
  SELECT r.* INTO stored FROM senche_preview_probe.receipt r WHERE r.slot = bucket;
  IF operation = 'read' THEN
    RETURN jsonb_build_object('present', stored.run_id IS NOT DISTINCT FROM run_id,
      'committedAt', CASE WHEN stored.run_id = run_id THEN stored.committed_at END);
  ELSIF operation = 'clean' THEN
    DELETE FROM senche_preview_probe.receipt r WHERE r.slot = bucket AND r.run_id = $1;
    RETURN jsonb_build_object('clean', true);
  END IF;
  IF stored.run_id IS DISTINCT FROM run_id THEN
    IF stored.committed_at > clock_timestamp() - interval '15 minutes' THEN
      RAISE EXCEPTION 'PROBE_BUCKET_BUSY';
    END IF;
    DELETE FROM senche_preview_probe.receipt r WHERE r.slot = bucket;
    INSERT INTO senche_preview_probe.receipt(slot,run_id) VALUES(bucket,$1) RETURNING * INTO stored;
    created := true;
  END IF;
  IF operation = 'rollback' THEN RAISE EXCEPTION 'PROBE_ROLLBACK'; END IF;
  RETURN jsonb_build_object('created', created, 'committedAt', stored.committed_at);
END;
$$;

CREATE FUNCTION public.senche_preview_ready_v1()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('ready',
    to_regprocedure('public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text)') IS NOT NULL AND
    to_regprocedure('public.senche_mp_read_v1(text,text,text,text)') IS NOT NULL AND
    to_regprocedure('public.senche_preview_probe_v1(uuid,text)') IS NOT NULL AND
    to_regclass('senche_preview_probe.receipt') IS NOT NULL);
$$;
REVOKE ALL ON FUNCTION public.senche_preview_probe_v1(uuid,text), public.senche_preview_ready_v1() FROM PUBLIC;
-- Remove per-role default grants created by the owning platform, including custom roles.
DO $$
DECLARE grantee_name text;
BEGIN
  FOR grantee_name IN
    SELECT DISTINCT roles.rolname FROM (
      SELECT p.proowner AS owner, (aclexplode(p.proacl)).grantee FROM pg_proc p
      WHERE p.oid IN ('public.senche_preview_probe_v1(uuid,text)'::regprocedure,
                      'public.senche_preview_ready_v1()'::regprocedure)
      UNION ALL
      SELECT c.relowner, (aclexplode(c.relacl)).grantee FROM pg_class c
      WHERE c.oid = 'senche_preview_probe.receipt'::regclass
      UNION ALL
      SELECT n.nspowner, (aclexplode(n.nspacl)).grantee FROM pg_namespace n
      WHERE n.oid = 'senche_preview_probe'::regnamespace
    ) acl JOIN pg_roles roles ON roles.oid = acl.grantee
    WHERE acl.owner <> acl.grantee AND roles.rolname <> 'service_role'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.senche_preview_probe_v1(uuid,text), public.senche_preview_ready_v1() FROM %I', grantee_name);
    EXECUTE format('REVOKE ALL ON senche_preview_probe.receipt FROM %I', grantee_name);
    EXECUTE format('REVOKE ALL ON SCHEMA senche_preview_probe FROM %I', grantee_name);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION public.senche_preview_probe_v1(uuid,text), public.senche_preview_ready_v1() TO service_role;
COMMIT;
