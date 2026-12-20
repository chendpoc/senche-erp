SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample,uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  result jsonb:=stage_before_intake_progress(s,uid);
  c biz_category; missing text[]; forms jsonb:='[]'; batches jsonb:='[]';
  item record; ready boolean:=true; hidden_required boolean:=false;
  editable boolean; receiving boolean; confirming boolean; label text;
  stage text:=result->>'selectionStage';
BEGIN
  IF s.archived_at IS NOT NULL OR s.deleted_at IS NOT NULL OR stage_sample_blind(uid,s.id)
    OR stage IN ('END_DECLINED','END_ELIMINATED')
    OR (stage IS NULL AND EXISTS(SELECT FROM wf_instance WHERE sample_id=s.id AND configured_flow AND deleted_at IS NULL))
    THEN RETURN result; END IF;
  editable:=stage_sample_visible(uid,s,'sample:record:update');
  receiving:=stage_sample_visible(uid,s,'inbound:receive');
  confirming:=stage_sample_visible(uid,s,'inbound:confirm');
  IF s.review_status='approved' AND NOT EXISTS(
    SELECT FROM biz_receipt_batch WHERE sample_id=s.id AND state IN ('pending','late')) THEN
    IF receiving OR confirming THEN
      result:=result||jsonb_strip_nulls(jsonb_build_object('receiptForm',stage_batch_form(s.id,'receipt_form_version_id'),
        'inspectionForm',stage_batch_form(s.id,'inspection_form_version_id')));
    END IF;
    RETURN result;
  END IF;
  SELECT * INTO c FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL;
  missing:=stage_inbound_missing(s,c);
  ready:=cardinality(missing)=0;
  IF NOT (editable OR confirming) THEN
    hidden_required:=NOT ready;
    missing:=NULL;
  END IF;

  -- Only the latest task of each pre-stock node belongs to this round.
  FOR item IN
    WITH nodes AS (
      SELECT n,t.id task_id FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
      CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
      JOIN LATERAL (SELECT id FROM wf_task WHERE instance_id=i.id AND node_id=n->>'node_key'
        AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1) t ON true
      WHERE i.sample_id=s.id AND i.configured_flow AND i.deleted_at IS NULL AND v.definition_id='standard-sample-v21'
        AND n->>'node_key' IN ('N1_SUBMIT','N2_WAREHOUSE_IN')
    )
    SELECT n->>'node_key' node,task_id,b->>'title' title,b->>'form_version_id' form_id,
      (b->>'required')::boolean required,
      EXISTS(SELECT FROM sys_user_role WHERE user_id=uid AND role_id=b->>'role_id' AND deleted_at IS NULL) visible,
      EXISTS(SELECT FROM wf_bound_submission f WHERE f.task_id=nodes.task_id AND f.form_version_id=b->>'form_version_id'
        AND f.action_type='submit') done
    FROM nodes CROSS JOIN LATERAL jsonb_array_elements(n->'form_bindings') b
    UNION ALL
    SELECT 'N2_WAREHOUSE_IN',task_id,coalesce(v.snapshot->>'title','入库表单'),NULL,true,true,
      EXISTS(SELECT FROM wf_form_submission f WHERE f.task_id=nodes.task_id AND f.form_version_id=v.id
        AND f.action_type='submit' AND f.deleted_at IS NULL)
    FROM nodes JOIN wf_form_version v ON v.id=coalesce(n->'category_forms'->>s.category_id,n->>'form_version_id')
    WHERE n->>'node_key'='N2_WAREHOUSE_IN' AND v.id NOT LIKE 'standard-sample-form/%' AND stage='N2_WAREHOUSE_IN'
  LOOP
    IF item.required AND NOT item.done THEN
      ready:=false;
      IF NOT item.visible THEN hidden_required:=true; END IF;
    END IF;
    IF item.visible THEN
      forms:=forms||jsonb_build_object('title',item.title,'required',item.required,'done',item.done,
        'nodeKey',item.node,'taskId',item.task_id,'formVersionId',item.form_id);
    END IF;
  END LOOP;
  -- All viewers share the progress label. Only warehouse operators get batch details.
  IF ready OR receiving OR confirming THEN
    SELECT coalesce(jsonb_agg(CASE WHEN receiving OR confirming
        THEN jsonb_build_object('id',b.id,'quantity',b.quantity,'outcome',coalesce(q.outcome,''))
        ELSE jsonb_build_object('outcome',coalesce(q.outcome,'')) END
      ORDER BY b.received_at DESC,b.id DESC),'[]') INTO batches
    FROM biz_receipt_batch b LEFT JOIN LATERAL (SELECT outcome FROM biz_receipt_inspection
      WHERE receipt_id=b.id ORDER BY revision DESC LIMIT 1) q ON true
    WHERE b.sample_id=s.id AND b.state IN ('pending','late');
  END IF;
  label:=CASE WHEN NOT ready THEN '待完善资料'
    WHEN batches='[]' THEN '待收样'
    WHEN NOT batches @> '[{"outcome":"passed"}]' THEN
      CASE WHEN batches @> '[{"outcome":"failed"}]' THEN '质检不合格' ELSE '待质检' END
    WHEN s.review_status='pending' THEN '待入库审核' ELSE '待入库' END;
  IF stage='N2_WAREHOUSE_IN' THEN result:=result||jsonb_build_object('selectionLabel',label); END IF;
  RETURN result||jsonb_build_object('intake',jsonb_build_object('label',label,'forms',forms,
    'waitingForOthers',hidden_required,'missing',missing,'ready',ready,'batches',CASE WHEN receiving OR confirming THEN batches ELSE '[]'::jsonb END,
    'categoryRequired',missing IS NOT NULL AND (cardinality(missing)>0 OR jsonb_array_length(c.inbound_forms)>0),
    'edit',editable,'receive',receiving,'confirm',confirming AND
      (s.review_status='approved' OR (s.review_status='pending' AND stage_sample_visible(uid,s,'workflow:node:approve'))),
    'receiptForm',CASE WHEN receiving OR confirming THEN stage_batch_form(s.id,'receipt_form_version_id') END,
    'inspectionForm',CASE WHEN receiving OR confirming THEN stage_batch_form(s.id,'inspection_form_version_id') END));
END $$;
