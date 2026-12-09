-- The service computes business fields with the same JS handler as the direct gateway.
-- Only the receipt, fresh sample, related inserts and allocator values can be persisted here.
CREATE FUNCTION public.senche_mp_create_v1(workspace text,identity_hash text,access_hash text,
  request_id text,operation text,definition_id text,expected text,change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp SET lock_timeout='2s' AS $fn$
DECLARE
  doc jsonb; actor text; stamp text; receipt_key text; prior jsonb;
  s jsonb; a jsonb; item jsonb; body_row jsonb; fragment_path text; field text;
  flow jsonb; initial jsonb; seq record; prefix text; intake_code text;
  instance_key text := gen_random_uuid()::text;
  sealed CONSTANT jsonb := '{"status":"rejectedFinal","reason":"closedBeforeCommit"}';
BEGIN
  IF request_id IS NULL OR request_id !~ '^[A-Za-z0-9-]{16,96}$' OR operation IS NULL OR operation NOT IN ('create','seal')
    OR (expected IS NULL)<>(change IS NULL) THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF expected IS NOT NULL THEN
    -- Authorization and candidate evaluation must survive until COMMIT, including racing gateway writers.
    PERFORM pg_advisory_xact_lock_shared(78401103);
    LOCK TABLE sys_user_access_token,sys_user_identity,sys_mp_allowlist,sys_user,sys_user_role,sys_role,
      sys_role_menu,sys_menu,sys_role_data_scope,sys_dept,biz_category,biz_shelf,biz_sample_unit,
      biz_sample_exception,wf_definition,wf_definition_version,wf_form_version IN SHARE MODE;
    LOCK TABLE gateway_warehouse_fragment,biz_sample,biz_sample_attachment,sys_audit_log,wf_instance,wf_task
      IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  doc := project_mp_warehouse(workspace,identity_hash,access_hash,NULL,'sample:record:create');
  actor := doc->>'userId';
  IF NOT EXISTS (SELECT FROM jsonb_array_elements(doc->'access') g WHERE g->>'id'='sample:record:create')
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  receipt_key := '/' || actor || ':' || request_id;
  SELECT to_jsonb(f) INTO prior FROM gateway_warehouse_fragment f
    WHERE path='["root","createRequests"]' AND entry=receipt_key;
  IF FOUND AND NOT EXISTS (SELECT FROM jsonb_array_elements(doc->'fragments') f
    WHERE f->>'path'='["root","createRequests"]' AND f->>'entry'=receipt_key) THEN
    doc := jsonb_set(doc,'{fragments}',(doc->'fragments') || jsonb_build_array(prior));
  END IF;
  IF operation='create' THEN
    SELECT jsonb_build_object('version',jsonb_build_object('id',v.id,'definition_id',d.id,'graph',v.snapshot),
      'ownerName',u.name,'buyerPhone',u.phone_masked,'head',dept.head_user_id,'forms',coalesce(
        (SELECT jsonb_agg(jsonb_build_object('id',f.id,'snapshot',f.snapshot) ORDER BY f.id)
         FROM wf_form_version f WHERE f.id IN
           (SELECT n->>'form_version_id' FROM jsonb_array_elements(v.snapshot->'nodes') n)),'[]'))
      INTO flow FROM wf_definition d JOIN wf_definition_version v ON v.id=d.active_version_id
      JOIN sys_user u ON u.id=actor LEFT JOIN sys_dept dept ON dept.id=u.dept_id AND dept.deleted_at IS NULL
      WHERE d.id=senche_mp_create_v1.definition_id AND d.state='active' AND d.deleted_at IS NULL;
  END IF;
  stamp := md5(jsonb_build_array(doc,flow)::text);
  IF expected IS NULL THEN RETURN jsonb_build_object('snapshot',doc,'stamp',stamp,'flow',flow); END IF;
  IF expected<>stamp OR prior IS NOT NULL THEN RETURN '"conflict"'; END IF;
  IF operation='seal' THEN
    IF change->'receipt' IS DISTINCT FROM sealed THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    IF (SELECT count(*)>=128 OR count(*) FILTER(WHERE starts_with(entry,'/' || actor || ':'))>=32
      FROM gateway_warehouse_fragment WHERE path='["root","createRequests"]' AND entry<>'' AND body=sealed)
      THEN RETURN '"capacity"'; END IF;
  ELSE
    s := change->'sample'; a := change->'audit';
    IF s->>'owner_id' IS DISTINCT FROM actor OR s#>>'{extra_data,submitterId}' IS DISTINCT FROM actor
      OR s->>'id' IS NULL OR s->>'id' IS DISTINCT FROM change#>>'{receipt,id}' OR a->>'actor_id' IS DISTINCT FROM actor
      OR a#>>'{service_fields,attributes,sampleId}' IS DISTINCT FROM s->>'id'
      OR coalesce(change->>'qr','') !~ '^[a-f0-9]{32}$' THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    -- On a fresh sample there are no existing shelf assignments or workflow tasks.
    IF NOT EXISTS (SELECT FROM jsonb_array_elements(doc->'access') g JOIN sys_user u ON u.id=actor
      WHERE g->>'id'='sample:record:create' AND (g->>'data_scope' IN ('ALL','SELF')
      OR (g->>'data_scope' IN ('DEPT','DEPT_AND_CHILD') AND u.dept_id IS NOT NULL
        AND (g->>'data_scope'='DEPT' OR EXISTS (SELECT FROM sys_dept d WHERE d.id=u.dept_id AND d.deleted_at IS NULL)))
      OR (g->>'data_scope'='CUSTOM' AND EXISTS (SELECT FROM sys_role_data_scope ds
        WHERE ds.role_id=g->>'role_id' AND ds.dept_id=u.dept_id AND ds.deleted_at IS NULL)))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    initial := change->'initial';
    IF flow IS NULL OR initial->>'version' IS DISTINCT FROM flow#>>'{version,id}' OR NOT EXISTS (
      SELECT FROM jsonb_array_elements(flow#>'{version,graph,nodes}') n
      WHERE n->>'node_key'=initial->>'node' AND n->>'stage_code'=initial->>'stage')
      THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    INSERT INTO biz_sample(id,name,code,status,warehouse_status,owner_id,category_id,supplier,brand,delivery_mode,
      extra_data,service_fields,sort_order,version)
      VALUES (s->>'id',s->>'name',s->>'code',initial->>'stage',s->>'status',actor,s->>'category_id',
        s->>'supplier',s->>'brand',s->>'delivery_mode',s->'extra_data',s->'service_fields',
        (SELECT coalesce(min(sort_order),0)-1 FROM biz_sample),2);
    INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,service_fields,sort_order)
      SELECT r->>'id',s->>'id',r->>'file_id',r->'metadata',r->'service_fields',(r->>'sort_order')::float8
      FROM jsonb_array_elements(change->'attachments') r;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail,service_fields,sort_order)
      VALUES (a->>'id',actor,a->>'action',a->>'object_id',a->'detail',a->'service_fields',
        (SELECT coalesce(min(sort_order),0)-1 FROM sys_audit_log));
    FOREACH field IN ARRAY ARRAY['types','parcels'] LOOP
      fragment_path := '["state","' || field || '"]';
      FOR item IN SELECT value FROM jsonb_array_elements(change->field) LOOP
        INSERT INTO gateway_warehouse_fragment(path,entry,body,position)
          SELECT fragment_path,'/' || (item->>'id'),item,coalesce(max(position),-1)+1
            FROM gateway_warehouse_fragment WHERE path=fragment_path AND entry<>'';
        INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES(fragment_path,'','{"kind":"array","ids":[]}')
          ON CONFLICT DO NOTHING;
        UPDATE gateway_warehouse_fragment SET body=jsonb_set(body,'{ids}',(body->'ids') || jsonb_build_array(item->>'id')),
          version=version+1 WHERE path=fragment_path AND entry='';
      END LOOP;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['sequence','logSequence'] LOOP
      fragment_path := '["state","' || field || '"]';
      body_row := jsonb_build_object('kind','value','value',change->field);
      UPDATE gateway_warehouse_fragment SET body=body_row,version=version+1 WHERE path=fragment_path AND entry='';
      IF NOT FOUND THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
    END LOOP;
    IF EXISTS(SELECT FROM gateway_warehouse_fragment WHERE path='["root","sampleQrTokens"]' AND body=change->'qr')
      THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","sampleQrTokens"]','','{"kind":"map"}') ON CONFLICT DO NOTHING;
    INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","sampleQrTokens"]','/' || (s->>'id'),change->'qr');
    IF initial->>'intakeCategory' IS NOT NULL THEN
      IF NOT EXISTS(SELECT FROM biz_category WHERE id=initial->>'intakeCategory' AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
      SELECT body#>>'{}' INTO prefix FROM gateway_warehouse_fragment WHERE path='["state","numberPrefixes"]' AND entry='/sample';
      LOOP
        INSERT INTO wf_category_number(category_id,last_number) VALUES(initial->>'intakeCategory',1)
          ON CONFLICT(category_id) DO UPDATE SET last_number=wf_category_number.last_number+1
          RETURNING category_number,last_number INTO seq;
        intake_code := coalesce(prefix,'SY') || '-C' || lpad(seq.category_number::text,greatest(4,length(seq.category_number::text)),'0')
          || '-' || lpad(seq.last_number::text,greatest(6,length(seq.last_number::text)),'0');
        EXIT WHEN NOT EXISTS(SELECT FROM biz_sample WHERE code=intake_code AND id<>s->>'id');
      END LOOP;
      INSERT INTO wf_sample_intake_number(sample_id,category_id,sequence_number,code)
        VALUES(s->>'id',initial->>'intakeCategory',seq.last_number,intake_code);
      UPDATE biz_sample SET code=intake_code,extra_data=jsonb_set(extra_data,'{qr_code}',to_jsonb('SENCHE:SQ1:' || (change->>'qr')))
        WHERE id=s->>'id';
    END IF;
    INSERT INTO wf_instance(id,sample_id,definition_version_id,configured_flow,status,state,current_node_key,version)
      VALUES(instance_key,s->>'id',initial->>'version',true,initial->>'status',initial->'state',initial->>'node',2);
    INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status)
      SELECT gen_random_uuid()::text,instance_key,t->>'node',t->>'user',t->>'role',t->>'status'
        FROM jsonb_array_elements(initial->'tasks') t;
  END IF;
  INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","createRequests"]','','{"kind":"map"}') ON CONFLICT DO NOTHING;
  INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","createRequests"]',receipt_key,change->'receipt');
  RETURN '"saved"';
EXCEPTION WHEN lock_not_available OR deadlock_detected OR serialization_failure OR unique_violation THEN
  IF expected IS NOT NULL THEN RETURN '"conflict"'; END IF;
  RAISE;
END
$fn$;
REVOKE ALL ON FUNCTION public.senche_mp_create_v1(text,text,text,text,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_mp_create_v1(text,text,text,text,text,text,text,jsonb) TO service_role;
