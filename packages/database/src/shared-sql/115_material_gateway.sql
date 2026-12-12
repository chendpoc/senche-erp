CREATE FUNCTION public.senche_material_v1(workspace text,access_hash text,client text,operation text,input jsonb,request_key text,fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE actor jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  actor:=stage_actor_v1(workspace,access_hash,client);
  RETURN stage_material_v1(workspace,actor#>>'{user,id}',client,operation,input,request_key,fingerprint);
END $$;
REVOKE ALL ON FUNCTION public.senche_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC;
DO $$
DECLARE r record;
BEGIN
 FOR r IN SELECT DISTINCT g.rolname,p.oid::regprocedure AS fn FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
 JOIN pg_roles g ON g.oid=a.grantee WHERE a.grantee<>p.proowner AND
 ((p.pronamespace='senche'::regnamespace AND p.proname LIKE 'stage_%') OR p.oid='public.senche_material_v1(text,text,text,text,jsonb,text,text)'::regprocedure)
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',r.fn,r.rolname); END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.senche_material_v1(text,text,text,text,jsonb,text,text) TO service_role;
