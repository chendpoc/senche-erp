SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Use the latest task per node, including completed tasks. A return starts a fresh round.
CREATE FUNCTION flow_bound_rows(instance_key text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY revision DESC),'[]') FROM (
    SELECT t.id task_id,t.node_id,f.id form_id,f.snapshot,x.id AS submission_id,x.revision,x.action_type,x.values_json,
      x.field_diffs,x.actor_id,u.name actor_name,x.created_at
    FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
    CROSS JOIN LATERAL jsonb_array_elements(n->'form_bindings') b
    JOIN wf_form_version f ON f.id=b->>'form_version_id'
    JOIN LATERAL (SELECT id,node_id FROM wf_task WHERE instance_id=i.id AND node_id=n->>'node_key'
      AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1) t ON true
    LEFT JOIN wf_bound_submission x ON x.task_id=t.id AND x.form_version_id=f.id
    LEFT JOIN sys_user u ON u.id=x.actor_id WHERE i.id=instance_key
  ) r
$$;

-- Recover current values from immutable submissions. The standard template shares decisions across nodes.
CREATE FUNCTION selection_form_values(instance_key text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(scope,fields),'{}') FROM (
    SELECT CASE WHEN x.form_version_id='standard-sample-form/1' THEN '$standard' ELSE t.node_id END scope,
      jsonb_object_agg(k.key,k.value ORDER BY x.sample_version,x.id) fields
    FROM wf_task t JOIN wf_form_submission x ON x.task_id=t.id
    CROSS JOIN LATERAL jsonb_each(x.values_json) k
    WHERE t.instance_id=instance_key AND x.deleted_at IS NULL AND t.deleted_at IS NULL
      AND (x.form_version_id='standard-sample-form/1' OR t.id=(
        SELECT id FROM wf_task WHERE instance_id=instance_key AND node_id=t.node_id AND deleted_at IS NULL
        ORDER BY created_at DESC,id DESC LIMIT 1))
      AND x.action_type NOT IN ('reject','skip') AND k.key NOT IN ('snapshot','skippedNodes','returnNodeKeys')
    GROUP BY 1
  ) r
$$;

-- Both direct and gateway actions must prove file ownership or a prior binding to this exact field.
CREATE FUNCTION flow_file_allowed(uid text,sid text,tid text,node_key_arg text,fid text,field_key_arg text,
  field_type text,file_key text,bound boolean) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT EXISTS(SELECT FROM biz_material_upload WHERE actor_id=uid AND sample_id=sid AND object_key=file_key
    AND status='ready' AND (mime IN ('image/jpeg','image/png') OR (field_type='file' AND mime IN
      ('application/pdf','application/msword','application/vnd.ms-excel',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))))
    OR CASE WHEN bound THEN
      EXISTS(SELECT FROM wf_bound_attachment WHERE task_id=tid AND form_version_id=fid
        AND field_key=field_key_arg AND file_id=file_key)
      OR EXISTS(SELECT FROM wf_bound_submission WHERE task_id=tid AND form_version_id=fid
        AND values_json->field_key_arg ? file_key)
    ELSE EXISTS(SELECT FROM wf_field_attachment WHERE sample_id=sid AND node_key=node_key_arg
        AND field_key=field_key_arg AND file_id=file_key)
      OR EXISTS(SELECT FROM wf_form_submission WHERE task_id=tid AND form_version_id=fid
        AND deleted_at IS NULL AND values_json->field_key_arg ? file_key)
    END
$$;

