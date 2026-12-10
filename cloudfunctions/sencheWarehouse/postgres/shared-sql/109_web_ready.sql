-- Verify the RPCs used by the web container using its actual database role.
CREATE FUNCTION public.senche_web_ready_v1()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $ready$
  SELECT jsonb_build_object('ready', bool_and(COALESCE(has_function_privilege(to_regprocedure(signature),'EXECUTE'),false)))
  FROM (VALUES
    ('public.senche_web_session_v1(text,text,text,text,text,text)'),
    ('public.senche_web_snapshot_v1(text,text)'),
    ('public.senche_web_allowlist_v1(text,text,text,jsonb)'),
    ('public.senche_mp_bridge_v1(text,text,text,text,text,text,text,text,uuid,bigint,bigint)'),
    ('public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text)')
  ) AS required(signature);
$ready$;
REVOKE ALL ON FUNCTION public.senche_web_ready_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_web_ready_v1() TO service_role;
