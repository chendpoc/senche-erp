-- Extract the existing allowlist logic into a private function. Both public entry points
-- acquire the policy lock and authorize their respective kind of web session first.
CREATE FUNCTION senche.apply_allowlist_command(actor jsonb,operation text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  actor_id text;
  permission text;
  result jsonb;
  choices text[];
  requested text[];
  target_user text;
  entry sys_mp_allowlist%ROWTYPE;
  imported integer := 0;
  candidate jsonb;
  updated_roles text[];
  page_no integer := coalesce((input->>'page')::integer,1);
  page_size integer := coalesce((input->>'pageSize')::integer,50);
BEGIN
  IF operation IS NULL OR operation NOT IN ('list','options','create','revoke','update','unbindWechat','rebindPhone','batchImport') OR jsonb_typeof(input) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  actor_id := actor #>> '{user,id}';
  permission := CASE WHEN operation='list' THEN 'mp:allowlist:view' ELSE 'mp:allowlist:manage' END;
  IF actor_id IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(actor->'access') x WHERE x->>'id'=permission) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF operation='list' THEN
    IF page_no NOT BETWEEN 1 AND 100000 OR page_size NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    WITH found AS (
      SELECT a.id,a.version,a.phone_masked,a.preset_name,a.dept_id,a.active,a.valid_from,a.expires_at,
        a.bind_status,a.bound_user_id,a.created_at,
        ARRAY(SELECT role_id FROM sys_mp_allowlist_role WHERE allowlist_id=a.id AND deleted_at IS NULL ORDER BY role_id) AS preset_role_ids
      FROM sys_mp_allowlist a WHERE a.deleted_at IS NULL
      AND (NOT (input ? 'active') OR a.active=(input->>'active')::boolean)
      AND (NOT (input ? 'phone_hash') OR a.phone_hmac=input->>'phone_hash')
      AND (coalesce(input->>'search','')='' OR strpos(lower(coalesce(a.preset_name,'')),lower(input->>'search'))>0
        OR strpos(a.phone_masked,input->>'search')>0)
      ORDER BY a.created_at DESC,a.id LIMIT page_size+1 OFFSET (page_no-1)*page_size
    ), numbered AS (SELECT found.*, row_number() OVER(ORDER BY created_at DESC,id) AS n FROM found)
    SELECT jsonb_build_object('page',page_no,'pageSize',page_size,'hasMore',count(*)>page_size,
      'rows',coalesce(jsonb_agg(to_jsonb(numbered)-'n'-'created_at' ORDER BY n) FILTER(WHERE n<=page_size),'[]'))
    INTO result FROM numbered;
    RETURN result;
  END IF;
  IF operation='options' THEN
    RETURN jsonb_build_object('roles',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM web_grantable_roles(actor_id) r),'[]'),
      'departments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'name',d.name) ORDER BY d.id) FROM sys_dept d WHERE d.deleted_at IS NULL),'[]'));
  END IF;

  choices := ARRAY(SELECT r.id FROM web_grantable_roles(actor_id) r);
  IF operation IN ('create','batchImport') THEN
    requested := ARRAY(SELECT jsonb_array_elements_text(input->'preset_role_ids'));
    IF cardinality(requested) NOT BETWEEN 1 AND 200 OR EXISTS(
      SELECT 1 FROM unnest(requested) r LEFT JOIN sys_role t ON t.id=r AND t.deleted_at IS NULL WHERE t.id IS NULL
    ) OR (input->>'dept_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sys_dept d WHERE d.id=input->>'dept_id' AND d.deleted_at IS NULL))
      OR (input->>'valid_from')::timestamptz >= (input->>'expires_at')::timestamptz THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF NOT (requested <@ choices) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF operation='batchImport' THEN
      IF jsonb_typeof(input->'rows') IS DISTINCT FROM 'array' OR jsonb_typeof(input->'errors') IS DISTINCT FROM 'array'
        OR jsonb_array_length(input->'rows')+jsonb_array_length(input->'errors') NOT BETWEEN 1 AND 500 THEN
        RAISE EXCEPTION 'INVALID_ARGUMENT';
      END IF;
      FOR candidate IN SELECT value FROM jsonb_array_elements(input->'rows') LOOP
        INSERT INTO sys_mp_allowlist(id,phone_hmac,phone_masked,preset_name,dept_id,valid_from,expires_at,active)
          VALUES(gen_random_uuid()::text,candidate->>'phone_hash',candidate->>'phone_masked',candidate->>'name',input->>'dept_id',
            (input->>'valid_from')::timestamptz,(input->>'expires_at')::timestamptz,true)
          ON CONFLICT(phone_hmac) DO NOTHING RETURNING * INTO entry;
        IF FOUND THEN
          INSERT INTO sys_mp_allowlist_role(id,allowlist_id,role_id)
            SELECT gen_random_uuid()::text,entry.id,r FROM unnest(requested) r;
          INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
            VALUES(gen_random_uuid()::text,actor_id,'allowlist.create',entry.id,jsonb_build_object('phone_masked',entry.phone_masked));
          imported := imported+1;
        END IF;
      END LOOP;
      result := jsonb_build_object('added',imported,'duplicates',jsonb_array_length(input->'rows')-imported);
      INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
        VALUES(gen_random_uuid()::text,actor_id,'allowlist.batchImport',gen_random_uuid()::text,
          result || jsonb_build_object('invalid',jsonb_array_length(input->'errors')));
      RETURN result || jsonb_build_object('errors',input->'errors');
    END IF;
    INSERT INTO sys_mp_allowlist(id,phone_hmac,phone_masked,preset_name,dept_id,valid_from,expires_at,active)
      VALUES(gen_random_uuid()::text,input->>'phone_hash',input->>'phone_masked',input->>'name',input->>'dept_id',
        (input->>'valid_from')::timestamptz,(input->>'expires_at')::timestamptz,true)
      ON CONFLICT(phone_hmac) DO NOTHING RETURNING * INTO entry;
    IF NOT FOUND THEN RAISE EXCEPTION 'ALREADY_EXISTS'; END IF;
    INSERT INTO sys_mp_allowlist_role(id,allowlist_id,role_id)
      SELECT gen_random_uuid()::text,entry.id,r FROM unnest(requested) r;
  ELSE
    SELECT * INTO entry FROM sys_mp_allowlist a WHERE a.id=input->>'id' AND a.version=(input->>'version')::integer
      AND a.deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    target_user := coalesce(entry.bound_user_id,entry.reserved_user_id);
    requested := ARRAY(SELECT role_id FROM sys_mp_allowlist_role WHERE allowlist_id=entry.id AND deleted_at IS NULL
      UNION SELECT role_id FROM sys_user_role WHERE user_id=target_user AND deleted_at IS NULL);
    IF NOT (requested <@ choices) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF target_user=actor_id AND 'super_admin'=ANY(requested) AND
      (operation<>'update' OR input->'active'='false'::jsonb OR (input->>'valid_from')::timestamptz>now()
        OR (input->>'expires_at')::timestamptz<=now() OR
        (input->'sync_user'='true'::jsonb AND input ? 'preset_role_ids' AND NOT ((input->'preset_role_ids') ? 'super_admin')))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF operation='revoke' THEN
      UPDATE sys_mp_allowlist SET active=false,version=version+1,updated_at=now() WHERE id=entry.id RETURNING * INTO entry;
    ELSIF operation='update' THEN
      IF NOT (input ?| ARRAY['active','name','dept_id','valid_from','expires_at','preset_role_ids']) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF input->>'dept_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sys_dept WHERE id=input->>'dept_id' AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF input ? 'preset_role_ids' THEN
        updated_roles := ARRAY(SELECT jsonb_array_elements_text(input->'preset_role_ids'));
        IF cardinality(updated_roles) NOT BETWEEN 1 AND 200 OR EXISTS(
          SELECT 1 FROM unnest(updated_roles) r LEFT JOIN sys_role t ON t.id=r AND t.deleted_at IS NULL WHERE t.id IS NULL
        ) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF NOT (updated_roles <@ choices) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        UPDATE sys_mp_allowlist_role SET deleted_at=now(),updated_at=now(),version=version+1
          WHERE allowlist_id=entry.id AND deleted_at IS NULL AND NOT (role_id=ANY(updated_roles));
        INSERT INTO sys_mp_allowlist_role(id,allowlist_id,role_id) SELECT gen_random_uuid()::text,entry.id,r FROM unnest(updated_roles) r
          ON CONFLICT(allowlist_id,role_id) DO UPDATE SET deleted_at=NULL,updated_at=now(),version=sys_mp_allowlist_role.version+1
          WHERE sys_mp_allowlist_role.deleted_at IS NOT NULL;
        IF target_user IS NOT NULL AND input->'sync_user'='true'::jsonb THEN
          UPDATE sys_user_role SET deleted_at=now(),updated_at=now(),version=version+1
            WHERE user_id=target_user AND deleted_at IS NULL AND NOT (role_id=ANY(updated_roles));
          INSERT INTO sys_user_role(id,user_id,role_id) SELECT gen_random_uuid()::text,target_user,r FROM unnest(updated_roles) r
            ON CONFLICT(user_id,role_id) DO UPDATE SET deleted_at=NULL,updated_at=now(),version=sys_user_role.version+1
            WHERE sys_user_role.deleted_at IS NOT NULL;
        END IF;
      END IF;
      UPDATE sys_mp_allowlist SET active=coalesce((input->>'active')::boolean,active),
        dept_id=CASE WHEN input ? 'dept_id' THEN input->>'dept_id' ELSE dept_id END,
        preset_name=CASE WHEN input ? 'name' THEN input->>'name' ELSE preset_name END,
        valid_from=CASE WHEN input ? 'valid_from' THEN (input->>'valid_from')::timestamptz ELSE valid_from END,
        expires_at=CASE WHEN input ? 'expires_at' THEN (input->>'expires_at')::timestamptz ELSE expires_at END,
        version=version+1,updated_at=now() WHERE id=entry.id RETURNING * INTO entry;
      IF entry.valid_from>=entry.expires_at THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF target_user IS NOT NULL AND input->'sync_user'='true'::jsonb AND input ? 'dept_id' THEN
        UPDATE sys_user SET dept_id=entry.dept_id WHERE id=target_user;
      END IF;
    ELSE
      IF operation='unbindWechat' AND entry.bound_user_id IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF operation='rebindPhone' THEN
        IF input->>'phone_hash'=entry.phone_hmac THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF EXISTS(SELECT 1 FROM sys_mp_allowlist WHERE phone_hmac=input->>'phone_hash') THEN RAISE EXCEPTION 'ALREADY_EXISTS'; END IF;
      END IF;
      UPDATE sys_mp_allowlist SET phone_hmac=coalesce(input->>'phone_hash',phone_hmac),
        phone_masked=coalesce(input->>'phone_masked',phone_masked),bound_user_id=NULL,reserved_user_id=target_user,
        version=version+1,updated_at=now() WHERE id=entry.id RETURNING * INTO entry;
      IF target_user IS NOT NULL THEN
        UPDATE sys_user_identity SET deleted_at=now(),version=version+1,updated_at=now()
          WHERE user_id=target_user AND provider LIKE 'wechat%' AND deleted_at IS NULL;
        UPDATE sys_user SET phone_hmac=entry.phone_hmac,phone_masked=entry.phone_masked,service_fields=service_fields-'proof'
          WHERE id=target_user;
      END IF;
    END IF;
    IF target_user IS NOT NULL THEN
      UPDATE sys_user SET token_version=token_version+1,version=version+1,updated_at=now() WHERE id=target_user;
      UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now() WHERE user_id=target_user AND revoked_at IS NULL;
    END IF;
  END IF;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid()::text,actor_id,
    'allowlist.'||operation,entry.id,jsonb_build_object('phone_masked',entry.phone_masked));
  RETURN jsonb_build_object('id',entry.id,'version',entry.version);
