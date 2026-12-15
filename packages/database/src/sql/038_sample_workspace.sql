CREATE OR REPLACE FUNCTION stage_sample_blind(uid text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT EXISTS(SELECT FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL
    AND role_id IN ('pricing_food','pricing_nonfood','quality_control'))
    OR EXISTS(SELECT FROM wf_instance i JOIN wf_task t ON t.instance_id=i.id
      WHERE i.deleted_at IS NULL AND t.deleted_at IS NULL AND t.node_id IN ('N6B_PRICING_BOM','N6C_QC_AUDIT')
        AND i.status IN ('active','in_progress','running') AND t.status IN ('active','pending','open','ready','needs_rework')
        AND (t.assignee_user_id=uid OR (t.assignee_user_id IS NULL AND t.assignee_role_id IN
          (SELECT role_id FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL))))
$$;

CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample, uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  result:=jsonb_build_object('id',s.id,'name',s.name,'code',s.code,'productCode',s.product_code,'qrCode',s.qr_code,
    'status',s.status,'categoryId',s.category_id,'categoryName',(SELECT c.name FROM biz_category c WHERE c.id=s.category_id),
    'deliveryMode',s.delivery_mode,'archivedAt',s.archived_at,'version',s.version,'shelfId',s.shelf_id,'tags',s.tags,
    'verified',s.verified_at IS NOT NULL,'verifiedBy',s.verified_by,'verifiedAt',s.verified_at,
    'createdAt',s.created_at,'updatedAt',s.updated_at,'expectedQuantity',s.extra_data->'sample_quantity',
    'receivedQuantity',(SELECT coalesce(sum(b.quantity),0) FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state='confirmed'));
  IF stage_sample_blind(uid) THEN RETURN result; END IF;
  RETURN result || jsonb_build_object('supplierId',s.supplier_id,'supplier',s.supplier,'carrier',s.carrier,
    'trackingNumber',s.tracking_number,'ownerId',s.owner_id,'ownerName',(SELECT u.name FROM sys_user u WHERE u.id=s.owner_id),
    'submitterId',s.extra_data->>'submitterId','submitterName',(SELECT u.name FROM sys_user u WHERE u.id=s.extra_data->>'submitterId'),
    'stockByShelf',(SELECT coalesce(jsonb_agg(to_jsonb(stock) ORDER BY stock."shelfId"),'[]'::jsonb)
      FROM (SELECT u.shelf_id AS "shelfId", count(*) AS quantity, max(b.received_at) AS "receivedAt"
        FROM biz_sample_unit u LEFT JOIN biz_receipt_batch b ON b.id=u.receipt_batch_id
        WHERE u.sample_id=s.id AND u.status='stored' AND u.deleted_at IS NULL GROUP BY u.shelf_id) stock),
    'material',stage_sample_material(s.extra_data,false));
END $$;

ALTER FUNCTION stage_samples_v1(text,text,jsonb) RENAME TO stage_samples_legacy_v1;

CREATE FUNCTION stage_sample_list_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  page_size integer:=coalesce((input->>'pageSize')::integer,50);
  page_no integer:=coalesce((input->>'page')::integer,1);
  rows_found jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation NOT IN ('samples.list','samples.pool') OR jsonb_typeof(input) IS DISTINCT FROM 'object'
    OR input-ARRAY['categoryId','supplierId','minPrice','maxPrice','page','pageSize','keyword','status','ownerId','from','to']<>'{}'
    OR page_size NOT BETWEEN 1 AND 200 OR page_no NOT BETWEEN 1 AND 100000
    OR length(btrim(coalesce(input->>'keyword','')))>128
    OR (input ? 'status' AND input->>'status' NOT IN ('pending','transit','stored','sealed','onsite'))
    OR coalesce(input->>'from','') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    OR coalesce(input->>'to','') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    OR (input ? 'from' AND input ? 'to' AND (input->>'from')::date>(input->>'to')::date)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF stage_sample_blind(uid) AND input ?| ARRAY['supplierId','minPrice','maxPrice','ownerId'] THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT coalesce(jsonb_agg(stage_sample_projection(q,uid) ORDER BY (q).updated_at DESC,(q).id),'[]') INTO rows_found
    FROM (SELECT s AS q FROM biz_sample s WHERE (stage_sample_visible(uid,s,'sample:list:view')
      OR (operation='samples.pool' AND s.deleted_at IS NOT NULL AND stage_sample_visible(uid,s,'sample:record:delete')))
      AND ((operation='samples.pool')=(s.archived_at IS NOT NULL))
      AND (input->>'categoryId' IS NULL OR s.category_id=input->>'categoryId')
      AND (input->>'supplierId' IS NULL OR s.supplier_id=input->>'supplierId')
      AND (input->>'ownerId' IS NULL OR s.owner_id=input->>'ownerId')
      AND (input->>'status' IS NULL OR (CASE WHEN s.delivery_mode='onsite' AND s.status NOT IN ('stored','sealed')
        THEN 'onsite' ELSE s.status END)=input->>'status')
      AND (input->>'keyword' IS NULL OR btrim(input->>'keyword')=''
        OR strpos(lower(s.name),lower(btrim(input->>'keyword')))>0
        OR strpos(lower(coalesce(s.product_code,s.code)),lower(btrim(input->>'keyword')))>0)
      AND (input->>'from' IS NULL OR (s.updated_at AT TIME ZONE 'Asia/Shanghai')::date>=(input->>'from')::date)
      AND (input->>'to' IS NULL OR (s.updated_at AT TIME ZONE 'Asia/Shanghai')::date<=(input->>'to')::date)
      AND (input->>'minPrice' IS NULL OR (CASE WHEN jsonb_typeof(s.extra_data->'buyer_quoted_price')='number'
        THEN (s.extra_data->>'buyer_quoted_price')::numeric END)>=(input->>'minPrice')::numeric)
      AND (input->>'maxPrice' IS NULL OR (CASE WHEN jsonb_typeof(s.extra_data->'buyer_quoted_price')='number'
        THEN (s.extra_data->>'buyer_quoted_price')::numeric END)<=(input->>'maxPrice')::numeric)
      ORDER BY s.updated_at DESC,s.id LIMIT page_size OFFSET (page_no-1)*page_size) found;
  RETURN jsonb_build_object('rows',rows_found,'page',page_no,'pageSize',page_size,'blind',stage_sample_blind(uid));
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN
  RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;

CREATE FUNCTION stage_sample_workspace_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  sample biz_sample;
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
    FROM biz_sample_attachment a WHERE a.sample_id=sample.id AND a.deleted_at IS NULL;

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
    FROM events e ORDER BY e.at DESC,e.id DESC LIMIT 200
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'at',p.at,'action',p.action,'nodeKey',p.node_key,
    'nodeTitle',p.node_title,'actorId',p.actor_id,'actorName',p.actor_name,'detail',p.detail,'comment',p.comment)
    ORDER BY p.at DESC,p.id DESC),'[]'::jsonb) INTO timeline FROM projected p;

  RETURN jsonb_build_object('sample',stage_sample_projection(sample,uid),'flow',flow,'timeline',timeline,
    'batches',batches,'attachments',attachments,'blind',blind);
END $$;

CREATE FUNCTION stage_samples_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF operation IN ('samples.list','samples.pool') THEN RETURN stage_sample_list_v1(uid,operation,input); END IF;
  IF operation='samples.detail' AND input->>'workspace'='true' THEN RETURN stage_sample_workspace_v1(uid,input); END IF;
  RETURN stage_samples_legacy_v1(uid,operation,input);
END $$;

REVOKE ALL ON FUNCTION stage_sample_list_v1(text,text,jsonb),stage_sample_workspace_v1(text,jsonb) FROM PUBLIC;
