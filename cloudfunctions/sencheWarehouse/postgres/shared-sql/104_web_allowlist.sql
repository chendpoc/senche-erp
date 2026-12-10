-- Match the existing RBAC delegation rule across web and mobile grants.
CREATE FUNCTION senche.web_grantable_roles(actor_id text)
RETURNS TABLE(id text,name text) LANGUAGE sql STABLE SECURITY INVOKER
SET search_path=pg_catalog,senche,pg_temp AS $$
  WITH actor_roles AS (
    SELECT r.id,r.data_scope,u.service_fields FROM sys_user u
    JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
    JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    WHERE u.id=actor_id AND u.status='active' AND u.deleted_at IS NULL
  ), grants AS (
    SELECT ar.id AS grant_role,ar.data_scope,m.id AS menu FROM actor_roles ar
    JOIN sys_role_menu rm ON rm.role_id=ar.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
    WHERE m.id <> 'sample:export:xlsx' OR ar.service_fields #> '{attributes,sampleExport}'='true'::jsonb
  )
  SELECT candidate.id,candidate.name FROM sys_role candidate WHERE candidate.deleted_at IS NULL AND (
    EXISTS(SELECT 1 FROM actor_roles WHERE actor_roles.id='super_admin') OR
    (candidate.id <> 'super_admin' AND NOT EXISTS(
      SELECT 1 FROM sys_role_menu wanted WHERE wanted.role_id=candidate.id AND wanted.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM grants g WHERE g.menu=wanted.menu_id AND
        (g.data_scope='ALL' OR (g.data_scope='SELF' AND candidate.data_scope='SELF')
         OR g.grant_role=candidate.id))
    )))
$$;
REVOKE ALL ON FUNCTION senche.web_grantable_roles(text) FROM PUBLIC;

CREATE FUNCTION public.senche_web_allowlist_v1(workspace text,access_hash text,operation text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  actor jsonb;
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
  IF operation NOT IN ('list','options') THEN
    IF NOT pg_try_advisory_xact_lock(78401103) THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  ELSE
    PERFORM pg_advisory_xact_lock_shared(78401103);
  END IF;
  actor := senche.web_session_actor(workspace,access_hash);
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
REVOKE ALL ON FUNCTION public.senche_web_allowlist_v1(text,text,text,jsonb) FROM PUBLIC;
DO $acl$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT r.rolname FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
    JOIN pg_roles r ON r.oid=a.grantee WHERE p.oid='public.senche_web_allowlist_v1(text,text,text,jsonb)'::regprocedure
      AND a.grantee<>p.proowner AND r.rolname<>'service_role'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.senche_web_allowlist_v1(text,text,text,jsonb) FROM %I',api_role);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.senche_web_allowlist_v1(text,text,text,jsonb) TO service_role;
  END IF;
END;
$acl$;
