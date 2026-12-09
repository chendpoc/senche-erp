-- Preflight uses the same statement snapshot for identity, current grants, rows
-- visible to the buyer and their original request receipt. A committed request
-- survives deletion or reassignment of its sample.
CREATE FUNCTION public.senche_mp_preflight_v1(workspace text, identity_hash text, access_hash text, request_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,senche,pg_temp AS $preflight$
DECLARE
  snapshot jsonb;
  receipt jsonb;
BEGIN
  IF request_id IS NULL OR request_id !~ '^[A-Za-z0-9-]{16,96}$' THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  snapshot := senche.project_mp_warehouse(workspace, identity_hash, access_hash, NULL, 'sample:record:create');
  SELECT body INTO receipt FROM senche.gateway_warehouse_fragment
  WHERE path='["root","createRequests"]' AND entry='/' || (snapshot->>'userId') || ':' || request_id;
  RETURN snapshot || jsonb_build_object('requestReceipts',
    CASE WHEN FOUND THEN jsonb_build_object((snapshot->>'userId') || ':' || request_id,receipt)
    ELSE '{}'::jsonb END);
END
$preflight$;
REVOKE ALL ON FUNCTION public.senche_mp_preflight_v1(text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.senche_mp_preflight_v1(text,text,text,text) TO service_role;