END;
$$;

REVOKE ALL ON FUNCTION senche.apply_allowlist_command(jsonb,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_web_allowlist_v1(workspace text,access_hash text,operation text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF operation IN ('list','options') THEN
    PERFORM pg_advisory_xact_lock_shared(78401103);
  ELSIF NOT pg_try_advisory_xact_lock(78401103) THEN
    RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH';
  END IF;
  RETURN apply_allowlist_command(web_session_actor(workspace,access_hash),operation,input);
END
$$;

CREATE FUNCTION senche.stage_claim_write(workspace text,actor text,op text,key text,fingerprint text)
RETURNS TABLE(replay boolean,result jsonb) LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE prior sys_idempotency_key%ROWTYPE;
BEGIN
  IF key IS NULL OR key !~ '^[A-Za-z0-9._:-]{1,128}$' THEN RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY'; END IF;
  IF fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  DELETE FROM sys_idempotency_key WHERE ctid IN (SELECT ctid FROM sys_idempotency_key WHERE expires_at<=clock_timestamp()
    ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED);
  INSERT INTO sys_idempotency_key(workspace_id,actor_id,operation,request_key,payload_digest,expires_at)
    VALUES(workspace,actor,op,key,fingerprint,clock_timestamp()+interval '24 hours')
    ON CONFLICT(workspace_id,actor_id,operation,request_key) DO UPDATE
    SET payload_digest=EXCLUDED.payload_digest,response=NULL,expires_at=EXCLUDED.expires_at
    WHERE sys_idempotency_key.expires_at<=clock_timestamp();
  IF FOUND THEN RETURN QUERY SELECT false,NULL::jsonb; RETURN; END IF;
  SELECT * INTO STRICT prior FROM sys_idempotency_key
    WHERE workspace_id=workspace AND actor_id=actor AND operation=op AND request_key=key;
  IF prior.payload_digest<>fingerprint THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
  RETURN QUERY SELECT true,prior.response;
END
$$;

CREATE FUNCTION senche.stage_record_write(workspace text,actor text,op text,key text,value jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  UPDATE sys_idempotency_key SET response=value
    WHERE workspace_id=workspace AND actor_id=actor AND operation=op AND request_key=key;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  RETURN value;
END
$$;
REVOKE ALL ON FUNCTION senche.stage_claim_write(text,text,text,text,text),senche.stage_record_write(text,text,text,text,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.senche_allowlist_command_v1(workspace text,access_hash text,operation text,input jsonb,request_key text,fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE actor jsonb; uid text; action text := 'allowlist.'||operation; receipt record; output jsonb;
BEGIN
  IF operation IN ('list','options') THEN
    PERFORM pg_advisory_xact_lock_shared(78401103);
  ELSE
    PERFORM pg_advisory_xact_lock(78401103);
  END IF;
  actor:=stage_actor_v1(workspace,access_hash,'web');
  IF operation IN ('list','options') THEN RETURN apply_allowlist_command(actor,operation,input); END IF;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(actor->'access') grant_row
    WHERE grant_row->>'id'='mp:allowlist:manage') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  uid:=actor#>>'{user,id}';
  SELECT * INTO STRICT receipt FROM stage_claim_write(workspace,uid,action,request_key,fingerprint);
  IF receipt.replay THEN RETURN receipt.result; END IF;
  output:=apply_allowlist_command(actor,operation,input);
  RETURN stage_record_write(workspace,uid,action,request_key,output);
END
$$;
REVOKE ALL ON FUNCTION public.senche_allowlist_command_v1(text,text,text,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_allowlist_command_v1(text,text,text,jsonb,text,text) TO service_role;

CREATE FUNCTION public.senche_stage_one_ready_v1(workspace text,required jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT jsonb_build_object('ready',workspace='65bfcd63b4754c74'
    AND EXISTS (SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=workspace)
    AND jsonb_typeof(required)='array' AND jsonb_array_length(required) BETWEEN 1 AND 256
    AND NOT EXISTS (
      SELECT FROM jsonb_array_elements(required) want
      WHERE NOT EXISTS (SELECT FROM schema_migration m WHERE m.name=want->>0 AND m.checksum=want->>1))
    AND NOT EXISTS (
      SELECT FROM unnest(ARRAY['public.senche_allowlist_command_v1(text,text,text,jsonb,text,text)',
         'public.senche_stage_auth_v1(text,text,jsonb)',
         'public.senche_stage_rbac_v1(text,text,text,text,jsonb,text,text)',
         'public.senche_mp_bridge_v1(text,text,text,text,text,text,text,text,uuid,bigint,bigint)',
         'public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text)',
         'public.senche_web_session_v1(text,text,text,text,text,text)']) rpc(signature)
      WHERE NOT coalesce(has_function_privilege('service_role',to_regprocedure(signature),'EXECUTE'),false)));
$$;
REVOKE ALL ON FUNCTION public.senche_stage_one_ready_v1(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_stage_one_ready_v1(text,jsonb) TO service_role;

-- Cloud platform default ACLs may include custom API roles. Keep only the owner
-- on private helpers and the dedicated service role on the two public RPCs.
DO $acl$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT p.oid::regprocedure AS fn,r.rolname FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(p.proacl) acl
    JOIN pg_roles r ON r.oid=acl.grantee
    WHERE p.oid IN ('senche.apply_allowlist_command(jsonb,text,jsonb)'::regprocedure,
      'senche.stage_claim_write(text,text,text,text,text)'::regprocedure,
      'senche.stage_record_write(text,text,text,text,jsonb)'::regprocedure,
      'public.senche_allowlist_command_v1(text,text,text,jsonb,text,text)'::regprocedure,
      'public.senche_stage_one_ready_v1(text,jsonb)'::regprocedure)
      AND acl.grantee<>p.proowner AND (n.nspname='senche' OR r.rolname<>'service_role')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',item.fn,item.rolname);
  END LOOP;
END
$acl$;
