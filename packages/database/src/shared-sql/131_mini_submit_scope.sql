CREATE OR REPLACE FUNCTION public.senche_native_material_v1(workspace text, app_id text, identity_hash text, operation text, input jsonb, request_key text, fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $material$
DECLARE principal jsonb; native_user text; photo_sample_id text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  principal:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
  native_user:=principal#>>'{user,id}';
  -- Older clients omit submitScope. New clients bind the write to the form owner.
  IF operation IN ('samples.create','inbound.receipts','inbound.confirm') AND input ? 'submitScope' THEN
    IF input#>>'{submitScope,id}' IS DISTINCT FROM workspace
       OR input#>>'{submitScope,memberId}' IS DISTINCT FROM native_user
       OR input#>>'{submitScope,accountId}' IS DISTINCT FROM native_user
    THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    RETURN senche.stage_material_v1(workspace,native_user,'miniprogram',operation,input-'submitScope',request_key,fingerprint)
      || jsonb_build_object('scope',jsonb_build_object('id',workspace,'memberId',native_user,'accountId',native_user));
  END IF;
  IF operation IN ('excel.ledger','excel.ledgerOptions','excel.miniLedger')
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(principal->'access') AS a WHERE a->>'id'='sample:export:xlsx')
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation IN ('excel.ledgerOptions','excel.miniLedger') THEN
    IF request_key IS NOT NULL OR fingerprint IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    PERFORM set_config('senche.client_scope','miniprogram',true);
    RETURN senche.stage_mini_ledger_v1(native_user,operation,input);
  END IF;
  IF operation IN ('excel.templateContext','excel.previewImport','uploads.photoContext','uploads.allocate','uploads.complete') THEN
    IF input->>'expectedActor' IS DISTINCT FROM native_user THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    input:=input-'expectedActor';
  END IF;

  IF operation IN ('uploads.photoContext','uploads.allocate','uploads.complete') THEN
    PERFORM set_config('senche.client_scope','miniprogram',true);
    photo_sample_id:=input->>'sample_id';
    IF operation='uploads.complete' THEN
      SELECT u.sample_id INTO photo_sample_id FROM biz_material_upload u
        WHERE u.actor_id=native_user AND u.staging_key=input->>'object_key';
      IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    END IF;
    IF photo_sample_id IS NULL THEN
      IF NOT EXISTS(SELECT FROM stage_sample_grants(native_user,'sample:record:create'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    ELSIF NOT EXISTS(SELECT FROM biz_sample s WHERE s.id=photo_sample_id
      AND stage_sample_visible(native_user,s,'sample:record:update'))
      THEN RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    IF operation='uploads.photoContext' THEN RETURN jsonb_build_object('allowed',true); END IF;
  END IF;

  RETURN senche.stage_material_v1(workspace,native_user,'miniprogram',operation,input,request_key,fingerprint);
END
$material$;
REVOKE ALL ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.senche_dossier_v1(workspace text,access_hash text,client text,app_id text,sid text,body jsonb,request_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
DECLARE principal jsonb; roles text[];
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  IF client='web' THEN principal:=stage_actor_v1(workspace,access_hash,'web');
  ELSIF client='miniprogram' THEN principal:=native_principal_v1(workspace,app_id,access_hash,NULL);
  ELSE RAISE EXCEPTION 'FORBIDDEN'; END IF;
  PERFORM set_config('senche.client_scope',client,true);
  roles:=ARRAY(SELECT DISTINCT a->>'role_id' FROM jsonb_array_elements(principal->'access') a);
  IF client='miniprogram' AND body->'returnRecord'='true'::jsonb
      AND request_key IS NOT NULL AND body->>'op' IN ('save','category','qa','bid','add','remove','rejoin','decision','note') THEN
    PERFORM dossier_run(principal#>>'{user,id}',roles,sid,body-'returnRecord',request_key);
    RETURN jsonb_build_object('saved',true,'record',
      dossier_run(principal#>>'{user,id}',roles,sid,'{"op":"detail"}'::jsonb,NULL));
  END IF;
  RETURN dossier_run(principal#>>'{user,id}',roles,sid,body,request_key);
END $$;
REVOKE ALL ON FUNCTION public.senche_dossier_v1(text,text,text,text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_dossier_v1(text,text,text,text,text,jsonb,text) TO service_role;
