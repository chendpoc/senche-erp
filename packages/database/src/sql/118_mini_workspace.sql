SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Return only fields rendered on the requested screen. Native membership is checked by senche_native_material_v1.
CREATE FUNCTION mini_workspace_view(uid text,op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
DECLARE
  can_receive boolean:=EXISTS(SELECT FROM stage_sample_grants(uid,'inbound:receive'));
  can_confirm boolean:=EXISTS(SELECT FROM stage_sample_grants(uid,'inbound:confirm'));
  can_archive boolean:=EXISTS(SELECT FROM stage_sample_grants(uid,'sample:record:delete'));
  result jsonb;
BEGIN
  IF op='workbench.profile.get' THEN
    SELECT jsonb_build_object('mine',count(*) FILTER (WHERE s.owner_id=uid),
      'submitted',count(*) FILTER (WHERE s.extra_data->>'submitterId'=uid)) INTO result
    FROM biz_sample s WHERE s.deleted_at IS NULL AND s.archived_at IS NULL
      AND (s.owner_id=uid OR s.extra_data->>'submitterId'=uid)
      AND stage_sample_visible(uid,s,'sample:list:view') AND NOT stage_sample_blind(uid,s.id);
  ELSIF op='workbench.categories.list' THEN
    IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'warehouse:category:manage')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,
      'parentId',c.parent_id,'enabled',c.enabled,'version',c.version,'codePrefix',c.code_prefix,'inboundForms',c.inbound_forms,
      'isFood',c.is_food,'hasSamples',EXISTS(SELECT FROM biz_sample s WHERE s.category_id=c.id
        AND s.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:list:view'))) ORDER BY c.sort_order,c.id),'[]'))
      INTO result FROM biz_category c WHERE c.deleted_at IS NULL;
  ELSIF op='workbench.shelves.list' THEN
    IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'warehouse:shelf:manage')) AND
      (nullif(p->>'shelfId','') IS NULL OR NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    WITH stock AS MATERIALIZED (
      SELECT u.shelf_id,u.sample_id,count(*) qty,max(b.received_at) received
      FROM biz_sample_unit u JOIN biz_sample s ON s.id=u.sample_id
      LEFT JOIN biz_receipt_batch b ON b.id=u.receipt_batch_id
      WHERE u.deleted_at IS NULL AND u.status='stored' AND u.shelf_id IS NOT NULL
        AND (nullif(p->>'shelfId','') IS NULL OR u.shelf_id=p->>'shelfId')
        AND ((s.archived_at IS NULL AND stage_sample_visible(uid,s,'sample:list:view')) OR
          (s.archived_at IS NOT NULL AND can_archive AND stage_sample_visible(uid,s,'sample:record:delete')))
        AND NOT stage_sample_blind(uid,s.id) GROUP BY u.shelf_id,u.sample_id
    ), counts AS (SELECT shelf_id,count(*) styles,sum(qty) quantity FROM stock GROUP BY shelf_id)
    SELECT jsonb_build_object('shelves',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,
      'area',h.area,'code',h.code,'version',h.version,'enabled',h.enabled,'count',coalesce(c.styles,0),
      'stockQuantity',coalesce(c.quantity,0)) ORDER BY h.sort_order,h.id),'[]')
      FROM biz_shelf h LEFT JOIN counts c ON c.shelf_id=h.id WHERE h.deleted_at IS NULL
        AND (nullif(p->>'shelfId','') IS NULL OR h.id=p->>'shelfId')
        AND (h.enabled OR EXISTS(SELECT FROM stage_sample_grants(uid,'warehouse:shelf:manage')))),
      'rows',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'code',coalesce(s.product_code,s.code),
        'ownerName',u.name,'deleted',s.archived_at IS NOT NULL,'cover',s.extra_data#>>'{product_images,0}',
        'stockByShelf',jsonb_build_array(jsonb_build_object('shelfId',r.shelf_id,'quantity',r.qty,'receivedAt',r.received)))
        ORDER BY r.received DESC,s.id),'[]') FROM stock r JOIN biz_sample s ON s.id=r.sample_id
        JOIN biz_shelf h ON h.id=r.shelf_id AND h.deleted_at IS NULL LEFT JOIN sys_user u ON u.id=s.owner_id
        WHERE r.shelf_id=p->>'shelfId' AND (h.enabled OR EXISTS(SELECT FROM stage_sample_grants(uid,'warehouse:shelf:manage')))))
      INTO result;
  ELSIF op='workbench.todo.list' THEN
    WITH visible AS MATERIALIZED (
      SELECT s.id,s.name,s.code,s.status,s.extra_data->>'sample_quantity' qty,s.updated_at
      FROM biz_sample s WHERE (can_receive OR can_confirm) AND s.deleted_at IS NULL AND s.archived_at IS NULL
        AND stage_sample_visible(uid,s,'sample:list:view') AND NOT stage_sample_blind(uid,s.id)
    ), amounts AS (
      SELECT b.sample_id,sum(b.quantity) received,sum(b.quantity) FILTER(WHERE b.state='confirmed') confirmed
      FROM biz_receipt_batch b JOIN visible s ON s.id=b.sample_id
      WHERE b.state<>'voided' OR EXISTS(SELECT FROM biz_receipt_inspection i WHERE i.receipt_id=b.id AND i.outcome='closed')
      GROUP BY b.sample_id
    ), pending AS (
      SELECT s.*,s.qty::bigint-coalesce(a.received,0)-
        CASE WHEN EXISTS(SELECT FROM biz_sample_unit u WHERE u.sample_id=s.id AND u.receipt_batch_id IS NULL AND u.deleted_at IS NULL)
          THEN greatest(0,(stage_inbound_reconciliation(s.id)->>'stockedQuantity')::bigint-coalesce(a.confirmed,0)) ELSE 0 END remaining
      FROM visible s LEFT JOIN amounts a ON a.sample_id=s.id
      WHERE can_receive AND s.status IN ('pending','transit','stored','sealed') AND s.qty ~ '^[0-9]+$'
    )
    SELECT jsonb_build_object('receive',(SELECT coalesce(jsonb_agg(jsonb_build_object('sampleId',s.id,
      'sampleName',s.name,'sampleCode',s.code,'quantity',s.qty::bigint,'remainingQuantity',s.remaining)
      ORDER BY s.updated_at DESC,s.id),'[]') FROM pending s WHERE s.remaining>0),
      'inbound',(SELECT coalesce(jsonb_agg(jsonb_build_object('sampleId',s.id,'sampleName',s.name,'sampleCode',s.code,
      'receiptBatchId',b.id,'quantity',b.quantity) ORDER BY b.received_at DESC,b.id),'[]')
      FROM visible s JOIN biz_receipt_batch b ON b.sample_id=s.id WHERE b.state IN ('pending','late') AND (can_receive OR can_confirm)))
      INTO result;
  ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION mini_workspace_view(text,text,jsonb) FROM PUBLIC;

-- Keep the existing transactional idempotency and audit path, including its authorization fingerprint.
DO $migration$
DECLARE src text:=pg_get_functiondef('senche.stage_material_v1(text,text,text,text,jsonb,text,text)'::regprocedure);
BEGIN
  src:=replace(src,'  writing:=split_part(op,',$q$  IF split_part(op,'.',1)='meetings' AND NOT meeting_actor(ws,uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  writing:=split_part(op,$q$);
  src:=replace(src,$q$    WHEN 'master' THEN answer:=stage_master_v1(uid,op,body);$q$,$q$    WHEN 'meetings' THEN answer:=meeting_run(ws,uid,op,body);
    WHEN 'workbench' THEN answer:=mini_workspace_view(uid,op,body);
    WHEN 'master' THEN answer:=stage_master_v1(uid,op,body);$q$);
  IF position('meeting_run(ws' IN src)=0 OR position('meeting_actor(ws' IN src)=0 THEN RAISE EXCEPTION 'Unexpected material dispatcher'; END IF;
  EXECUTE src;
END $migration$;
