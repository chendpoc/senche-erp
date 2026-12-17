SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE TABLE selection_receipt(
  actor_id text NOT NULL REFERENCES sys_user,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,request_key)
);
ALTER TABLE selection_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON selection_receipt FROM PUBLIC,anon,authenticated,service_role;

-- Only the trusted server and FaaS hold the service credential. Never accept a client-supplied change plan.
CREATE OR REPLACE FUNCTION public.senche_selection_v1(workspace text,access_hash text,client text,app_id text,
  sid text,body jsonb,request_key text,stamp text,change jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  principal jsonb; uid text; s biz_sample; i wf_instance; v wf_definition_version;
  snapshot jsonb; digest text; prior text; current_stamp text; roles jsonb; permissions jsonb;
  f jsonb; val jsonb; allowed boolean; col jsonb; act text; task wf_task; target text;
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
  current_stamp:=encode(sha256(convert_to(jsonb_build_array(uid,client,s.id,s.version,i.id,i.version,v.id,roles,permissions)::text,'UTF8')),'hex');
  IF change IS NULL THEN
    SELECT jsonb_build_object('actor',jsonb_build_object('userId',uid,'clientScope',client),
      'roleIds',roles,'permissions',permissions,
      'history',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.sample_version,h.id) FROM (
        SELECT b.id,b.action_type,b.source_client,b.created_at,b.field_diffs,b.comment,t.node_id,b.sample_version
        FROM wf_form_submission b JOIN wf_task t ON b.task_id=t.id WHERE t.instance_id=i.id AND b.deleted_at IS NULL) h),'[]'),
      'contexts',jsonb_build_object(
        'instances',jsonb_build_array(to_jsonb(i)||jsonb_build_object('version_id',v.id)),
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
  IF current_stamp IS DISTINCT FROM stamp OR s.version::text IS DISTINCT FROM body->>'expectedVersion'
    THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  act:=change->>'action';
  SELECT * INTO task FROM wf_task WHERE id=change->>'taskId' AND instance_id=i.id AND node_id=body->>'nodeKey'
    AND deleted_at IS NULL AND status IN ('active','ready','needs_rework')
    AND (assignee_user_id=uid OR roles ? assignee_role_id) FOR UPDATE;
  IF NOT FOUND OR (permissions ? (CASE act WHEN 'approve' THEN 'workflow:node:approve' WHEN 'reject' THEN 'workflow:node:approve'
      WHEN 'update' THEN 'sample:record:update' WHEN 'supplement' THEN 'sample:record:supplement'
      WHEN 'skip' THEN 'workflow:node:submit' WHEN 'submit' THEN 'workflow:node:submit' END)) IS NOT TRUE
    OR ((task.node_id IN ('N4_CONFIRM_MEETING','END_KEEP','N8_CEO_APPROVE') OR act='skip') AND NOT roles ? 'warehouse_manager')
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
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
        IF NOT EXISTS(SELECT FROM biz_material_upload WHERE actor_id=uid AND sample_id=sid AND object_key=target
          AND status='ready' AND (f->>'type'<>'image' OR mime LIKE 'image/%') FOR SHARE)
          AND NOT EXISTS(SELECT FROM wf_field_attachment WHERE sample_id=sid AND node_key=task.node_id
            AND field_key=f->>'field_key' AND file_id=target)
          THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      END LOOP;
    END IF;
  END LOOP;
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
  col:=change->'columns';
  UPDATE biz_sample SET status=change->>'stage',version=version+1,updated_at=now(),extra_data=extra_data||(change->'extra'),
    name=CASE WHEN col?'name' THEN col->>'name' ELSE name END,
    brand=CASE WHEN col?'brand' THEN col->>'brand' ELSE brand END,
    supplier=CASE WHEN col?'supplier' THEN col->>'supplier' ELSE supplier END,
    delivery_mode=CASE WHEN col?'delivery_mode' THEN col->>'delivery_mode' ELSE delivery_mode END,
    category_id=CASE WHEN col?'category_id' THEN col->>'category_id' ELSE category_id END WHERE id=sid;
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
