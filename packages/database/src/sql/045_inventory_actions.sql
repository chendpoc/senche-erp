CREATE OR REPLACE FUNCTION stage_sample_workspace_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  sample biz_sample;
  c biz_category;
  instance wf_instance%ROWTYPE;
  definition jsonb;
  blind boolean;
  flow jsonb;
  batches jsonb;
  attachments jsonb;
  timeline jsonb;
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['id','workspace']<>'{}'
    OR input->>'workspace'<>'true' OR coalesce(input->>'id','')='' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT s.* INTO sample FROM biz_sample s WHERE s.id=input->>'id' AND stage_sample_visible(uid,s,'sample:list:view');
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  blind:=stage_sample_blind(uid);

  SELECT i.* INTO instance FROM wf_instance i WHERE i.sample_id=sample.id AND i.configured_flow AND i.deleted_at IS NULL
    ORDER BY i.created_at DESC,i.id DESC LIMIT 1;
  IF FOUND THEN
    SELECT v.snapshot INTO definition FROM wf_definition_version v WHERE v.id=instance.definition_version_id;
    flow:=jsonb_build_object('instanceId',instance.id,'status',instance.status,'version',instance.version,
      'currentNodeKey',instance.current_node_key,'activeNodes',coalesce(instance.state->'activeNodes','[]'::jsonb),
      'completedNodes',coalesce(instance.state->'completedNodes','[]'::jsonb),
      'nodes',coalesce((SELECT jsonb_agg(jsonb_build_object('key',n.node->>'node_key','title',n.node->>'title',
        'kind',n.node->>'kind','state',CASE WHEN coalesce(instance.state->'activeNodes','[]'::jsonb) ? (n.node->>'node_key')
          OR instance.current_node_key=n.node->>'node_key' THEN 'current'
          WHEN coalesce(instance.state->'completedNodes','[]'::jsonb) ? (n.node->>'node_key') THEN 'completed' ELSE 'pending' END)
        ORDER BY n.ord) FROM jsonb_array_elements(definition->'nodes') WITH ORDINALITY n(node,ord)),'[]'::jsonb),
      'transitions',coalesce(definition->'transitions','[]'::jsonb));
  ELSE
    flow:=jsonb_build_object('status',sample.status,'currentNodeKey',CASE WHEN sample.archived_at IS NOT NULL THEN 'ARCHIVED'
      WHEN EXISTS(SELECT FROM biz_receipt_batch b WHERE b.sample_id=sample.id AND b.state='confirmed') THEN 'SAMPLE_KEEP' ELSE 'WAREHOUSE' END,
      'activeNodes','[]'::jsonb,'completedNodes','[]'::jsonb,'transitions',jsonb_build_array(
        jsonb_build_object('from','SUBMIT','to','WAREHOUSE'),jsonb_build_object('from','WAREHOUSE','to','SAMPLE_KEEP')),
      'nodes',(SELECT jsonb_agg(jsonb_build_object('key',n.key,'title',n.title,'kind','task','state',n.state) ORDER BY n.ord)
        FROM (VALUES
          (1,'SUBMIT','提报样品','completed'),
          (2,'WAREHOUSE','收样与入库',CASE WHEN EXISTS(SELECT FROM biz_receipt_batch b WHERE b.sample_id=sample.id AND b.state='confirmed')
            THEN 'completed' ELSE 'current' END),
          (3,'SAMPLE_KEEP',CASE WHEN sample.archived_at IS NOT NULL THEN '已归档' ELSE '样品留存' END,
            CASE WHEN sample.archived_at IS NOT NULL OR EXISTS(SELECT FROM biz_receipt_batch b WHERE b.sample_id=sample.id AND b.state='confirmed')
              THEN 'current' ELSE 'pending' END)
        ) n(ord,key,title,state)));
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'sampleId',b.sample_id,'quantity',b.quantity,'state',b.state,
    'version',b.version,'receivedAt',b.received_at,'confirmedAt',b.confirmed_at,'shelfId',b.original_shelf_id,
    'trackingNumber',CASE WHEN blind THEN NULL ELSE b.tracking_number END,'note',CASE WHEN blind THEN '' ELSE b.note END,
    'evidenceFiles',CASE WHEN blind THEN '[]'::jsonb ELSE b.evidence_files END,
    'receivedBy',CASE WHEN blind THEN NULL ELSE b.received_by END,'confirmedBy',CASE WHEN blind THEN NULL ELSE b.confirmed_by END,
    'receivedByName',CASE WHEN blind THEN NULL ELSE (SELECT u.name FROM sys_user u WHERE u.id=b.received_by) END,
    'confirmedByName',CASE WHEN blind THEN NULL ELSE (SELECT u.name FROM sys_user u WHERE u.id=b.confirmed_by) END)
    ORDER BY b.received_at DESC,b.id DESC),'[]'::jsonb) INTO batches FROM biz_receipt_batch b WHERE b.sample_id=sample.id;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'fileId',a.file_id,'kind',a.metadata->>'kind',
    'createdAt',a.created_at) ORDER BY a.sort_order,a.id),'[]'::jsonb) INTO attachments
    FROM biz_sample_attachment a WHERE NOT blind AND a.sample_id=sample.id AND a.deleted_at IS NULL;

  WITH events AS (
    SELECT 'audit:'||a.id AS id,a.created_at AS at,a.action,NULL::text AS node_key,NULL::text AS node_title,
      a.actor_id,u.name AS actor_name,a.detail AS detail,NULL::text AS comment
    FROM sys_audit_log a LEFT JOIN sys_user u ON u.id=a.actor_id
    WHERE a.deleted_at IS NULL AND (a.object_id=sample.id OR a.object_id IN(
      SELECT b.id FROM biz_receipt_batch b WHERE b.sample_id=sample.id))
    UNION ALL
    SELECT 'flow:'||f.id,f.created_at,'workflow.'||f.action_type,t.node_id,
      coalesce((SELECT n->>'title' FROM wf_definition_version v CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
        WHERE v.id=i.definition_version_id AND n->>'node_key'=t.node_id),t.node_id),
      f.actor_id,u.name,f.field_diffs,f.comment
    FROM wf_form_submission f JOIN wf_task t ON t.id=f.task_id JOIN wf_instance i ON i.id=t.instance_id
      LEFT JOIN sys_user u ON u.id=f.actor_id WHERE i.sample_id=sample.id
  ), projected AS (
    SELECT e.id,e.at,e.action,e.node_key,e.node_title,
      CASE WHEN blind THEN NULL ELSE e.actor_id END AS actor_id,
      CASE WHEN blind THEN '盲审处理' ELSE coalesce(e.actor_name,e.actor_id,'系统') END AS actor_name,
      CASE WHEN blind THEN '{}'::jsonb ELSE coalesce(e.detail,'{}'::jsonb) END AS detail,
      CASE WHEN blind THEN NULL ELSE e.comment END AS comment
    FROM events e ORDER BY e.at DESC,e.id DESC
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'at',p.at,'action',p.action,'nodeKey',p.node_key,
    'nodeTitle',p.node_title,'actorId',p.actor_id,'actorName',p.actor_name,'detail',p.detail,'comment',p.comment)
    ORDER BY p.at DESC,p.id DESC),'[]'::jsonb) INTO timeline FROM projected p;

  IF NOT blind AND stage_sample_visible(uid,sample,'inbound:confirm') THEN
    SELECT * INTO c FROM biz_category WHERE id=sample.category_id AND deleted_at IS NULL;
  END IF;
  RETURN jsonb_build_object('missingFields',CASE WHEN NOT blind AND stage_sample_visible(uid,sample,'inbound:confirm')
    THEN stage_inbound_missing(sample,c) END,'sample',stage_sample_projection(sample,uid),'flow',flow,'timeline',timeline,
    'batches',batches,'attachments',attachments,'blind',blind);
