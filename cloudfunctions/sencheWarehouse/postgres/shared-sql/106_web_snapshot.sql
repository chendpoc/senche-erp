-- Keep both client reads on the same visibility, fragment and workflow projection.
-- Only authenticated service-owned entry points can supply membership and grants.
CREATE FUNCTION senche.project_warehouse_read(member senche.sys_user, access_rows jsonb,
  identity_hash text, sample_id_filter text, scope_permission text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $projection$
DECLARE
  warehouse_wide boolean;
  bounded boolean;
  sample_ids text[];
  user_ids text[];
  type_ids text[];
  parcel_ids text[];
  core jsonb;
  fragments jsonb;
  workflow jsonb;
BEGIN
  SELECT bool_or(g.data_scope='ALL') INTO warehouse_wide
  FROM jsonb_to_recordset(access_rows) AS g(id text,data_scope text) WHERE g.id=scope_permission;
  IF warehouse_wide IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  bounded := NOT warehouse_wide OR sample_id_filter IS NOT NULL;
  WITH RECURSIVE grants AS (
    SELECT role_id AS id,data_scope,member.dept_id FROM jsonb_to_recordset(access_rows) AS grant_row(id text,role_id text,data_scope text)
    WHERE grant_row.id=scope_permission
  ), departments AS (
    SELECT d.id FROM sys_dept d JOIN grants g ON g.dept_id=d.id WHERE g.data_scope='DEPT_AND_CHILD' AND d.deleted_at IS NULL
    UNION SELECT d.id FROM sys_dept d JOIN departments p ON d.parent_id=p.id WHERE d.deleted_at IS NULL
  )
  SELECT coalesce(array_agg(s.id),'{}') INTO sample_ids FROM biz_sample s LEFT JOIN sys_user owner ON owner.id=s.owner_id AND owner.deleted_at IS NULL
  WHERE (sample_id_filter IS NULL OR s.id=sample_id_filter) AND (NOT bounded OR s.deleted_at IS NULL) AND (
    warehouse_wide OR (EXISTS(SELECT 1 FROM grants WHERE data_scope='SELF') AND
      (s.owner_id=member.id OR s.extra_data->>'submitterId'=member.id OR EXISTS(
        SELECT 1 FROM wf_instance i JOIN wf_task t ON t.instance_id=i.id WHERE i.sample_id=s.id
        AND (t.assignee_user_id=member.id OR (t.assignee_user_id IS NULL AND t.assignee_role_id IN (SELECT id FROM grants WHERE data_scope='SELF')))
        AND t.status IN ('active','pending','open','ready','needs_rework') AND t.deleted_at IS NULL
        AND i.status IN ('active','in_progress','running') AND i.deleted_at IS NULL)))
    OR owner.dept_id IN (SELECT dept_id FROM grants WHERE data_scope='DEPT')
    OR owner.dept_id IN (SELECT id FROM departments)
    OR EXISTS(SELECT 1 FROM grants g JOIN sys_role_data_scope ds ON ds.role_id=g.id AND ds.deleted_at IS NULL WHERE g.data_scope='CUSTOM' AND
      (ds.dept_id=owner.dept_id OR EXISTS(SELECT 1 FROM biz_sample_unit u JOIN biz_shelf sh ON sh.id=u.shelf_id AND sh.deleted_at IS NULL
        WHERE u.sample_id=s.id AND u.deleted_at IS NULL AND ds.shelf_id=sh.id)))
  );
  IF sample_id_filter IS NOT NULL AND cardinality(sample_ids)=0 THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT coalesce(array_agg(DISTINCT value),'{}') INTO user_ids FROM (
    SELECT member.id AS value UNION ALL SELECT actor_id FROM sys_audit_log WHERE deleted_at IS NULL AND
      (service_fields#>>'{attributes,sampleId}'=ANY(sample_ids) OR object_id=ANY(sample_ids))
    UNION ALL SELECT assignee_id FROM biz_sample_exception WHERE deleted_at IS NULL AND sample_id=ANY(sample_ids)
    UNION ALL SELECT unnest(ARRAY[s.owner_id,s.extra_data->>'submitterId',s.extra_data->>'deletedBy',s.extra_data->>'receivedBy',
      s.extra_data->>'receiverId',s.extra_data#>>'{onsiteWorkflow,receipt,actorId}',s.extra_data#>>'{onsiteWorkflow,stock,actorId}'])
      FROM biz_sample s WHERE s.id=ANY(sample_ids)
    UNION ALL (SELECT id FROM sys_user WHERE deleted_at IS NULL AND status='active' AND service_fields#>>'{attributes,role}'='admin' ORDER BY sort_order,id LIMIT 1)
  ) referenced WHERE value IS NOT NULL;
  SELECT coalesce(array_agg(DISTINCT extra_data->>'typeId'),'{}') INTO type_ids FROM biz_sample WHERE id=ANY(sample_ids);
  SELECT coalesce(array_agg(DISTINCT value),'{}') INTO parcel_ids FROM (
    SELECT extra_data->>'parcelId' AS value FROM biz_sample WHERE id=ANY(sample_ids)
    UNION ALL SELECT service_fields#>>'{attributes,parcelId}' FROM biz_sample_exception WHERE deleted_at IS NULL AND sample_id=ANY(sample_ids)
  ) related WHERE value IS NOT NULL;

  SELECT jsonb_build_object(
    'sys_user',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,name,status,phone_hmac,phone_masked FROM sys_user WHERE (NOT bounded OR id=ANY(user_ids)) AND NOT (id='system-bootstrap' AND status='disabled' AND service_fields='{}')) items),'[]'::jsonb),
    'sys_user_identity',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,user_id,openid,provider FROM sys_user_identity WHERE deleted_at IS NULL AND provider='wechat_openid_sha256' AND (NOT bounded OR openid=identity_hash)) items),'[]'::jsonb),
    'sys_mp_allowlist',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,phone_hmac,phone_masked,active,bound_user_id FROM sys_mp_allowlist WHERE deleted_at IS NULL AND (NOT bounded OR phone_hmac IN (SELECT phone_hmac FROM sys_user WHERE id=ANY(user_ids)))) items),'[]'::jsonb),
    'biz_category',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,name,parent_id FROM biz_category WHERE deleted_at IS NULL) items),'[]'::jsonb),
    'biz_shelf',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,name,code,area FROM biz_shelf WHERE true) items),'[]'::jsonb),
    'biz_sample',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,name,code,status,warehouse_status,owner_id,category_id,supplier,brand,delivery_mode,extra_data FROM biz_sample WHERE id=ANY(sample_ids)) items),'[]'::jsonb),
    'biz_sample_unit',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,sample_id,shelf_id,status FROM biz_sample_unit WHERE deleted_at IS NULL AND (NOT bounded OR sample_id=ANY(sample_ids))) items),'[]'::jsonb),
    'biz_sample_attachment',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,sample_id,file_id,metadata FROM biz_sample_attachment WHERE deleted_at IS NULL AND (NOT bounded OR sample_id=ANY(sample_ids))) items),'[]'::jsonb),
    'biz_sample_exception',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,sample_id,assignee_id,status,note FROM biz_sample_exception WHERE deleted_at IS NULL AND (NOT bounded OR sample_id=ANY(sample_ids))) items),'[]'::jsonb),
    'sys_audit_log',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT id,version,service_fields,sort_order,deleted_at,actor_id,action,object_id,detail FROM sys_audit_log WHERE deleted_at IS NULL AND (NOT bounded OR object_id=ANY(sample_ids) OR service_fields#>>'{attributes,sampleId}'=ANY(sample_ids))) items),'[]'::jsonb)
  ) INTO core;
  IF sample_id_filter IS NOT NULL THEN
    SELECT coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT f.* FROM gateway_warehouse_fragment f
    WHERE (f.path IN ('["state","version"]','["state","sensitiveLocked"]','["state","presentationMode"]') AND f.entry='')
       OR (f.path='["root","sampleQrTokens"]' AND f.entry='/' || sample_id_filter)
       OR (f.path='["state","types"]' AND f.entry='/' || coalesce(type_ids[1],''))
       OR (f.path IN ('["state","arrivals"]','["state","receipts"]') AND f.entry<>'' AND f.body->>'sampleId'=sample_id_filter)
       OR (f.path='["state","parcels"]' AND (substring(f.entry from 2)=ANY(parcel_ids::text[])
         OR f.entry IN (SELECT '/' || (a.body->>'parcelId') FROM gateway_warehouse_fragment a
            WHERE a.path='["state","arrivals"]' AND a.entry<>'' AND a.body->>'sampleId'=sample_id_filter)))
    ORDER BY f.path, f.position, f.entry) items),'[]'::jsonb) INTO fragments;
  ELSIF bounded THEN
    SELECT coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT path,entry,body,position,version FROM gateway_warehouse_fragment f
    WHERE (entry='' AND path IN ('["state","sequence"]','["state","logSequence"]','["state","version"]',
      '["state","sensitiveLocked"]','["state","presentationMode"]','["state","categoryNodes"]'))
      OR (path IN ('["state","numberPrefixes"]','["root","onsiteRelease"]'))
      OR (path IN ('["state","types"]','["state","parcels"]','["state","receipts"]','["state","arrivals"]',
        '["state","commands"]','["root","detailReceipts"]','["root","createRequests"]','["root","sampleQrTokens"]')
        AND (entry='' OR
          (path='["state","types"]' AND (substring(entry from 2)=ANY(type_ids::text[]) OR body->>'ownerId'=member.id OR body->>'visibility'='public')) OR
          (path='["state","parcels"]' AND (substring(entry from 2)=ANY(parcel_ids::text[]) OR entry IN (
            SELECT '/' || (a.body->>'parcelId') FROM gateway_warehouse_fragment a WHERE
            a.path='["state","arrivals"]' AND a.entry<>'' AND a.body->>'sampleId'=ANY(sample_ids::text[])))) OR
          (path IN ('["state","arrivals"]','["state","receipts"]') AND body->>'sampleId'=ANY(sample_ids::text[])) OR
          (path='["state","commands"]' AND starts_with(entry,'/' || member.id || ':') AND
            NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(body->'result')='array' THEN body->'result' ELSE '[]' END) item
              WHERE NOT coalesce(item->>'id'=ANY(sample_ids::text[]),false))) OR
          (path='["root","createRequests"]' AND starts_with(entry,'/' || member.id || ':') AND (body->>'id' IS NULL OR body->>'id'=ANY(sample_ids::text[]))) OR
          (path='["root","detailReceipts"]' AND starts_with(entry,'/' || identity_hash || ':')) OR
          (path='["root","sampleQrTokens"]' AND substring(entry from 2)=ANY(sample_ids::text[]))))
    ORDER BY path,position,entry) items),'[]'::jsonb) INTO fragments;
  ELSE
    SELECT coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT path,entry,position,body,version FROM gateway_warehouse_fragment WHERE path<>'["root","webAccess"]' ORDER BY path,entry) items),'[]'::jsonb) INTO fragments;
  END IF;

  WITH RECURSIVE instances AS (
    SELECT id,sample_id,state,current_node_key,status,definition_version_id AS version_id FROM wf_instance
    WHERE configured_flow AND deleted_at IS NULL AND sample_id=ANY(sample_ids)
  ), versions AS (SELECT id,definition_id,snapshot AS graph FROM wf_definition_version WHERE id IN (SELECT version_id FROM instances)),
  samples AS (SELECT s.*,u.name AS owner_name,u.phone_masked AS buyer_phone FROM biz_sample s
    LEFT JOIN sys_user u ON u.id=s.owner_id WHERE s.id IN (SELECT sample_id FROM instances)),
  ancestors(root,id,parent_id,name) AS (
    SELECT id,id,parent_id,name FROM biz_category WHERE id IN (SELECT category_id FROM samples)
    UNION SELECT a.root,c.id,c.parent_id,c.name FROM ancestors a JOIN biz_category c ON c.id=a.parent_id
  )
  SELECT jsonb_build_object(
    'instances',coalesce((SELECT jsonb_agg(to_jsonb(i)) FROM instances i),'[]'),
    'versions',coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM versions v),'[]'),
    'forms',coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'snapshot',f.snapshot)) FROM wf_form_version f WHERE f.id IN
      (SELECT node->>'form_version_id' FROM versions v CROSS JOIN LATERAL jsonb_array_elements(v.graph->'nodes') node)),'[]'),
    'samples',coalesce((SELECT jsonb_agg(to_jsonb(s)) FROM samples s),'[]'),
    'tasks',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY node_id) FROM
      (SELECT id,instance_id,node_id,status,assignee_user_id,assignee_role_id FROM wf_task WHERE instance_id IN (SELECT id FROM instances)
       AND deleted_at IS NULL AND status IN ('active','ready','needs_rework')) t),'[]'),
    'categoryPaths',coalesce((SELECT jsonb_agg(jsonb_build_array(p.root,p.names)) FROM
      (SELECT root,array_agg(name) AS names FROM ancestors GROUP BY root) p),'[]')
  ) INTO workflow;
  RETURN jsonb_build_object('core',core,'fragments',fragments,'workflow',workflow,'bounded',bounded,
    'userId',member.id,'access',access_rows,'identity',identity_hash);
