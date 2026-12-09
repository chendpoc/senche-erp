CREATE TABLE biz_material_upload (
  id text PRIMARY KEY, actor_id text NOT NULL REFERENCES sys_user(id), object_key text NOT NULL UNIQUE,
  mime text NOT NULL, bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 10485760), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION stage_material_v1(ws text,uid text,client text,op text,body jsonb,k text,fp text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE answer jsonb; prior sys_idempotency_key%ROWTYPE; writing boolean;
BEGIN
  IF client NOT IN ('web','miniprogram') OR jsonb_typeof(body) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  PERFORM set_config('senche.client_scope',client,true);
  PERFORM pg_advisory_xact_lock_shared(78401103);
  writing:=split_part(op,'.',array_length(string_to_array(op,'.'),1)) NOT IN ('list','get','detail','quick','pool','options','tree','lookup','unclaimed','batches','reconcile');
  IF writing THEN
    IF coalesce(k,'') !~ '^[A-Za-z0-9._:-]{1,128}$' OR coalesce(fp,'') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY'; END IF;
    -- A receipt cannot cross a session authority change, even when its input is identical.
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
      RETURN prior.response;
    END IF;
  ELSIF k IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  CASE split_part(op,'.',1)
    WHEN 'uploads' THEN
      IF op<>'uploads.allocate' OR NOT EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
        JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
        WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND m.id IN ('sample:record:create','inbound:receive','warehouse:supplier:manage') AND m.client_scope IN ('both',client))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF coalesce(body->>'mime','') NOT IN ('image/jpeg','image/png','image/webp','application/pdf') OR coalesce(body->>'bytes','') !~ '^[1-9][0-9]{0,7}$'
        OR (body->>'bytes')::int>10485760 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      INSERT INTO biz_material_upload(id,actor_id,object_key,mime,bytes) VALUES(gen_random_uuid()::text,uid,
        'material/'||ws||'/'||gen_random_uuid()::text,body->>'mime',(body->>'bytes')::int)
        RETURNING jsonb_build_object('id',id,'object_key',object_key) INTO answer;
    WHEN 'master' THEN answer:=stage_master_v1(uid,op,body);
    WHEN 'samples' THEN answer:=stage_samples_v1(uid,op,body);
    WHEN 'inbound' THEN answer:=stage_inbound_v1(uid,op,body);
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
  IF writing THEN
    INSERT INTO sys_idempotency_key VALUES(ws,uid,op,k,fp,answer,clock_timestamp()+interval '24 hours')
      ON CONFLICT(workspace_id,actor_id,operation,request_key) DO UPDATE SET response=excluded.response,payload_digest=excluded.payload_digest,expires_at=excluded.expires_at;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id) VALUES(gen_random_uuid()::text,uid,op,coalesce(answer->>'id',body->>'id'));
  END IF;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION stage_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC;