END $$;

-- Load unit identities only when the operator chooses a source shelf.
CREATE OR REPLACE FUNCTION stage_samples_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF operation IN ('samples.list','samples.pool') THEN RETURN stage_sample_list_v1(uid,operation,input); END IF;
  IF operation='samples.detail' AND input ? 'fromShelfId' THEN
    IF stage_sample_blind(uid) OR NOT EXISTS(SELECT FROM biz_sample x WHERE x.id=input->>'id'
      AND x.archived_at IS NULL AND stage_sample_visible(uid,x,'sample:location:update')
      AND stage_sample_visible(uid,x,'sample:list:view')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',coalesce(u.product_code,u.id))
      ORDER BY u.product_code,u.id),'[]') FROM biz_sample_unit u WHERE u.sample_id=input->>'id'
      AND u.shelf_id=input->>'fromShelfId' AND u.deleted_at IS NULL AND u.status='stored');
  END IF;
  IF operation='samples.detail' AND input->>'workspace'='true' THEN
    RETURN stage_sample_workspace_v1(uid,input);
  END IF;
  RETURN stage_samples_legacy_v1(uid,operation,input);
END $$;

CREATE FUNCTION stage_sample_audit_fields(s biz_sample) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('name',s.name,'categoryId',s.category_id,'status',s.status,
    'quantity',s.extra_data->'sample_quantity','verified',s.verified_at IS NOT NULL,'shelfId',s.shelf_id)