-- Only the trusted server and FaaS hold the service credential. Never accept a client-supplied change plan.
CREATE OR REPLACE FUNCTION public.senche_selection_v1(workspace text,access_hash text,client text,app_id text,
  sid text,body jsonb,request_key text,stamp text,change jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  principal jsonb; uid text; s biz_sample; i wf_instance; v wf_definition_version;
  snapshot jsonb; digest text; prior text; current_stamp text; roles jsonb; permissions jsonb;
  f jsonb; val jsonb; allowed boolean; act text; task wf_task; target text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  IF client='web' THEN
    principal:=stage_actor_v1(workspace,access_hash,'web');
  ELSIF client='miniprogram' THEN
    principal:=senche.native_principal_v1(workspace,app_id,access_hash,NULL);
  ELSE RAISE EXCEPTION 'FORBIDDEN'; END IF;
  uid:=principal#>>'{user,id}';
  PERFORM set_config('senche.client_scope',client,true);
  IF body IS NOT NULL THEN
    IF request_key IS NULL OR request_key !~ '^[A-Za-z0-9._:-]{1,128}$' OR body->>'sampleId' IS DISTINCT FROM sid
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT * INTO s FROM biz_sample WHERE id=sid FOR UPDATE;
  ELSE
    IF change IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT * INTO s FROM biz_sample WHERE id=sid;
  END IF;
  IF s.id IS NULL OR NOT stage_sample_visible(uid,s,'sample:list:view') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT * INTO i FROM wf_instance WHERE sample_id=sid AND configured_flow AND deleted_at IS NULL;
  SELECT * INTO v FROM wf_definition_version WHERE id=i.definition_version_id AND definition_id='standard-sample-v21';
  IF v.id IS NULL THEN RETURN NULL; END IF;
  SELECT jsonb_agg(DISTINCT a->>'role_id' ORDER BY a->>'role_id') INTO roles FROM jsonb_array_elements(principal->'access') a;
  SELECT jsonb_agg(p ORDER BY p) INTO permissions FROM unnest(ARRAY['sample:list:view','workflow:node:submit',
    'workflow:node:approve','sample:record:update','sample:record:supplement']) p WHERE stage_sample_visible(uid,s,p);
  IF body IS NOT NULL THEN
    digest:=encode(sha256(convert_to(body::text,'UTF8')),'hex');
    SELECT r.fingerprint INTO prior FROM selection_receipt r
      WHERE r.actor_id=uid AND r.request_key=senche_selection_v1.request_key;
    IF FOUND THEN
      IF prior<>digest THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      RETURN '{"saved":true}';
    END IF;
    IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;
  -- Bound forms compare their own task revision, so a concurrent sibling submission does not invalidate them.
  current_stamp:=encode(sha256(convert_to(jsonb_build_array(uid,client,s.id,CASE WHEN NOT coalesce(body ? 'formVersionId',false) THEN s.version END,i.id,i.version,v.id,roles,permissions)::text,'UTF8')),'hex');
  IF change IS NULL THEN
    SELECT jsonb_build_object('actor',jsonb_build_object('userId',uid,'clientScope',client),
      'roleIds',roles,'permissions',permissions,
      'boundRows',flow_bound_rows(i.id),
      'history',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.sample_version,h.id) FROM (
        SELECT b.id,b.action_type,b.source_client,b.created_at,b.field_diffs,b.comment,t.node_id,b.sample_version
        FROM wf_form_submission b JOIN wf_task t ON b.task_id=t.id WHERE t.instance_id=i.id AND b.deleted_at IS NULL) h),'[]'),
      'contexts',jsonb_build_object(
        'instances',jsonb_build_array(to_jsonb(i)||jsonb_build_object('version_id',v.id,'form_values',selection_form_values(i.id))),
        'versions',jsonb_build_array(jsonb_build_object('id',v.id,'definition_id',v.definition_id,'graph',v.snapshot)),
        'forms',(SELECT jsonb_agg(jsonb_build_object('id',fv.id,'snapshot',fv.snapshot)) FROM wf_form_version fv
          WHERE fv.id IN (SELECT n->>'form_version_id' FROM jsonb_array_elements(v.snapshot->'nodes') n
            UNION SELECT x.value FROM jsonb_array_elements(v.snapshot->'nodes') n CROSS JOIN LATERAL jsonb_each_text(n->'category_forms') x)),
        'samples',jsonb_build_array(to_jsonb(s)||coalesce((SELECT jsonb_build_object('owner_name',u.name,'buyer_phone',u.phone_masked)
          FROM sys_user u WHERE u.id=s.owner_id),'{}')),
        'tasks',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY node_id) FROM wf_task t WHERE instance_id=i.id
          AND deleted_at IS NULL AND status IN ('active','ready','needs_rework')),'[]'),
        'categoryPaths',(WITH RECURSIVE path AS (SELECT id,parent_id,name FROM biz_category WHERE id=s.category_id
          UNION SELECT c.id,c.parent_id,c.name FROM biz_category c JOIN path p ON p.parent_id=c.id)
          SELECT jsonb_build_array(jsonb_build_array(s.category_id,coalesce(jsonb_agg(name),'[]'))) FROM path)
      )) INTO snapshot;
    RETURN jsonb_build_object('snapshot',snapshot,'stamp',current_stamp);
  END IF;
  IF current_stamp IS DISTINCT FROM stamp OR (NOT body ? 'formVersionId' AND s.version::text IS DISTINCT FROM body->>'expectedVersion')
    THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  act:=change->>'action';
  IF body ? 'formVersionId' THEN
    SELECT * INTO task FROM wf_task WHERE instance_id=i.id AND node_id=body->>'nodeKey' AND deleted_at IS NULL
      ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND OR i.status<>'active' OR stage_sample_blind(uid,sid) OR task.id IS DISTINCT FROM body->>'taskId'
      OR task.id IS DISTINCT FROM change->>'taskId' OR change->>'formId' IS DISTINCT FROM body->>'formVersionId'
      OR act IS DISTINCT FROM body->>'actionType' OR act NOT IN ('submit','update')
      OR NOT EXISTS(SELECT FROM jsonb_array_elements(v.snapshot->'nodes') n,
        jsonb_array_elements(n->'form_bindings') b WHERE n->>'node_key'=task.node_id
          AND b->>'form_version_id'=change->>'formId' AND roles ? (b->>'role_id'))
      OR (act='submit' AND NOT permissions ? 'workflow:node:submit')
      OR ((act='update' OR (body->>'formRevision')::int>0) AND NOT permissions ? 'sample:record:update')
      OR (act='update' AND EXISTS(SELECT FROM wf_bound_submission WHERE task_id=task.id
        AND form_version_id=change->>'formId' AND action_type='submit'))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF (SELECT coalesce(max(revision),0) FROM wf_bound_submission WHERE task_id=task.id
      AND form_version_id=change->>'formId') IS DISTINCT FROM (body->>'formRevision')::int
      THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  ELSE
    SELECT * INTO task FROM wf_task WHERE id=change->>'taskId' AND instance_id=i.id AND node_id=body->>'nodeKey'
      AND deleted_at IS NULL AND status IN ('active','ready','needs_rework')
      AND (assignee_user_id=uid OR roles ? assignee_role_id) FOR UPDATE;
    IF NOT FOUND OR (permissions ? (CASE act WHEN 'approve' THEN 'workflow:node:approve' WHEN 'reject' THEN 'workflow:node:approve'
        WHEN 'update' THEN 'sample:record:update' WHEN 'supplement' THEN 'sample:record:supplement'
        WHEN 'skip' THEN 'workflow:node:submit' WHEN 'submit' THEN 'workflow:node:submit' END)) IS NOT TRUE
      OR ((task.node_id IN ('N4_CONFIRM_MEETING','END_KEEP','N8_CEO_APPROVE') OR act='skip') AND NOT roles ? 'warehouse_manager')
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;
  FOR f IN SELECT field FROM wf_form_version fv CROSS JOIN LATERAL jsonb_array_elements(fv.snapshot->'fields') field
    WHERE fv.id=change->>'formId' AND body->'payload' ? (field->>'field_key') LOOP
    val:=body->'payload'->(f->>'field_key');
    IF val IN ('null','""','[]') THEN CONTINUE; END IF;
    IF f->>'type'='reference' THEN
      IF f->>'reference' NOT IN ('sys_user','biz_category','biz_shelf','biz_supplier') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      EXECUTE format('SELECT true FROM %I WHERE id=$1 AND deleted_at IS NULL',f->>'reference') ||
        CASE WHEN f->>'reference'='sys_user' THEN ' AND status=''active''' ELSE '' END || ' FOR SHARE'
        INTO allowed USING val#>>'{}';
      IF allowed IS NOT TRUE THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    ELSIF f->>'type' IN ('image','file') THEN
      FOR target IN SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(val)='array' THEN val ELSE jsonb_build_array(val) END) LOOP
        IF NOT flow_file_allowed(uid,sid,task.id,task.node_id,change->>'formId',f->>'field_key',
          f->>'type',target,body ? 'formVersionId')
          THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      END LOOP;
    END IF;
  END LOOP;
  IF body ? 'formVersionId' THEN
    INSERT INTO wf_bound_submission(id,task_id,form_version_id,revision,action_type,actor_id,values_json,field_diffs)
      VALUES(gen_random_uuid()::text,task.id,change->>'formId',(body->>'formRevision')::int+1,act,uid,change->'values',change->'diffs');
    UPDATE biz_sample SET version=version+1,updated_at=now() WHERE id=sid;
    INSERT INTO selection_receipt VALUES(uid,request_key,digest,now());
    RETURN '{"saved":true}';
  END IF;
  UPDATE wf_task SET status='returned',version=version+1,updated_at=now() WHERE instance_id=i.id
    AND deleted_at IS NULL AND status IN ('active','ready','needs_rework') AND change->'returned' ? node_id;
  UPDATE wf_task SET status=change->>'taskStatus',version=version+1,updated_at=now()
    WHERE id=task.id AND status<>change->>'taskStatus';
  UPDATE wf_task SET status='completed',version=version+1,updated_at=now() WHERE instance_id=i.id
    AND deleted_at IS NULL AND status IN ('active','ready','needs_rework') AND change->'completed' ? node_id;
  INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status)
    SELECT gen_random_uuid()::text,i.id,t->>'node',t->>'user',t->>'role',
      CASE WHEN act='reject' THEN 'needs_rework' ELSE 'active' END FROM jsonb_array_elements(change->'tasks') t;
  UPDATE wf_instance SET status=change->>'status',state=change->'state',current_node_key=change->>'currentNodeKey',
    updated_at=now(),version=version+1 WHERE id=i.id AND version=i.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  UPDATE biz_sample SET status=change->>'stage',version=version+1,updated_at=now() WHERE id=sid;
  IF change->>'preparation' IS NOT NULL THEN
    INSERT INTO preparation_event(sample_id,status,action,actor_id) VALUES(sid,change->>'preparation',
      CASE WHEN change->>'preparation'='ready' THEN 'ready' ELSE 'select' END,uid);
  END IF;
  INSERT INTO wf_form_submission(id,task_id,form_version_id,actor_id,values_json,field_diffs,action_type,comment,source_client,sample_version)
    VALUES(gen_random_uuid()::text,task.id,change->>'formId',uid,change->'values',change->'diffs',act,change->>'comment',client,s.version+1);
  INSERT INTO selection_receipt VALUES(uid,request_key,digest,now());
  RETURN '{"saved":true}';
