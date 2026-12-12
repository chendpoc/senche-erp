SET search_path TO senche,pg_catalog;

ALTER TABLE biz_material_upload
  ADD COLUMN IF NOT EXISTS file_id text,
  ADD COLUMN IF NOT EXISTS staging_key text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ready' CHECK (status IN ('pending','ready','failed'));
CREATE INDEX IF NOT EXISTS biz_material_upload_status ON biz_material_upload (status,created_at);
ALTER TABLE biz_material_upload ADD COLUMN IF NOT EXISTS sample_id text REFERENCES biz_sample(id);
CREATE INDEX IF NOT EXISTS biz_material_upload_sample ON biz_material_upload (sample_id) WHERE sample_id IS NOT NULL;

CREATE OR REPLACE FUNCTION bind_material_upload_sample_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE linked_sample text; upload_found boolean;
BEGIN
  EXECUTE format('SELECT sample_id,true FROM %I.biz_material_upload WHERE object_key=$1 AND status=''ready'' FOR UPDATE', TG_TABLE_SCHEMA)
    INTO linked_sample,upload_found USING NEW.file_id;
  IF coalesce(upload_found,false) THEN
    IF linked_sample IS NOT NULL AND linked_sample<>NEW.sample_id THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    EXECUTE format('UPDATE %I.biz_material_upload SET sample_id=$1 WHERE object_key=$2 AND sample_id IS NULL', TG_TABLE_SCHEMA)
      USING NEW.sample_id,NEW.file_id;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS bind_material_upload_sample ON biz_sample_attachment;
CREATE TRIGGER bind_material_upload_sample BEFORE INSERT OR UPDATE OF file_id,sample_id ON biz_sample_attachment
  FOR EACH ROW EXECUTE FUNCTION bind_material_upload_sample_v1();