$$;
REVOKE ALL ON FUNCTION stage_sample_audit_fields(biz_sample) FROM PUBLIC;

ALTER FUNCTION stage_sample_update_v1(text,jsonb) RENAME TO stage_sample_edit_v1;
CREATE FUNCTION stage_sample_update_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE s biz_sample; movement jsonb:=input->'move'; closure jsonb:=input->'shortClose';
  ids text[]; moved int; actual bigint; gap bigint; detail jsonb;
BEGIN
  IF NOT input ?| ARRAY['move','shortClose'] THEN
    SELECT * INTO s FROM biz_sample WHERE id=input->>'id';
    detail:=stage_sample_edit_v1(uid,input);
    RETURN jsonb_set(detail,'{audit}',detail->'audit'||jsonb_build_object(
      'before',stage_sample_audit_fields(s),'after',(SELECT stage_sample_audit_fields(x) FROM biz_sample x WHERE x.id=s.id)));
  END IF;
  IF input-ARRAY['id','version','move','shortClose']<>'{}' OR num_nonnulls(movement,closure)<>1
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  SELECT x.* INTO s FROM biz_sample x WHERE x.id=input->>'id' AND x.archived_at IS NULL
    AND stage_sample_visible(uid,x,CASE WHEN movement IS NULL THEN 'inbound:receive' ELSE 'sample:location:update' END)
    FOR UPDATE;
  IF NOT FOUND OR stage_sample_blind(uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF s.version::text IS DISTINCT FROM input->>'version' THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  IF movement IS NOT NULL THEN
    IF jsonb_typeof(movement->'unitIds') IS DISTINCT FROM 'array'
      OR jsonb_array_length(movement->'unitIds') NOT BETWEEN 1 AND 10000
      OR movement->>'fromShelfId'=movement->>'shelfId' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    PERFORM FROM biz_shelf WHERE id=movement->>'shelfId' AND enabled AND deleted_at IS NULL
      AND warehouse_id=(SELECT workspace_id FROM gateway_workspace WHERE singleton) FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    ids:=ARRAY(SELECT jsonb_array_elements_text(movement->'unitIds'));
    UPDATE biz_sample_unit SET shelf_id=movement->>'shelfId',version=version+1,updated_at=now()
      WHERE sample_id=s.id AND shelf_id=movement->>'fromShelfId' AND status='stored' AND deleted_at IS NULL AND id=ANY(ids);
    GET DIAGNOSTICS moved=ROW_COUNT;
    IF moved<>cardinality(ids) THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    detail:=jsonb_build_object('fromShelfId',movement->>'fromShelfId','shelfId',movement->>'shelfId','unitIds',ids,'quantity',moved);
  ELSE
    actual:=(stage_sample_projection(s,uid)->>'actualReceivedQuantity')::bigint;
    gap:=(s.extra_data->>'sample_quantity')::bigint-actual;
    IF s.extra_data?'shortClose' OR actual::text IS DISTINCT FROM closure->>'actualReceivedQuantity'
      THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    IF coalesce(gap,0)<=0 OR length(btrim(coalesce(closure->>'reason',''))) NOT BETWEEN 1 AND 200
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    detail:=jsonb_build_object('gap',gap,'actualReceivedQuantity',actual,'reason',closure->>'reason','actorId',uid,'closedAt',now());
    s.extra_data:=s.extra_data||jsonb_build_object('shortClose',detail);
  END IF;
  UPDATE biz_sample SET extra_data=s.extra_data,version=version+1,updated_at=now() WHERE id=s.id;
  RETURN jsonb_build_object('id',s.id,'version',s.version+1,'audit',detail);
END $$;
REVOKE ALL ON FUNCTION stage_sample_update_v1(text,jsonb) FROM PUBLIC;