END $$;
REVOKE ALL ON FUNCTION public.senche_selection_v1(text,text,text,text,text,jsonb,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_selection_v1(text,text,text,text,text,jsonb,text,text,jsonb) TO service_role;

-- A file reference grants access only through the exact template's file / image field.
CREATE FUNCTION flow_attachment_visible(uid text,sid text,file_key text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT EXISTS(
    SELECT FROM biz_sample s JOIN wf_instance i ON i.sample_id=s.id
    JOIN wf_definition_version v ON v.id=i.definition_version_id AND v.definition_id='standard-sample-v21'
    JOIN wf_task t ON t.instance_id=i.id AND t.deleted_at IS NULL
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
    JOIN LATERAL (
      SELECT x.values_json,x.form_version_id FROM wf_bound_submission x
      CROSS JOIN LATERAL jsonb_array_elements(n->'form_bindings') b
      WHERE x.task_id=t.id AND x.form_version_id=b->>'form_version_id'
        AND NOT stage_sample_blind(uid,sid)
        AND EXISTS(SELECT FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL AND role_id=b->>'role_id')
      UNION ALL
      SELECT x.values_json,x.form_version_id FROM wf_form_submission x
      WHERE x.task_id=t.id AND x.deleted_at IS NULL AND
        (t.assignee_user_id=uid OR EXISTS(SELECT FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL
          AND role_id=t.assignee_role_id))
        AND (NOT stage_sample_blind(uid,sid) OR t.node_id IN ('N6B_PRICING_BOM','N6C_QC_AUDIT'))
    ) r ON true
    JOIN wf_form_version f ON f.id=r.form_version_id
    CROSS JOIN LATERAL jsonb_array_elements(f.snapshot->'fields') field
    WHERE s.id=sid AND stage_sample_visible(uid,s,'sample:list:view') AND i.deleted_at IS NULL
      AND t.node_id=n->>'node_key' AND field->>'type' IN ('image','file')
      AND r.values_json->(field->>'field_key') ? file_key
  )
$$;

REVOKE ALL ON FUNCTION flow_bound_rows(text),selection_form_values(text),
  flow_file_allowed(text,text,text,text,text,text,text,text,boolean),flow_attachment_visible(text,text,text)
  FROM PUBLIC,anon,authenticated;
