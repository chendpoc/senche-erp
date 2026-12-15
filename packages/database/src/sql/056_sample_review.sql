SET LOCAL search_path=senche,pg_catalog,pg_temp;

ALTER TABLE biz_sample ADD COLUMN review_status text NOT NULL DEFAULT 'draft'
  CHECK(review_status IN ('draft','pending','approved'));

CREATE OR REPLACE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb; s biz_sample; flow wf_instance; first_review boolean; receipt biz_receipt_batch;
BEGIN
  IF operation='inbound.submitReview' THEN
    IF input-ARRAY['sampleId','version']<>'{}' OR jsonb_typeof(input->'version') IS DISTINCT FROM 'number'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT x.* INTO s FROM biz_sample x WHERE x.id=input->>'sampleId' AND x.archived_at IS NULL
      AND stage_sample_visible(uid,x,'sample:record:create')
      AND stage_sample_visible(uid,x,'workflow:node:submit') AND stage_sample_visible(uid,x,'sample:list:view') FOR UPDATE;
    IF NOT FOUND OR stage_sample_blind(uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF s.version::text IS DISTINCT FROM input->>'version' OR s.review_status<>'draft'
      THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    UPDATE biz_sample SET review_status='pending',updated_at=now(),version=version+1 WHERE id=s.id;
    RETURN jsonb_build_object('id',s.id,'sampleId',s.id,'version',s.version+1,'reviewStatus','pending');
  END IF;

  IF operation='inbound.confirm' THEN
    -- Lock in the same order used by receipt commands. Only one first approval may win.
    SELECT * INTO receipt FROM biz_receipt_batch WHERE id=input->>'receiptBatchId' FOR UPDATE;
    SELECT x.* INTO s FROM biz_sample x WHERE x.id=receipt.sample_id AND x.archived_at IS NULL
      AND stage_sample_visible(uid,x,'inbound:confirm') FOR UPDATE;
    IF NOT FOUND OR stage_sample_blind(uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    first_review:=s.review_status='pending';
    IF first_review AND NOT stage_sample_visible(uid,s,'workflow:node:approve') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF s.review_status='draft' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT * INTO flow FROM wf_instance WHERE sample_id=s.id AND configured_flow AND deleted_at IS NULL FOR SHARE;
    IF FOUND THEN
      IF EXISTS(
        WITH current_tasks AS (
          SELECT DISTINCT ON (node_id) id,node_id FROM wf_task
          WHERE instance_id=flow.id AND deleted_at IS NULL ORDER BY node_id,created_at DESC,id DESC
        )
        SELECT FROM wf_definition_version v CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
          JOIN current_tasks t ON t.node_id=n->>'node_key'
          CROSS JOIN LATERAL jsonb_array_elements(n->'form_bindings') b
        WHERE v.id=flow.definition_version_id AND b->>'required'='true'
          AND NOT EXISTS(SELECT FROM wf_bound_submission f WHERE f.task_id=t.id
            AND f.form_version_id=b->>'form_version_id' AND f.action_type='submit')
      ) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      -- Standard selection, pricing and OA continue after the sample audit.
      IF EXISTS(SELECT FROM wf_definition_version WHERE id=flow.definition_version_id AND definition_id='standard-sample-v1') THEN
        IF NOT coalesce(flow.state->'completedNodes'?'N3_SAMPLE_AUDIT',false)
          OR flow.current_node_key IN ('END_ELIMINATED','END_DECLINED') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      ELSIF flow.status<>'completed' THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
      END IF;
    END IF;
  END IF;
  result:=stage_inbound_legacy_v1(uid,operation,input);
  IF operation='inbound.receipts' THEN
    RETURN result || jsonb_build_object('audit',jsonb_build_object(
      'quantity',result->'quantity','state',result->'state','note',coalesce(input->>'note','')));
  ELSIF operation='inbound.inspect' THEN
    RETURN result || jsonb_build_object('audit',jsonb_build_object('outcome',input->>'outcome'));
  ELSIF operation='inbound.confirm' THEN
    IF first_review THEN UPDATE biz_sample SET review_status='approved' WHERE id=s.id; END IF;
    UPDATE biz_inbound_snapshot SET form_data=form_data || jsonb_build_object(
      'firstApproval',first_review,'definitionVersionId',flow.definition_version_id,
      'submissions',ARRAY(SELECT f.id FROM wf_form_submission f JOIN wf_task t ON t.id=f.task_id
        WHERE t.instance_id=flow.id AND f.deleted_at IS NULL ORDER BY f.created_at,f.id),
      'boundSubmissions',ARRAY(SELECT DISTINCT ON (f.task_id,f.form_version_id) f.id
        FROM wf_bound_submission f JOIN wf_task t ON t.id=f.task_id
        WHERE t.instance_id=flow.id AND f.action_type='submit' ORDER BY f.task_id,f.form_version_id,f.revision DESC))
      WHERE receipt_id=receipt.id;
    RETURN result || jsonb_build_object('reviewStatus','approved','audit',jsonb_build_object(
      'firstApproval',first_review,'quantity',result->'quantity','state',result->'state','shelfId',input->>'shelfId'));
  END IF;
  RETURN result;
END $$;

ALTER FUNCTION stage_sample_projection(biz_sample,text) RENAME TO stage_inventory_projection;
CREATE FUNCTION stage_sample_projection(s biz_sample,uid text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT stage_inventory_projection(s,uid)||jsonb_build_object('reviewStatus',s.review_status)
$$;
REVOKE ALL ON FUNCTION stage_sample_projection(biz_sample,text) FROM PUBLIC;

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
    'assignedShelfId',b.assigned_shelf_id,
    'inspections',CASE WHEN NOT blind AND (stage_sample_visible(uid,sample,'inbound:receive')
      OR stage_sample_visible(uid,sample,'inbound:confirm')) THEN stage_receipt_history(b.id) END,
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
