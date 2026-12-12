-- Keep the public gateway restricted to governance commands. Listing uses a
-- per-resource projection; password digests, proof metadata and tokens stay private.
CREATE FUNCTION senche.stage_rbac_rows(resource text) RETURNS SETOF jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,senche,pg_temp AS $rows$
  SELECT to_jsonb(d) FROM (SELECT id,version,name,parent_id,head_user_id FROM sys_dept WHERE resource='departments' AND deleted_at IS NULL) d
  UNION ALL SELECT to_jsonb(m) FROM (SELECT id,version,name,parent_id,type,client_scope FROM sys_menu WHERE resource='menus' AND deleted_at IS NULL) m
  UNION ALL SELECT to_jsonb(u) FROM (SELECT id,version,name,status,username,dept_id,phone_masked,
    ARRAY(SELECT role_id FROM sys_user_role WHERE user_id=s.id AND deleted_at IS NULL ORDER BY role_id) role_ids
    FROM sys_user s WHERE resource='users' AND deleted_at IS NULL) u
  UNION ALL SELECT to_jsonb(r) FROM (SELECT id,version,name,data_scope,
    ARRAY(SELECT menu_id FROM sys_role_menu WHERE role_id=s.id AND deleted_at IS NULL ORDER BY menu_id) menu_ids,
    ARRAY(SELECT dept_id FROM sys_role_data_scope WHERE role_id=s.id AND deleted_at IS NULL AND dept_id IS NOT NULL ORDER BY dept_id) dept_ids,
    ARRAY(SELECT shelf_id FROM sys_role_data_scope WHERE role_id=s.id AND deleted_at IS NULL AND shelf_id IS NOT NULL ORDER BY shelf_id) shelf_ids,
    ARRAY(SELECT category_id FROM sys_role_data_scope WHERE role_id=s.id AND deleted_at IS NULL AND category_id IS NOT NULL ORDER BY category_id) category_ids,
    ARRAY(SELECT workspace_id FROM sys_role_data_scope WHERE role_id=s.id AND deleted_at IS NULL AND workspace_id IS NOT NULL ORDER BY workspace_id) workspace_ids
    FROM sys_role s WHERE resource='roles' AND deleted_at IS NULL) r;