END
$projection$;
REVOKE ALL ON FUNCTION senche.project_warehouse_read(senche.sys_user,jsonb,text,text,text) FROM PUBLIC, anon, authenticated, service_role;

-- STABLE pins validation and all projected rows to the calling statement's snapshot.
CREATE FUNCTION senche.project_mp_warehouse(workspace text, identity_hash text, access_hash text, sample_id_filter text, scope_permission text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  member sys_user%rowtype;
  admission sys_mp_allowlist%rowtype;
  ticket sys_user_access_token%rowtype;
  access_rows jsonb;
BEGIN
  IF workspace IS DISTINCT FROM '65bfcd63b4754c74' OR NOT EXISTS(SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=workspace)
  THEN RAISE EXCEPTION 'TARGET'; END IF;
  IF coalesce(identity_hash,'') !~ '^[0-9a-f]{64}$' OR coalesce(access_hash,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO ticket FROM sys_user_access_token WHERE token_digest=access_hash AND client_scope='miniprogram'
    AND identity_digest=identity_hash AND revoked_at IS NULL AND deleted_at IS NULL AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO member FROM sys_user WHERE id=ticket.user_id AND status='active' AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF member.token_version<>ticket.token_version OR NOT EXISTS(SELECT 1 FROM sys_user_identity WHERE user_id=member.id AND
    provider='wechat_openid_sha256' AND openid=identity_hash AND deleted_at IS NULL) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF member.phone_hmac IS NULL THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;
  SELECT * INTO admission FROM sys_mp_allowlist WHERE phone_hmac=member.phone_hmac;
  IF NOT FOUND THEN RAISE EXCEPTION 'ALLOWLIST_NOT_FOUND'; END IF;
  IF NOT admission.active OR admission.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF admission.valid_from>clock_timestamp() OR admission.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'ALLOWLIST_EXPIRED'; END IF;
  IF admission.bound_user_id IS DISTINCT FROM member.id OR member.service_fields#>'{proof,verified}' IS DISTINCT FROM 'true'::jsonb
     OR member.service_fields#>>'{proof,identity}' IS DISTINCT FROM identity_hash THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;

  SELECT jsonb_agg(to_jsonb(e) ORDER BY id,role_id) INTO access_rows FROM (
    SELECT m.id,m.name,m.type,m.parent_id,m.client_scope,r.id AS role_id,r.data_scope
    FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL JOIN sys_menu m ON m.id=rm.menu_id
    AND m.deleted_at IS NULL AND m.client_scope IN ('both','miniprogram')
    WHERE ur.user_id=member.id AND ur.deleted_at IS NULL AND (m.id<>'sample:export:xlsx' OR member.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
  ) e;
  RETURN project_warehouse_read(member,access_rows,identity_hash,sample_id_filter,scope_permission);
END
$body$;

REVOKE ALL ON FUNCTION senche.project_mp_warehouse(text,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.senche_mp_read_v1(workspace text, identity_hash text, access_hash text, sample_id_filter text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $read$
  SELECT senche.project_mp_warehouse(workspace, identity_hash, access_hash, sample_id_filter, 'sample:list:view');
$read$;

CREATE FUNCTION public.senche_web_snapshot_v1(workspace text, access_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $web$
DECLARE
  actor jsonb;
  member sys_user%ROWTYPE;
BEGIN
  actor := web_session_actor(workspace,access_hash);
  SELECT * INTO STRICT member FROM sys_user WHERE id=actor#>>'{user,id}';
  RETURN project_warehouse_read(member,actor->'access',member.service_fields#>>'{proof,identity}',NULL,'sample:list:view');
END
$web$;
REVOKE ALL ON FUNCTION public.senche_web_snapshot_v1(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.senche_web_snapshot_v1(text,text) TO service_role;
