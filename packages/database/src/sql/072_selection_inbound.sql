SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION stage_inbound_review_v1(uid text,operation text,input jsonb) RETURNS jsonb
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
    SELECT * INTO flow FROM wf_instance WHERE sample_id=s.id AND configured_flow AND deleted_at IS NULL FOR UPDATE;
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
          AND (v.definition_id<>'standard-sample-v21' OR t.node_id IN ('N1_SUBMIT','N2_WAREHOUSE_IN'))
          AND NOT EXISTS(SELECT FROM wf_bound_submission f WHERE f.task_id=t.id
            AND f.form_version_id=b->>'form_version_id' AND f.action_type='submit')
      ) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF EXISTS(SELECT FROM wf_definition_version WHERE id=flow.definition_version_id AND definition_id='standard-sample-v21') THEN
        IF first_review AND EXISTS(
          SELECT FROM wf_definition_version v CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
          WHERE v.id=flow.definition_version_id AND n->>'node_key'='N2_WAREHOUSE_IN'
            AND coalesce(n->'category_forms'->>s.category_id,n->>'form_version_id') IS DISTINCT FROM 'standard-sample-form/1'
            AND NOT EXISTS(SELECT FROM wf_task t JOIN wf_form_submission f ON f.task_id=t.id
              WHERE t.instance_id=flow.id AND t.node_id='N2_WAREHOUSE_IN' AND t.deleted_at IS NULL
                AND f.action_type='submit' AND f.deleted_at IS NULL
                AND f.form_version_id=coalesce(n->'category_forms'->>s.category_id,n->>'form_version_id'))
        ) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF (first_review AND flow.current_node_key IS DISTINCT FROM 'N2_WAREHOUSE_IN')
          OR flow.current_node_key IN ('END_DECLINED','END_ELIMINATED')
          THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      ELSIF EXISTS(SELECT FROM wf_definition_version WHERE id=flow.definition_version_id AND definition_id='standard-sample-v1') THEN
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
    IF first_review THEN
      UPDATE biz_sample SET review_status='approved' WHERE id=s.id;
      IF EXISTS(SELECT FROM wf_definition_version WHERE id=flow.definition_version_id AND definition_id='standard-sample-v21') THEN
        -- Receipt, sample and instance locks are held until the task handoff and snapshot commit.
        UPDATE wf_task SET status='completed',version=version+1,updated_at=now()
          WHERE instance_id=flow.id AND node_id='N2_WAREHOUSE_IN' AND deleted_at IS NULL
            AND status IN ('active','ready','needs_rework');
        IF NOT FOUND THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
        INSERT INTO wf_task(id,instance_id,node_id,assignee_role_id,status)
          VALUES(gen_random_uuid()::text,flow.id,'N3_SAMPLE_AUDIT','warehouse_manager','active');
        UPDATE wf_instance SET current_node_key='N3_SAMPLE_AUDIT',version=version+1,updated_at=now(),
          state=state||jsonb_build_object('activeNodes',jsonb_build_array('N3_SAMPLE_AUDIT'),
          'completedNodes',(state->'completedNodes')||jsonb_build_array('N2_WAREHOUSE_IN'))
          WHERE id=flow.id;
        UPDATE biz_sample SET status='N3_SAMPLE_AUDIT',version=version+1,updated_at=now() WHERE id=s.id;
      END IF;
    END IF;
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