CREATE OR REPLACE FUNCTION stage_material_v1(ws text,uid text,client text,op text,body jsonb,k text,fp text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE answer jsonb; prior sys_idempotency_key%ROWTYPE; writing boolean; upload biz_material_upload%ROWTYPE;
BEGIN
  IF client NOT IN ('web','miniprogram') OR jsonb_typeof(body) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  PERFORM set_config('senche.client_scope',client,true);
  PERFORM pg_advisory_xact_lock_shared(78401103);
  writing:=split_part(op,'.',array_length(string_to_array(op,'.'),1)) NOT IN
    ('list','get','detail','quick','pool','options','tree','lookup','unclaimed','batches','reconcile',
     'resolve','export','ledger','templateContext','result','download');
  IF writing THEN
    IF coalesce(k,'') !~ '^[A-Za-z0-9._:-]{1,128}$' OR coalesce(fp,'') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY'; END IF;
    SELECT encode(sha256(convert_to(concat_ws('/',fp,client,u.token_version,u.dept_id,
      (SELECT jsonb_agg(jsonb_build_array(r.id,r.version,r.data_scope,m.id,m.version) ORDER BY r.id,m.id)
       FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
       JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
       JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both',client)
       WHERE ur.user_id=uid AND ur.deleted_at IS NULL)),'UTF8')),'hex') INTO fp FROM sys_user u WHERE u.id=uid;
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('/',ws,uid,op,k),0));
    SELECT * INTO prior FROM sys_idempotency_key WHERE workspace_id=ws AND actor_id=uid AND operation=op AND request_key=k FOR UPDATE;
    IF FOUND AND prior.expires_at>clock_timestamp() THEN
      IF prior.payload_digest<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      IF split_part(op,'.',1) IN ('samples','inbound') AND EXISTS(
        SELECT FROM jsonb_array_elements_text(CASE WHEN op='samples.reassign' THEN prior.response->'ids'
          WHEN op LIKE 'samples.%' THEN jsonb_build_array(prior.response->>'id')
          ELSE coalesce((SELECT jsonb_build_array(b.sample_id) FROM biz_receipt_batch b WHERE b.id=prior.response->>'id' AND b.sample_id IS NOT NULL),'[]') END) ref(sid)
        WHERE NOT EXISTS(SELECT FROM biz_sample s WHERE s.id=ref.sid AND stage_sample_visible(uid,s,'sample:list:view'))
      ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF op LIKE 'uploads.%' THEN
        SELECT * INTO upload FROM biz_material_upload WHERE id=prior.response->>'id' AND actor_id=uid;
        IF NOT FOUND OR (upload.sample_id IS NOT NULL AND NOT EXISTS(
          SELECT FROM biz_sample s WHERE s.id=upload.sample_id AND stage_sample_visible(uid,s,'sample:record:update')))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      END IF;
      RETURN prior.response;
    END IF;
  ELSIF k IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  CASE split_part(op,'.',1)
    WHEN 'uploads' THEN
      IF NOT EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
        JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
        WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND m.id IN ('sample:record:create','sample:record:update','inbound:receive','warehouse:supplier:manage') AND m.client_scope IN ('both',client))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF op='uploads.allocate' THEN
        IF coalesce(body->>'mime','') NOT IN ('image/jpeg','image/png','image/webp','application/pdf') OR coalesce(body->>'bytes','') !~ '^[1-9][0-9]{0,7}$'
          OR (body->>'bytes')::int>10485760 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF body->>'sample_id' IS NOT NULL AND NOT EXISTS(
          SELECT FROM biz_sample s WHERE s.id=body->>'sample_id' AND stage_sample_visible(uid,s,'sample:record:update'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        INSERT INTO biz_material_upload(id,actor_id,object_key,staging_key,mime,bytes,status,sample_id)
          SELECT gen_random_uuid()::text,uid,path.key,path.key,body->>'mime',(body->>'bytes')::int,'pending',body->>'sample_id'
          FROM (SELECT 'material/'||ws||'/'||gen_random_uuid()::text AS key) path
          RETURNING jsonb_build_object('id',id,'object_key',object_key,'status',status,'sample_id',sample_id) INTO answer;
      ELSIF op='uploads.complete' THEN
        IF coalesce(body->>'file_id','') !~ '^cloud://' OR length(body->>'file_id')>2048 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        SELECT * INTO upload FROM biz_material_upload WHERE actor_id=uid AND staging_key=body->>'object_key' AND status='pending' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
        IF upload.sample_id IS NOT NULL AND NOT EXISTS(
          SELECT FROM biz_sample s WHERE s.id=upload.sample_id AND stage_sample_visible(uid,s,'sample:record:update'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        UPDATE biz_material_upload SET object_key=body->>'file_id',file_id=body->>'file_id',status='ready'
          WHERE id=upload.id RETURNING jsonb_build_object('id',id,'object_key',object_key,'status',status) INTO answer;
      ELSIF op='uploads.abort' THEN
        UPDATE biz_material_upload SET status='failed' WHERE actor_id=uid AND staging_key=body->>'object_key' AND status='pending'
          RETURNING jsonb_build_object('id',id,'status',status) INTO answer;
        IF answer IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
      ELSIF op='uploads.download' THEN
        SELECT * INTO upload FROM biz_material_upload WHERE object_key=body->>'object_key' AND status='ready';
        IF NOT FOUND OR NOT EXISTS(
          SELECT 1 WHERE (upload.actor_id=uid AND (upload.sample_id IS NULL OR EXISTS(
            SELECT FROM biz_sample s WHERE s.id=upload.sample_id AND stage_sample_visible(uid,s,'sample:list:view'))))
          OR EXISTS(SELECT FROM biz_sample_attachment a JOIN biz_sample s ON s.id=a.sample_id
            WHERE a.file_id=upload.object_key AND a.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:list:view')))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        answer:=jsonb_build_object('object_key',upload.object_key,'mime',upload.mime,'bytes',upload.bytes);
      ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
      END IF;
    WHEN 'master' THEN answer:=stage_master_v1(uid,op,body);
    WHEN 'samples' THEN
      IF op='samples.update' THEN answer:=stage_sample_update_v1(uid,body); ELSE answer:=stage_samples_v1(uid,op,body); END IF;
    WHEN 'inbound' THEN answer:=stage_inbound_v1(uid,op,body);
    WHEN 'qrcode' THEN IF op='qrcode.resolve' THEN answer:=stage_qrcode_v1(uid,body); ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    WHEN 'audit' THEN answer:=stage_audit_v1(uid,op,body);
    WHEN 'excel' THEN answer:=stage_excel_v1(uid,op,body);
    WHEN 'operations' THEN IF op='operations.result' THEN answer:=stage_operation_result_v1(uid,body); ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
  IF writing THEN
    INSERT INTO sys_idempotency_key VALUES(ws,uid,op,k,fp,answer,clock_timestamp()+interval '24 hours')
      ON CONFLICT(workspace_id,actor_id,operation,request_key) DO UPDATE SET response=excluded.response,payload_digest=excluded.payload_digest,expires_at=excluded.expires_at;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid()::text,uid,op,
      coalesce(answer->>'id',body->>'id'),coalesce(answer->'audit','{}'));
  END IF;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION stage_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC;
