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

-- Disposable PostgreSQL has no managed Storage API. CloudBase injects the uploader as owner_id.
DO $storage$
BEGIN
  IF pg_catalog.to_regclass('storage.objects') IS NOT NULL THEN
    CREATE POLICY senche_excel_import_insert ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'senche-demo' AND owner_id = auth.uid()
        AND name ~ '^excel/[a-f0-9]{16}/incoming/[A-Za-z0-9_-]{20,128}/[0-9]{13}-[a-f0-9-]{36}\.xlsx$'
        AND split_part(name, '/', 4) = auth.uid()
      );
  END IF;
END
$storage$;
