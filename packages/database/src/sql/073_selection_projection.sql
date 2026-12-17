SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Bind only newly created samples. Keep all existing instances and unbound history untouched.
ALTER FUNCTION stage_samples_legacy_v1(text,text,jsonb) RENAME TO stage_samples_before_selection;
CREATE FUNCTION stage_samples_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE reply jsonb; published text; instance_key text:=gen_random_uuid()::text;
BEGIN
  reply:=stage_samples_before_selection(uid,operation,input);
  IF operation='samples.create' THEN
    SELECT active_version_id INTO published FROM wf_definition
      WHERE id='standard-sample-v21' AND state='active' AND deleted_at IS NULL FOR SHARE;
    IF published IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    INSERT INTO wf_instance(id,sample_id,definition_version_id,configured_flow,status,state,current_node_key)
      VALUES(instance_key,reply->>'id',published,true,'active',
        '{"activeNodes":["N2_WAREHOUSE_IN"],"completedNodes":["N1_SUBMIT"]}','N2_WAREHOUSE_IN');
    INSERT INTO wf_task(id,instance_id,node_id,assignee_role_id,status)
      VALUES(gen_random_uuid()::text,instance_key,'N2_WAREHOUSE_IN','warehouse_manager','active');
    UPDATE biz_sample SET status='N2_WAREHOUSE_IN' WHERE id=reply->>'id';
  END IF;
  RETURN reply;
END $$;

ALTER FUNCTION stage_sample_projection(biz_sample,text) RENAME TO stage_before_selection_projection;
CREATE FUNCTION stage_sample_projection(s biz_sample,uid text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT stage_before_selection_projection(s,uid) || coalesce((
    SELECT jsonb_build_object('selectionStage',i.current_node_key,'selectionVersion',v.number,
      'selectionLabel',CASE
        WHEN i.current_node_key='N2_WAREHOUSE_IN' THEN CASE s.review_status WHEN 'draft' THEN '待送审' ELSE '待审核入库' END
        WHEN i.current_node_key='N5_PRODUCT_MEETING' THEN '待上会'
        WHEN i.current_node_key='N4_CONFIRM_MEETING' THEN '待确认上会'
        WHEN i.current_node_key LIKE 'N6%' THEN '定品后专项填报'
        WHEN i.current_node_key='END' THEN '已批准下单'
        ELSE n->>'title' END,
      'selectionMeetingReady',i.current_node_key='N5_PRODUCT_MEETING' AND s.archived_at IS NULL
        AND i.state->'completedNodes' ? 'N4_CONFIRM_MEETING'
        AND stage_sample_visible(uid,s,'sample:presentation:view') AND NOT stage_sample_blind(uid))
    FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
    WHERE i.sample_id=s.id AND i.configured_flow AND i.deleted_at IS NULL AND v.definition_id='standard-sample-v21'
      AND n->>'node_key'=i.current_node_key
  ),'{}'::jsonb)
$$;

ALTER FUNCTION stage_qrcode_v1(text,jsonb) RENAME TO stage_qrcode_before_selection;
CREATE FUNCTION stage_qrcode_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE reply jsonb;
BEGIN
  reply:=stage_qrcode_before_selection(uid,input);
  IF reply->'sample' ? 'selectionStage' THEN
    IF reply->>'mode'='presentation' AND (reply#>>'{sample,selectionMeetingReady}')::boolean IS NOT TRUE
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF NOT EXISTS(SELECT FROM wf_instance i WHERE sample_id=reply#>>'{sample,id}' AND configured_flow AND deleted_at IS NULL
        AND i.state->'completedNodes' ?& ARRAY['N3_SAMPLE_AUDIT','N4_PRE_PRICING'])
      THEN RETURN '{"available":false,"message":"资质审核和核价初筛通过后可扫码"}'; END IF;
  END IF;
  RETURN reply;
END $$;

-- Preparation forms stay editable until manual meeting confirmation. Only workflow commands decide the meeting.
ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_before_selection;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE reply jsonb; step text;
BEGIN
  IF operation IN ('inbound.preparation.list','inbound.preparation.save') THEN
    IF operation='inbound.preparation.save' THEN
      PERFORM FROM biz_sample WHERE id=input->>'sampleId' FOR UPDATE;
    END IF;
    SELECT current_node_key INTO step FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
      WHERE i.sample_id=input->>'sampleId' AND i.deleted_at IS NULL AND i.configured_flow AND v.definition_id='standard-sample-v21';
    IF step IS NOT NULL AND operation='inbound.preparation.save' AND
      (step<>'N4_CONFIRM_MEETING' OR coalesce(input->>'action','') NOT IN ('submit','review'))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;
  reply:=stage_inbound_before_selection(uid,operation,input);
  IF step IS NOT NULL AND operation='inbound.preparation.list' THEN
    reply:=reply||'{"canSelect":false,"canDecide":false}'::jsonb;
    reply:=reply||jsonb_build_object('canReady',(SELECT count(*)=3 AND bool_and(r.result IS NOT DISTINCT FROM 'passed')
      FROM (SELECT DISTINCT ON(kind) * FROM preparation_form WHERE sample_id=input->>'sampleId' ORDER BY kind,revision DESC) f
      LEFT JOIN preparation_review r USING(sample_id,kind,revision)));
    IF step<>'N4_CONFIRM_MEETING' THEN reply:=reply||'{"canEdit":false,"canReview":false}'::jsonb; END IF;
  END IF;
  RETURN reply;
END $$;
REVOKE ALL ON FUNCTION stage_samples_legacy_v1(text,text,jsonb),stage_sample_projection(biz_sample,text),
  stage_qrcode_v1(text,jsonb),stage_inbound_v1(text,text,jsonb) FROM PUBLIC;
