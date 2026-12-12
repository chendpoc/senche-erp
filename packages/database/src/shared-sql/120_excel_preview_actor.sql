-- Each gateway call independently authenticates WeChat. Pin both preview calls
-- to the ERP account whose workbook signature was verified by the cloud function.
CREATE OR REPLACE FUNCTION public.senche_native_material_v1(workspace text, app_id text, identity_hash text, operation text, input jsonb, request_key text, fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $material$
DECLARE actor jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  actor:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
  IF operation IN ('excel.templateContext','excel.previewImport') THEN
    IF input->>'expectedActor' IS DISTINCT FROM actor#>>'{user,id}'
      THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    input:=input-'expectedActor';
  END IF;
  RETURN senche.stage_material_v1(workspace,actor#>>'{user,id}','miniprogram',operation,input,request_key,fingerprint);
END
$material$;
REVOKE ALL ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) TO service_role;