$rows$;
CREATE FUNCTION senche.stage_delegable_menus(actor_id text,scope_name text,unchanged_role text)
RETURNS TABLE(id text,name text) LANGUAGE sql STABLE SET search_path=pg_catalog,senche,pg_temp AS $grants$
  SELECT DISTINCT m.id,m.name FROM sys_user u JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
    JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL WHERE u.id=actor_id AND u.status='active' AND u.deleted_at IS NULL
      AND (r.data_scope='ALL' OR (r.data_scope='SELF' AND scope_name='SELF') OR r.id=unchanged_role)
      AND (m.id<>'sample:export:xlsx' OR u.service_fields#>'{attributes,sampleExport}'='true'::jsonb);
$grants$;

CREATE FUNCTION public.senche_stage_rbac_v1(workspace text,access_hash text,resource text,operation text,input jsonb,
  request_key text,fingerprint text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $govern$
DECLARE
  actor jsonb; uid text; root boolean; permission text; target text; action text;
  entity text; key_id text; current_row jsonb; version_wanted integer; new_version integer;
  allowed_fields text[]; output jsonb; receipt record; is_new boolean := operation='create';
  desired_scope text; role_menus text[]; allowed_roles text[]; applied_roles text[];
  page_no integer; page_size integer; col text; ref_table text; link_key text;
  refs text[]; cnt integer; would_cycle boolean; affected_users text[]; parent text;
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR resource IS NULL OR operation IS NULL
    OR resource NOT IN ('users','departments','menus','roles') OR operation NOT IN ('list','options','create','update','delete','resetPassword')
    OR (operation='options' AND resource<>'roles') OR (operation='resetPassword' AND resource<>'users') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  entity := CASE resource WHEN 'users' THEN 'sys_user' WHEN 'departments' THEN 'sys_dept' WHEN 'roles' THEN 'sys_role' ELSE 'sys_menu' END;
  permission := CASE resource WHEN 'roles' THEN 'sys:role:manage' WHEN 'menus' THEN 'sys:menu:manage' ELSE 'sys:user:manage' END;
  IF operation IN ('list','options') THEN PERFORM pg_advisory_xact_lock_shared(78401103);
  ELSE PERFORM pg_advisory_xact_lock(78401103); END IF;
  actor:=stage_actor_v1(workspace,access_hash,'web');
  uid:=actor#>>'{user,id}';
  IF uid IS NULL OR NOT EXISTS(SELECT FROM jsonb_array_elements(actor->'access') g WHERE g->>'id'=permission) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  root:=EXISTS(SELECT FROM jsonb_array_elements(actor->'access') g WHERE g->>'role_id'='super_admin');
  IF operation='list' THEN
    page_no:=coalesce((input->>'page')::integer,1); page_size:=coalesce((input->>'pageSize')::integer,50);
    IF page_no NOT BETWEEN 1 AND 100000 OR page_size NOT BETWEEN 1 AND 200 OR input-ARRAY['page','pageSize']<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    WITH found AS (SELECT j FROM stage_rbac_rows(resource) j ORDER BY j->>'id' LIMIT page_size+1 OFFSET (page_no-1)*page_size),
    numbered AS (SELECT j,row_number() OVER(ORDER BY j->>'id') n FROM found)
    SELECT jsonb_build_object('rows',coalesce(jsonb_agg(j ORDER BY n) FILTER(WHERE n<=page_size),'[]'),'page',page_no,'pageSize',page_size,'hasMore',count(*)>page_size)
      INTO output FROM numbered;
    RETURN output;
  END IF;
  allowed_roles:=ARRAY(SELECT r.id FROM web_grantable_roles(uid) r);
  IF operation='options' THEN
    target:=input->>'roleId';
    IF input-'roleId'<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF target IS NOT NULL AND (target='super_admin' OR NOT(target=ANY(allowed_roles))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT r.data_scope INTO desired_scope FROM sys_role r WHERE r.id=target AND r.deleted_at IS NULL;
    RETURN jsonb_build_object('menus',CASE WHEN root THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY id),'[]') FROM sys_menu WHERE deleted_at IS NULL)
      ELSE (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY id),'[]') FROM stage_delegable_menus(uid,coalesce(desired_scope,'SELF'),target) m) END,
      'departments',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY id),'[]') FROM sys_dept WHERE root AND deleted_at IS NULL),
      'shelves',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY id),'[]') FROM biz_shelf WHERE root AND deleted_at IS NULL),
      'categories',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY id),'[]') FROM biz_category WHERE root AND deleted_at IS NULL),
      'workspaces',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',workspace_id)),'[]') FROM gateway_workspace WHERE root AND singleton),'canSetScope',root);
  END IF;
  action:='rbac.'||resource||'.'||operation;
  SELECT * INTO STRICT receipt FROM stage_claim_write(workspace,uid,action,request_key,fingerprint);
  IF receipt.replay THEN RETURN receipt.result; END IF;
  key_id:=CASE WHEN is_new THEN coalesce(input->>'id',gen_random_uuid()::text) ELSE input->>'id' END;
  IF key_id IS NULL OR key_id !~ '^[a-zA-Z0-9_.:/-]{1,128}$' OR (NOT is_new AND coalesce((input->>'version')::integer,0)<1) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  version_wanted:=(input->>'version')::integer;
  IF NOT is_new THEN
    EXECUTE format('SELECT to_jsonb(s) FROM %I s WHERE s.id=$1 AND s.version=$2 AND s.deleted_at IS NULL FOR UPDATE',entity)
      INTO current_row USING key_id,version_wanted;
    IF current_row IS NULL THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  END IF;
  IF resource='roles' AND (key_id='super_admin' OR (NOT root AND NOT is_new AND NOT(key_id=ANY(allowed_roles)))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF resource='menus' AND NOT root AND NOT is_new AND NOT EXISTS(SELECT FROM jsonb_array_elements(actor->'access') g WHERE g->>'id'=key_id)
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF resource='users' AND NOT is_new THEN
    applied_roles:=ARRAY(SELECT role_id FROM sys_user_role WHERE user_id=key_id AND deleted_at IS NULL);
    IF NOT(applied_roles <@ allowed_roles) OR (key_id=uid AND root AND (operation='delete' OR input->>'status'='disabled' OR
      (input?'role_ids' AND NOT ((input->'role_ids')?'super_admin')))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;
  allowed_fields:=CASE WHEN operation='delete' THEN ARRAY['id','version'] WHEN operation='resetPassword' THEN ARRAY['id','version','password_hash'] ELSE
    (CASE resource WHEN 'users' THEN ARRAY['id','name','dept_id','role_ids','status','username']
      WHEN 'roles' THEN ARRAY['id','name','data_scope','menu_ids','dept_ids','shelf_ids','category_ids','workspace_ids']
      WHEN 'departments' THEN ARRAY['id','name','parent_id','head_user_id'] ELSE ARRAY['id','name','parent_id','type','client_scope'] END)
      || (CASE WHEN NOT is_new THEN ARRAY['version'] WHEN resource='users' THEN ARRAY['password_hash'] ELSE ARRAY[]::text[] END) END;
  IF input-allowed_fields <> '{}' OR (operation='update' AND input-ARRAY['id','version']='{}') OR
    (input?'name' AND (length(input->>'name') NOT BETWEEN 1 AND 80 OR input->>'name'~'1[3-9][0-9]{9}')) OR
    (input?'password_hash' AND coalesce(input->>'password_hash','') !~ '^scrypt1\$[0-9a-f]{32}\$[0-9a-f]{128}$') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF is_new AND NOT(input ?& CASE resource WHEN 'users' THEN ARRAY['name','status','role_ids','dept_id']
    WHEN 'roles' THEN ARRAY['name','data_scope','menu_ids'] WHEN 'departments' THEN ARRAY['name','parent_id']
    ELSE ARRAY['name','type','parent_id','client_scope'] END) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF resource='roles' THEN
    affected_users:=ARRAY(SELECT user_id FROM sys_user_role WHERE role_id=key_id AND deleted_at IS NULL);
  ELSIF resource='users' THEN affected_users:=ARRAY[key_id]; END IF;
  IF operation='delete' THEN
    IF resource='departments' AND (key_id='root' OR EXISTS(SELECT FROM sys_user WHERE dept_id=key_id AND deleted_at IS NULL
      UNION ALL SELECT FROM sys_dept WHERE parent_id=key_id AND deleted_at IS NULL UNION ALL SELECT FROM sys_mp_allowlist WHERE dept_id=key_id AND deleted_at IS NULL
      UNION ALL SELECT FROM sys_role_data_scope WHERE dept_id=key_id AND deleted_at IS NULL)) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF resource='menus' AND EXISTS(SELECT FROM sys_menu WHERE parent_id=key_id AND deleted_at IS NULL) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    EXECUTE format('UPDATE %I SET deleted_at=now(),updated_at=now(),version=version+1 WHERE id=$1 RETURNING version',entity) INTO new_version USING key_id;
  ELSIF operation='resetPassword' THEN
    IF NOT(input?'password_hash') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    UPDATE sys_user SET password_hash=input->>'password_hash',updated_at=now(),version=version+1 WHERE id=key_id RETURNING version INTO new_version;
  ELSE
    IF resource IN ('menus','departments') THEN
      parent:=input->>'parent_id';
      IF parent IS NOT NULL THEN
        EXECUTE format('WITH RECURSIVE lineage(id,parent_id) AS (SELECT id,parent_id FROM %1$I WHERE id=$1 AND deleted_at IS NULL UNION SELECT p.id,p.parent_id FROM %1$I p JOIN lineage d ON p.id=d.parent_id) SELECT NOT EXISTS(SELECT FROM lineage) OR EXISTS(SELECT FROM lineage WHERE id=$2)',entity)
          INTO would_cycle USING parent,key_id;
        IF would_cycle OR (resource='departments' AND key_id='root') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      END IF;
      IF resource='departments' AND input->>'head_user_id' IS NOT NULL AND NOT EXISTS(SELECT FROM sys_user WHERE id=input->>'head_user_id' AND deleted_at IS NULL AND status='active')
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
    IF resource='roles' THEN
      desired_scope := coalesce(input->>'data_scope',current_row->>'data_scope');
      role_menus:=CASE WHEN input?'menu_ids' THEN ARRAY(SELECT jsonb_array_elements_text(input->'menu_ids'))
        ELSE ARRAY(SELECT menu_id FROM sys_role_menu WHERE role_id=key_id AND deleted_at IS NULL) END;
      IF NOT root AND ((desired_scope<>'SELF' AND desired_scope IS DISTINCT FROM current_row->>'data_scope') OR
        NOT(role_menus <@ ARRAY(SELECT m.id FROM stage_delegable_menus(uid,desired_scope,CASE WHEN desired_scope=current_row->>'data_scope' THEN key_id END) m)) OR
        (desired_scope='CUSTOM' AND input ?| ARRAY['dept_ids','shelf_ids','category_ids','workspace_ids'])) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF NOT(role_menus <@ ARRAY(SELECT id FROM sys_menu WHERE deleted_at IS NULL)) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF is_new THEN INSERT INTO sys_role(id,name,data_scope) VALUES(key_id,input->>'name',desired_scope) RETURNING version INTO new_version;
      ELSE UPDATE sys_role SET name=coalesce(input->>'name',name),data_scope=desired_scope,version=version+1,updated_at=now() WHERE id=key_id RETURNING version INTO new_version; END IF;
      IF input?'menu_ids' THEN
        UPDATE sys_role_menu SET deleted_at=now(),updated_at=now(),version=version+1 WHERE role_id=key_id AND deleted_at IS NULL AND NOT(menu_id=ANY(role_menus));
        INSERT INTO sys_role_menu(id,role_id,menu_id) SELECT gen_random_uuid()::text,key_id,v FROM unnest(role_menus) v
          ON CONFLICT(role_id,menu_id) DO UPDATE SET deleted_at=NULL,version=sys_role_menu.version+1,updated_at=now() WHERE sys_role_menu.deleted_at IS NOT NULL;
      END IF;
      FOR link_key,col,ref_table IN SELECT * FROM (VALUES ('dept_ids','dept_id','sys_dept'),('shelf_ids','shelf_id','biz_shelf'),
          ('category_ids','category_id','biz_category'),('workspace_ids','workspace_id','gateway_workspace')) AS x(k,c,t) LOOP
        IF NOT (input?link_key) AND (desired_scope='CUSTOM' OR NOT(input?'data_scope')) THEN CONTINUE; END IF;
        refs:=ARRAY(SELECT jsonb_array_elements_text(input->link_key));
        IF cardinality(refs)>0 THEN
          IF desired_scope<>'CUSTOM' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
          IF NOT root THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
          IF col='workspace_id' THEN SELECT count(*) INTO cnt FROM gateway_workspace WHERE singleton AND workspace_id=ANY(refs);
          ELSE EXECUTE format('SELECT count(*) FROM %I WHERE deleted_at IS NULL AND id=ANY($1)',ref_table) INTO cnt USING refs; END IF;
          IF cnt<>cardinality(refs) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        END IF;
        EXECUTE format('DELETE FROM sys_role_data_scope WHERE role_id=$1 AND %I IS NOT NULL',col) USING key_id;
        EXECUTE format('INSERT INTO sys_role_data_scope(id,role_id,%I) SELECT gen_random_uuid()::text,$1,v FROM unnest($2::text[]) v',col) USING key_id,refs;
      END LOOP;
    ELSIF resource='users' THEN
      IF input->>'dept_id' IS NOT NULL AND NOT EXISTS(SELECT FROM sys_dept WHERE id=input->>'dept_id' AND deleted_at IS NULL) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      applied_roles:=ARRAY(SELECT jsonb_array_elements_text(input->'role_ids'));
      IF NOT(applied_roles <@ allowed_roles) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF is_new THEN
        INSERT INTO sys_user(id,name,status,dept_id,username,password_hash) VALUES(key_id,input->>'name',input->>'status',input->>'dept_id',input->>'username',input->>'password_hash') RETURNING version INTO new_version;
      ELSE UPDATE sys_user SET name=coalesce(input->>'name',name),status=coalesce(input->>'status',status),
        dept_id=CASE WHEN input?'dept_id' THEN input->>'dept_id' ELSE dept_id END,username=CASE WHEN input?'username' THEN input->>'username' ELSE username END,
        updated_at=now(),version=version+1 WHERE id=key_id RETURNING version INTO new_version; END IF;
      IF input?'role_ids' THEN
        UPDATE sys_user_role SET deleted_at=now(),updated_at=now(),version=version+1 WHERE user_id=key_id AND deleted_at IS NULL AND NOT(role_id=ANY(applied_roles));
        INSERT INTO sys_user_role(id,user_id,role_id) SELECT gen_random_uuid()::text,key_id,v FROM unnest(applied_roles) v
          ON CONFLICT(user_id,role_id) DO UPDATE SET deleted_at=NULL,updated_at=now(),version=sys_user_role.version+1 WHERE sys_user_role.deleted_at IS NOT NULL;
      END IF;
    ELSIF resource='menus' THEN
      IF is_new THEN INSERT INTO sys_menu(id,name,parent_id,type,client_scope) VALUES(key_id,input->>'name',parent,input->>'type',input->>'client_scope') RETURNING version INTO new_version;
      ELSE UPDATE sys_menu SET name=coalesce(input->>'name',name),parent_id=CASE WHEN input?'parent_id' THEN parent ELSE parent_id END,
        type=coalesce(input->>'type',type),client_scope=coalesce(input->>'client_scope',client_scope),updated_at=now(),version=version+1 WHERE id=key_id RETURNING version INTO new_version; END IF;
    ELSE
      IF is_new THEN INSERT INTO sys_dept(id,name,parent_id,head_user_id) VALUES(key_id,input->>'name',parent,input->>'head_user_id') RETURNING version INTO new_version;
      ELSE UPDATE sys_dept SET name=coalesce(input->>'name',name),parent_id=CASE WHEN input?'parent_id' THEN parent ELSE parent_id END,
        head_user_id=CASE WHEN input?'head_user_id' THEN input->>'head_user_id' ELSE head_user_id END,
        updated_at=now(),version=version+1 WHERE id=key_id RETURNING version INTO new_version; END IF;
    END IF;
  END IF;
  IF NOT is_new AND affected_users IS NOT NULL THEN
    UPDATE sys_user SET token_version=token_version+1,version=version+1,updated_at=now() WHERE id=ANY(affected_users);
    UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now() WHERE user_id=ANY(affected_users) AND revoked_at IS NULL;
    IF resource='users' THEN new_version:=new_version+1; END IF;
  END IF;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id) VALUES(gen_random_uuid()::text,uid,action,key_id);
  RETURN stage_record_write(workspace,uid,action,request_key,jsonb_build_object('id',key_id,'version',new_version));
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'ALREADY_EXISTS';
  WHEN foreign_key_violation OR check_violation OR not_null_violation OR invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END
$govern$;
REVOKE ALL ON FUNCTION senche.stage_rbac_rows(text),senche.stage_delegable_menus(text,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.senche_stage_rbac_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_stage_rbac_v1(text,text,text,text,jsonb,text,text) TO service_role;
-- Platform default grants can include named roles besides the standard API roles.
DO $acl$
DECLARE item record;
BEGIN
  FOR item IN SELECT DISTINCT p.oid::regprocedure fn,r.rolname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid=a.grantee WHERE p.oid IN(
      'senche.stage_rbac_rows(text)'::regprocedure,'senche.stage_delegable_menus(text,text,text)'::regprocedure,
      'public.senche_stage_rbac_v1(text,text,text,text,jsonb,text,text)'::regprocedure)
      AND a.grantee<>p.proowner AND (n.nspname='senche' OR r.rolname<>'service_role')
    LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',item.fn,item.rolname); END LOOP;
END
$acl$;
