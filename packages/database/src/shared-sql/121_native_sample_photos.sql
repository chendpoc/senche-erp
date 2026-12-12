CREATE OR REPLACE FUNCTION public.senche_native_material_v1(workspace text, app_id text, identity_hash text, operation text, input jsonb, request_key text, fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $material$
DECLARE native_user text; photo_sample_id text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  native_user:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL)#>>'{user,id}';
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

DO $storage$
BEGIN
  IF pg_catalog.to_regclass('storage.objects') IS NOT NULL THEN
    CREATE FUNCTION senche.native_staging_allowed(path text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $allowed$
    DECLARE native_user text; folder text; open_id text; binding record;
    BEGIN
      open_id:=auth.uid();
      IF open_id IS NULL OR split_part(path,'/',4)<>open_id THEN RETURN false; END IF;
      SELECT i.appid,i.openid INTO binding FROM sys_user_identity i
        WHERE i.provider='wechat_openid_sha256' AND i.deleted_at IS NULL
        AND i.openid=encode(sha256(convert_to(i.appid||':'||open_id,'UTF8')),'hex')
        ORDER BY i.appid LIMIT 1;
      IF NOT FOUND THEN RETURN false; END IF;
      native_user:=senche.native_principal_v1(split_part(path,'/',2),binding.appid,binding.openid,NULL)#>>'{user,id}';
      PERFORM set_config('senche.client_scope','miniprogram',true);
      IF split_part(path,'/',1)='excel' THEN
        RETURN EXISTS(SELECT FROM stage_sample_grants(native_user,'sample:import:xlsx'));
      END IF;
      folder:=split_part(path,'/',5);
      IF folder='new' THEN
        RETURN EXISTS(SELECT FROM stage_sample_grants(native_user,'sample:record:create'));
      END IF;
      RETURN EXISTS(SELECT FROM biz_sample s WHERE s.id=substr(folder,8)
        AND stage_sample_visible(native_user,s,'sample:record:update'));
    EXCEPTION WHEN raise_exception THEN
      RETURN false;
    END
    $allowed$;
    REVOKE ALL ON FUNCTION senche.native_staging_allowed(text) FROM PUBLIC,anon,authenticated;
    GRANT EXECUTE ON FUNCTION senche.native_staging_allowed(text) TO authenticated;
    ALTER POLICY senche_excel_import_insert ON storage.objects
      WITH CHECK (
        bucket_id = 'senche-demo' AND owner_id = auth.uid()
        AND name ~ '^excel/[a-f0-9]{16}/incoming/[A-Za-z0-9_-]{20,128}/[0-9]{13}-[a-f0-9-]{36}\.xlsx$'
        AND senche.native_staging_allowed(name)
      );
    CREATE POLICY senche_sample_photo_insert ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'senche-demo' AND owner_id = auth.uid()
        AND name ~ '^photos/[a-f0-9]{16}/incoming/[A-Za-z0-9_-]{20,128}/(new|sample-[A-Za-z0-9_-]{1,160})/[0-9]{13}-[a-f0-9-]{36}-[a-f0-9]{64}\.upload$'
        AND senche.native_staging_allowed(name)
      );
  END IF;
END
$storage$;
